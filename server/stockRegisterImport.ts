import { readSheet } from 'read-excel-file/node';
import { stockWorkbookLayout } from './stockWorkbookLayout.ts';
import { stockRowsFromSheets } from '../src/shared/stockWorkbookRows.ts';
import { db, writeAuditLog } from './db.ts';
import { createNumberedStock } from './inventory.ts';
import { parseRackPositions, parseReferencePrice, stockRegisterKey } from '../src/shared/stockRegister.ts';
import { getTodayIST } from '../src/shared/gst.ts';
import type { UserProfile } from '../src/shared/types.ts';

const fail = (message: string): never => { throw Object.assign(new Error(message), { statusCode: 400 }); };

export async function previewStockRegister(encoded: unknown): Promise<Record<string, any>[]> {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 8 * 1024 * 1024) fail('Select an Excel workbook up to 6 MB.');
  try {
    const workbook = Buffer.from(encoded as string, 'base64');
    const layout = stockWorkbookLayout(workbook);
    const main = await readSheet(workbook, layout.sheetName);
    const nameColumn=(main[0]??[]).findIndex(v=>String(v??'').trim().toLowerCase()==='chemical name (as written)')+1;
    return stockRowsFromSheets(main, layout.crossedRowsForColumn(nameColumn));
  } catch (err:any) {
    return fail(err?.message || 'Unable to read this Excel workbook.');
  }
}

export function stockRegisterStatus() {
  return {
    initialized: Boolean(db.prepare('SELECT id FROM products WHERE physical_stock_key IS NOT NULL AND is_active = 1 LIMIT 1').get()),
    activeProducts: (db.prepare('SELECT COUNT(*) AS count FROM products WHERE is_active = 1').get() as {count:number}).count,
  };
}

export type StockImportMode = 'replace' | 'prices';

export function importStockRegister(rows: any[], user: UserProfile, mode: StockImportMode, confirmReplacement = false) {
  if (mode !== 'replace' && mode !== 'prices') fail('Select Replace stock master or Update reference prices.');
  if (mode === 'replace' && !confirmReplacement) fail('Confirm archiving and replacing the old stock master before importing.');
  if (!Array.isArray(rows) || !rows.length || rows.length > 20000) fail('Select a valid stock register (maximum 20,000 rows).');
  const occupied = new Set<string>();
  const group = new Map<string,any>();
  const active: any[] = [], historical: any[] = [];
  let totalPacks = 0;
  rows.forEach((r, index) => {
    try {
      const status = String(r.status ?? '').trim().toUpperCase();
      if (status === 'CROSSED OUT') { historical.push(r); return; }
      if (status !== 'ACTIVE') throw new Error('Status must be Active or Crossed Out.');
      const name = String(r.name ?? '').trim();
      const packing = String(r.packing ?? '').trim();
      const grade = String(r.grade ?? '').trim(), manufacturer = String(r.manufacturer ?? '').trim();
      let hsn_code = String(r.hsn_code ?? '').trim();
      if (/^\d{7}$/.test(hsn_code)) hsn_code = '0' + hsn_code;
      const gst_rate = Number(r.gst_rate);
      if (!name || !packing) throw new Error('Product name and packing are required.');
      if (!hsn_code || !/^\d{4,8}$/.test(hsn_code)) throw new Error('Enter a valid HSN code.');
      if (String(r.gst_rate ?? '').trim() === '' || !Number.isFinite(gst_rate) || gst_rate < 0 || gst_rate > 28) throw new Error('Enter a valid GST percentage.');
      const quantity = Number(r.quantity);
      const positions = parseRackPositions(r.rack_positions, quantity);
      for (const p of positions) {
        const posKey = JSON.stringify([p.rack,p.number]);
        if (occupied.has(posKey)) throw new Error('Duplicate rack position: ' + p.rack + ' ' + p.number);
        occupied.add(posKey);
      }
      totalPacks += quantity;
      if (totalPacks > 100000) throw new Error('This import exceeds 100,000 numbered packs.');
      const price = parseReferencePrice(r.reference_price);
      const key = stockRegisterKey({name,packing,grade,manufacturer,hsn_code,gst_rate});
      const hasPrice = String(r.reference_price ?? '').trim() !== '';
      const prior = group.get(key);
      if (prior) {
        if (prior.hasPrice && hasPrice && (prior.price !== price.price || prior.por !== price.por)) throw new Error('Matching product variants have conflicting reference prices.');
        prior.quantity += quantity; prior.locations += '; ' + r.rack_positions;
        if (hasPrice) Object.assign(prior,price,{hasPrice});
      } else {
        const entry = {name,packing,grade,manufacturer,hsn_code,gst_rate,quantity,locations:r.rack_positions,key,...price,hasPrice};
        group.set(key,entry); active.push(entry);
      }
    } catch (e:any) { fail(`Row ${index + 1} (${String(r.name ?? '')}): ${e.message}`); }
  });
  if (!active.length) fail('The register contains no active stock.');
  return db.transaction(() => {
    const priceOnly = mode === 'prices';
    if (priceOnly && !stockRegisterStatus().initialized) fail('Import the physical stock master first, then use price updates.');
    let archived = 0;
    if (!priceOnly) {
      // Keep old records and their foreign keys for historical invoices, but remove all
      // old balances from live inventory, releasing numbered rack locations.
      const archivedBatches = db.prepare(`SELECT b.id, b.product_id, b.qty_remaining
        FROM inventory_batches b JOIN products p ON p.id = b.product_id
        WHERE b.qty_remaining > 0`).all() as {id:number;product_id:number;qty_remaining:number}[];
      const log = db.prepare(`INSERT INTO stock_movements
        (product_id,batch_id,movement_type,quantity_change,reference_type,reason,created_by,created_by_name)
        VALUES (?,?,'ADJUSTMENT',?,'STOCK_MASTER_REPLACEMENT','Superseded by physical stock register',?,?)`);
      for (const batch of archivedBatches) log.run(batch.product_id,batch.id,-batch.qty_remaining,user.id,user.name);
      db.prepare(`UPDATE inventory_batches SET qty_remaining = 0, status = 'EXHAUSTED'
        WHERE qty_remaining > 0`).run();
      archived = db.prepare("UPDATE products SET is_active = 0, stock_provisional = 0, physical_stock_key = NULL, updated_at = datetime('now') WHERE is_active = 1").run().changes;
      // Inactive variants from a previous replacement must not keep unique import keys.
      db.prepare('UPDATE products SET physical_stock_key = NULL WHERE is_active = 0 AND physical_stock_key IS NOT NULL').run();
    }
    const find = db.prepare('SELECT id FROM products WHERE physical_stock_key = ? AND is_active = 1');
    const updatePrice = db.prepare("UPDATE products SET reference_price = ?, reference_price_is_por = ?, updated_at = datetime('now') WHERE id = ?");
    const insert = db.prepare(`
      INSERT INTO products(name, description, category, hsn_code, gst_rate, unit, selling_price, purchase_price,
        grade, manufacturer, packing, reference_price, reference_price_is_por, stock_provisional, physical_stock_key, rack_tracked)
      VALUES (?, ?, 'Laboratory Chemicals', ?, ?, 'Pack', 0, 0, ?, ?, ?, ?, ?, 0, ?, 1)
    `);
    let imported = 0, updated = 0, packs = 0;
    for (const p of active) {
      const existing = find.get(p.key) as {id:number} | undefined;
      if (existing) {
        if (p.hasPrice) { updatePrice.run(p.price,p.por,existing.id); updated++; }
        continue; // A repeat upload is a price update, never an opening-stock reset.
      }
      if (priceOnly) fail(`Unrecognized product variant "${p.name}" on repeat import. Add new products and stock through Products / Stock In; do not overwrite live inventory with an old register.`);
      const description = [p.packing,p.grade,p.manufacturer].filter(Boolean).join(' | ');
      const id = Number(insert.run(p.name,description,p.hsn_code,p.gst_rate,p.grade,p.manufacturer,p.packing,p.price,p.por,p.key).lastInsertRowid);
      createNumberedStock({productId:id,batchNumber:'STOCK-REGISTER',purchaseDate:getTodayIST(),quantity:p.quantity,purchasePrice:0,supplierRef:'Physical stock workbook',movementType:'OPENING_STOCK',userId:user.id,userName:user.name,reason:'Physical inventory opening stock'},p.locations);
      imported++; packs += p.quantity;
    }
    if (!priceOnly) {
      db.prepare("INSERT OR IGNORE INTO product_units(name) VALUES ('Pack')").run();
      const save = db.prepare('INSERT OR IGNORE INTO historical_stock_register(identity,row_json) VALUES (?,?)');
      for (const r of historical) save.run(JSON.stringify([r.name,r.rack_positions,r.packing,r.grade,r.manufacturer]), JSON.stringify(r));
    }
    writeAuditLog(user.id,user.name,'PHYSICAL_STOCK_REGISTER_IMPORTED','product','stock-register',{imported,updated,packs,archived,historical:historical.length,mode});
    return {imported,updated,packs,archived,historical:historical.length,priceOnly};
  })();
}
