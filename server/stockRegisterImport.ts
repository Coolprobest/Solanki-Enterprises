import { readSheet } from 'read-excel-file/node';
import { stockWorkbookLayout } from './stockWorkbookLayout.ts';
import { stockRowsFromSheets } from '../src/shared/stockWorkbookRows.ts';
import { db, writeAuditLog } from './db.ts';
import { createNumberedStock } from './inventory.ts';
import { parseRackPositions, parseReferencePrice, stockRegisterKey, stockRegisterVariantKey, formatRackPositions, type RackPosition } from '../src/shared/stockRegister.ts';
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

interface ImportVariant {
  name:string; packing:string; grade:string; manufacturer:string; hsn_code:string; gst_rate:number;
  key:string; variantKey:string; positions:RackPosition[]; price:number|null; por:number; hasPrice:boolean;
}
function normalizeHsn(value:unknown) {
  const hsn=String(value??'').trim();
  return /^\d{7}$/.test(hsn)?'0'+hsn:hsn;
}

/** Additive only: never archive, replace, reset or delete stock. */
export function importStockRegister(rows: any[], user: Pick<UserProfile,'name'> & {id:number|null}) {
  if (!Array.isArray(rows)||!rows.length||rows.length>20000) fail('Select a valid stock workbook (maximum 20,000 rows).');
  const occupied=new Set<string>();
  const group=new Map<string,ImportVariant>();
  let total=0, historical=0;
  for(const [index,r] of rows.entries()){
    try{
      const status=String(r.status??'Active').trim().toUpperCase();
      if(status==='CROSSED OUT'){historical++;continue;}
      if(status!=='ACTIVE')throw new Error('Status must be Active or Crossed Out.');
      const name=String(r.name??'').trim(),packing=String(r.packing??'').trim();
      const grade=String(r.grade??'').trim(),manufacturer=String(r.manufacturer??'').trim();
      const hsn_code=normalizeHsn(r.hsn_code),gst_rate=Number(r.gst_rate);
      if(!name||!packing)throw new Error('Product name and packing are required.');
      if(!/^\d{4,8}$/.test(hsn_code))throw new Error('Enter a valid HSN code.');
      if(String(r.gst_rate??'').trim()===''||!Number.isFinite(gst_rate)||gst_rate<0||gst_rate>28)throw new Error('Enter a valid GST percentage.');
      const hasPrice=String(r.reference_price??'').trim()!=='';
      const price=parseReferencePrice(r.reference_price);
      const quantity=Number(r.quantity);
      const priceOnly=!String(r.rack_positions??'').trim()&&(String(r.quantity??'').trim()===''||quantity===0)&&hasPrice;
      const positions=priceOnly?[]:parseRackPositions(r.rack_positions,quantity);
      for(const pos of positions){
        const slot=JSON.stringify([pos.rack,pos.number]);
        if(occupied.has(slot))throw new Error('Duplicate rack position in the workbook: '+pos.rack+' '+pos.number);
        occupied.add(slot);
      }
      total+=positions.length;
      if(total>100000)throw new Error('This import exceeds 100,000 numbered packs.');
      const fields={name,packing,grade,manufacturer,hsn_code,gst_rate};
      const key=stockRegisterKey(fields),variantKey=stockRegisterVariantKey(fields);
      const prior=group.get(variantKey);
      if(prior){
        if(prior.key!==key)throw new Error('Matching SKU rows have conflicting HSN/GST details.');
        if(prior.hasPrice&&hasPrice&&(prior.price!==price.price||prior.por!==price.por))throw new Error('Matching SKU rows have conflicting reference prices.');
        prior.positions.push(...positions);
        if(hasPrice)Object.assign(prior,price,{hasPrice});
      }else group.set(variantKey,{...fields,key,variantKey,positions,...price,hasPrice});
    }catch(e:any){fail(`Row ${index+1} (${String(r.name??'')}): ${e.message}`);}
  }
  if(!group.size)fail('No active stock or reference-price updates found.');
  return db.transaction(()=>{
    const catalog=new Map<string,any[]>();
    for(const product of db.prepare('SELECT * FROM products WHERE is_active=1').all() as any[]){
      const variant=stockRegisterVariantKey(product);
      if(!catalog.has(variant))catalog.set(variant,[]);
      catalog.get(variant)!.push(product);
    }
    const slotLookup=db.prepare(`SELECT b.product_id,p.name FROM inventory_batches b JOIN products p ON p.id=b.product_id
      WHERE b.rack_name=? COLLATE NOCASE AND b.pack_number=? AND b.qty_remaining>0`);
    const updatePrice=db.prepare("UPDATE products SET reference_price=?, reference_price_is_por=?, updated_at=datetime('now') WHERE id=?");
    const insert=db.prepare(`INSERT INTO products(name,description,category,hsn_code,gst_rate,unit,selling_price,purchase_price,
      grade,manufacturer,packing,reference_price,reference_price_is_por,stock_provisional,physical_stock_key,rack_tracked)
      VALUES (?,?,'Laboratory Chemicals',?,?,'Pack',0,0,?,?,?,?,?,0,?,1)`);
    let imported=0, stocked=0, updated=0, packs=0, skipped=0;
    for(const p of group.values()){
      const candidates=catalog.get(p.variantKey)??[];
      const exact=candidates.filter(product=>normalizeHsn(product.hsn_code)===p.hsn_code&&Number(product.gst_rate)===p.gst_rate);
      if(candidates.length>0&&exact.length===0)fail(`SKU "${p.name}" already exists with different HSN/GST. Verify its tax fields in Products before importing.`);
      if(exact.length>1)fail(`More than one existing SKU matches "${p.name}" (${p.packing}, ${p.grade}, ${p.manufacturer}). Resolve the duplicate products first.`);
      const existing=exact[0];
      if(!existing&&!p.positions.length)fail(`Reference-price row "${p.name}" has no matching existing SKU. Include rack and quantity to create a new SKU.`);
      const fresh:RackPosition[]=[];
      for(const pos of p.positions){
        const occupant=slotLookup.get(pos.rack,pos.number) as {product_id:number;name:string}|undefined;
        if(!occupant)fresh.push(pos);
        else if(existing&&occupant.product_id===existing.id)skipped++;
        else fail(`Rack position ${pos.rack} ${pos.number} is occupied by "${occupant.name}". No stock was imported.`);
      }
      let productId:number;
      if(existing){
        productId=existing.id;
        if(fresh.length&&!existing.rack_tracked&&String(existing.unit).toLowerCase()!=='pack')fail(`SKU "${p.name}" is not measured in packs. Verify its unit in Products before importing numbered packs.`);
        if(p.hasPrice){updatePrice.run(p.price,p.por,productId);updated++;}
        if(fresh.length)stocked++;
      }else{
        const description=[p.packing,p.grade,p.manufacturer].filter(Boolean).join(' | ');
        productId=Number(insert.run(p.name,description,p.hsn_code,p.gst_rate,p.grade,p.manufacturer,p.packing,p.price,p.por,p.key).lastInsertRowid);
        imported++;
      }
      if(fresh.length){
        createNumberedStock({productId,batchNumber:'STOCK-IMPORT',purchaseDate:getTodayIST(),quantity:fresh.length,purchasePrice:existing?.purchase_price??0,supplierRef:'Stock import workbook',movementType:'OPENING_STOCK',userId:user.id,userName:user.name,reason:'Stock added from workbook'},formatRackPositions(fresh));
        packs+=fresh.length;
      }
    }
    db.prepare("INSERT OR IGNORE INTO product_units(name) VALUES ('Pack')").run();
    writeAuditLog(user.id,user.name,'STOCK_WORKBOOK_ADDED','product','stock-register',{imported,stocked,updated,packs,skipped,historical});
    return {imported,stocked,updated,packs,skipped,historical};
  })();
}
