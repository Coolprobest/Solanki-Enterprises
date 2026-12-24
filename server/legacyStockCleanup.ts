import { db, writeAuditLog } from './db.ts';

// This maintenance is deliberately separate from normal stock imports.
// Only obsolete *inactive* rows preceding the successful physical master
// replacement are eligible. New active SKUs are never candidates.
function legacyCutoff():number|null {
  const replaced=db.prepare("SELECT id FROM audit_logs WHERE action='PHYSICAL_STOCK_REGISTER_IMPORTED' AND entity_id='stock-register' LIMIT 1").get();
  if(!replaced)return null;
  const row=db.prepare('SELECT MIN(id) AS cutoff FROM products WHERE is_active=1 AND physical_stock_key IS NOT NULL').get() as {cutoff:number|null};
  return row.cutoff;
}
export function countObsoleteStock():number {
  const cutoff=legacyCutoff();
  if(cutoff===null)return 0;
  return (db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=0 AND physical_stock_key IS NULL AND id<?').get(cutoff) as {n:number}).n;
}

// Purchase item names, taxes and amounts are snapshots. Make their catalogue
// link nullable when necessary, like the existing invoice_items relationship,
// so deleting a legacy product does not delete a purchase document.
function detachLegacyPurchaseLinks() {
  const fk=db.prepare('PRAGMA foreign_key_list(purchase_items)').all() as any[];
  const column=db.prepare('PRAGMA table_info(purchase_items)').all() as any[];
  if(column.find(c=>c.name==='product_id')?.notnull===0&&fk.some(row=>row.from==='product_id'&&row.on_delete==='SET NULL'))return;
  db.exec(`
    CREATE TABLE purchase_items_cleanup_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL, hsn_code TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL, purchase_rate REAL NOT NULL,
      gst_rate REAL NOT NULL DEFAULT 18, gst_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0, batch_number TEXT NOT NULL DEFAULT '',
      mfg_date TEXT, expiry_date TEXT, rack_positions TEXT
    );
    INSERT INTO purchase_items_cleanup_new(id,purchase_id,product_id,product_name,hsn_code,quantity,purchase_rate,gst_rate,gst_amount,total_amount,batch_number,mfg_date,expiry_date,rack_positions)
      SELECT id,purchase_id,product_id,product_name,hsn_code,quantity,purchase_rate,gst_rate,gst_amount,total_amount,batch_number,mfg_date,expiry_date,rack_positions
      FROM purchase_items;
    DROP TABLE purchase_items;
    ALTER TABLE purchase_items_cleanup_new RENAME TO purchase_items;
    CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
    CREATE INDEX idx_purchase_items_product ON purchase_items(product_id);
  `);
}

export function deleteObsoleteStock() {
  return db.transaction(()=>{
    const cutoff=legacyCutoff();
    if(cutoff===null)return {deleted:0,batches:0,stockMovements:0,allocations:0};
    db.exec('CREATE TEMP TABLE old_stock_purge(id INTEGER PRIMARY KEY)');
    db.prepare('INSERT INTO old_stock_purge SELECT id FROM products WHERE is_active=0 AND physical_stock_key IS NULL AND id<?').run(cutoff);
    const count=(db.prepare('SELECT COUNT(*) AS n FROM old_stock_purge').get() as {n:number}).n;
    if(count===0){db.exec('DROP TABLE old_stock_purge');return {deleted:0,batches:0,stockMovements:0,allocations:0};}
    const ids='SELECT id FROM old_stock_purge';
    if(db.prepare(`SELECT id FROM purchase_items WHERE product_id IN (${ids}) LIMIT 1`).get())detachLegacyPurchaseLinks();
    const allocations=db.prepare(`DELETE FROM invoice_batch_allocations WHERE product_id IN (${ids}) OR batch_id IN (SELECT id FROM inventory_batches WHERE product_id IN (${ids}))`).run().changes;
    const stockMovements=db.prepare(`DELETE FROM stock_movements WHERE product_id IN (${ids}) OR batch_id IN (SELECT id FROM inventory_batches WHERE product_id IN (${ids}))`).run().changes;
    const batches=db.prepare(`DELETE FROM inventory_batches WHERE product_id IN (${ids})`).run().changes;
    const deleted=db.prepare(`DELETE FROM products WHERE id IN (${ids}) AND is_active=0`).run().changes;
    if(deleted!==count)throw new Error('Legacy stock changed during cleanup. No stock was removed.');
    db.exec('DROP TABLE old_stock_purge');
    if((db.pragma('foreign_key_check') as unknown[]).length)throw new Error('Stock cleanup would leave invalid database references.');
    writeAuditLog(null,'Local maintenance','OBSOLETE_STOCK_DELETED','product','legacy-stock',{deleted,batches,stockMovements,allocations});
    return {deleted,batches,stockMovements,allocations};
  }).immediate();
}
