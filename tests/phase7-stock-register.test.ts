import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSheet } from 'read-excel-file/node';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { stockWorkbookLayout } from '../server/stockWorkbookLayout.ts';
import { stockRowsFromSheets } from '../src/lib/stockWorkbook.ts';
import { parseRackPositions, formatRackPositions, compareProductsByRack, compareRackNames } from '../src/shared/stockRegister.ts';
import type { UserProfile } from '../src/shared/types.ts';
const temp = mkdtempSync(join(tmpdir(),'solanki-phase7-'));
process.env.DB_PATH = join(temp,'test.db');
const {db, initializeDatabase,writeAuditLog} = await import('../server/db.ts');
const {importStockRegister, previewStockRegister, stockRegisterStatus} = await import('../server/stockRegisterImport.ts');
const {countObsoleteStock,deleteObsoleteStock}=await import('../server/legacyStockCleanup.ts');
const {getProductStockSummary,getRackPositions,createNumberedStock} = await import('../server/inventory.ts');
const {saveDraftInvoice,finalizeInvoice,cancelInvoice,editFinalizedInvoice} = await import('../server/invoiceService.ts');
try {
  initializeDatabase(); initializeDatabase();
  db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES ('Tester','test@example.test','not-a-real-password','ADMIN')").run();
  const user = {id:1,name:'Tester',role:'ADMIN',permissions:{}} as UserProfile;
  db.prepare("INSERT INTO products(name,stock_provisional,master_code) VALUES ('Old provisional product',1,'OLD')").run();
  const oldId=Number((db.prepare('SELECT id FROM products').get() as any).id);
  db.prepare("INSERT INTO inventory_batches(product_id,batch_number,purchase_date,qty_received,qty_remaining) VALUES (?, 'OLD','2026-01-01',500,500)").run(oldId);
  db.prepare("INSERT INTO products(name, rack_tracked) VALUES ('Previous manual catalogue',1)").run();
  const manualId = Number((db.prepare('SELECT id FROM products WHERE name=?').get('Previous manual catalogue') as any).id);
  db.transaction(()=>createNumberedStock({productId:manualId,batchNumber:'OLD-MANUAL',purchaseDate:'2026-01-01',quantity:1,purchasePrice:0,supplierRef:'Old stock',movementType:'OPENING_STOCK',userId:1,userName:'Tester'},'C-1 1'))();
  assert.throws(()=>parseRackPositions('C-1 1 to 3',2));
  assert.throws(()=>parseRackPositions('C-1 1; c-1 1',2));
  assert.equal(formatRackPositions(parseRackPositions('C-51[A] 1 to 2; C-51[A] 5',3)), 'C-51[A] 1 to 2; C-51[A] 5');
  const fixture = process.argv[2];
  const main = fixture ? await readSheet(fixture) : [
    ['Chemical Name (As Written)','Rack Position','Stock Quantity','Packing / Weight','HSN Code','GST %','Grade','Manufacturer','Reference Price','Status'],
    ['Calcium Nitrate','C-1 1 to 49; C-62 1 to 37',86,'500gm','28342990',18,'L.R','Cosmochem',250,'Active'],
    ['Historical','C-1 1',1,'500gm','28342990',18,'L.R','Other','','Crossed Out']
  ];
  const crossed = fixture ? stockWorkbookLayout(readFileSync(fixture)).crossedRowsForColumn(2) : new Set<number>();
  const rows = fixture ? await previewStockRegister(readFileSync(fixture).toString('base64')) : stockRowsFromSheets(main,crossed);
  assert.deepEqual(rows,stockRowsFromSheets(main,crossed));
  let replacementRows=rows;
  if(fixture) {
    // Emulate the reported edit: change the rack in the main sheet only.
    // Keep the verification sheet intact (and therefore deliberately stale).
    const zipped=unzipSync(readFileSync(fixture));
    const xml=strFromU8(zipped['xl/worksheets/sheet1.xml']);
    const changedRack='C-60 UPDATED 1 to 100; C-60 (second heading, unclear) 1 to 139';
    const updatedXml=xml.replace(/<c r="C1343"[^>]*>[\s\S]*?<\/c>/,
      `<c r="C1343" s="36" t="inlineStr"><is><t>${changedRack}</t></is></c>`);
    assert.notEqual(updatedXml,xml);
    zipped['xl/worksheets/sheet1.xml']=strToU8(updatedXml);
    replacementRows=await previewStockRegister(Buffer.from(zipSync(zipped)).toString('base64'));
    assert.equal(replacementRows.length,rows.length);
    assert.equal(replacementRows[1341].rack_positions,changedRack);
    assert.equal(replacementRows[1341].status,'Active');
    assert.equal(replacementRows.filter(r=>r.status==='Crossed Out').length,154);
    assert.equal(replacementRows.filter(r=>r.status==='Active').reduce((n,r)=>n+Number(r.quantity),0),7047);
    console.log('Changed rack at Excel row 1343 imports despite the stale verification sheet');
  }
  const withoutVerification=stockRowsFromSheets([
    ['Chemical Name (As Written)','Rack Position','Stock Quantity','Packing / Weight','HSN Code','GST %','Reference Price'],
    ['New product','TEST 1',1,'500gm','28342990',18,125],
    ['Old crossed out','TEST 2',1,'500gm','28342990',18,''],
  ],new Set([3]));
  assert.equal(withoutVerification[0].status,'Active');
  assert.equal(withoutVerification[0].reference_price,125);
  assert.equal(withoutVerification[1].status,'Crossed Out');
  assert.throws(()=>importStockRegister(rows,user),/occupied/);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM inventory_batches').get() as any).n,2);
  const legacyInvoice=await finalizeInvoice({buyer_name:'Legacy test',buyer_state:'Maharashtra',items:[{product_id:oldId,product_name:'Old provisional product',quantity:1,hsn_code:'',gst_rate:18,rate:10,discount_type:'PERCENT',discount_value:0,unit:'Lit'}]},user);
  const oldPurchaseId=Number(db.prepare("INSERT INTO purchases(supplier_name,supplier_invoice_number,purchase_date) VALUES ('Legacy supplier','LEGACY','2026-01-01')").run().lastInsertRowid);
  db.prepare("INSERT INTO purchase_items(purchase_id,product_id,product_name,quantity,purchase_rate) VALUES (?,?,?,1,50)").run(oldPurchaseId,oldId,'Old provisional product');
  // Simulate the already completed one-time replacement on the user's PC.
  db.prepare("UPDATE products SET is_active=0,stock_provisional=0 WHERE id IN (?,?)").run(oldId,manualId);
  db.prepare("UPDATE inventory_batches SET qty_remaining=0,status='EXHAUSTED' WHERE product_id IN (?,?)").run(oldId,manualId);
  const liveRows=replacementRows;
  const imported=importStockRegister(liveRows,user);
  writeAuditLog(user.id,user.name,'PHYSICAL_STOCK_REGISTER_IMPORTED','product','stock-register',{mode:'replace'});
  console.log('Import result',imported);
  assert.equal(imported.packs,fixture?7047:86);
  assert.equal(imported.historical,fixture?154:1);
  assert.equal(getProductStockSummary(oldId).total_stock,0);
  assert.equal(getProductStockSummary(manualId).total_stock,0);
  assert.equal(stockRegisterStatus().activeProducts,imported.imported);
  assert.equal((db.prepare('SELECT is_active FROM products WHERE id=?').get(oldId) as any).is_active,0);
  assert.deepEqual(['C-10','C-2','C-1'].sort(compareRackNames),['C-1','C-2','C-10']);
  assert.deepEqual([{id:1,name:'Z',rack_positions:'C-10 1'},{id:2,name:'A',rack_positions:'C-2 11'},{id:3,name:'D',rack_positions:'C-2 2; C-10 1'},{id:4,name:'A',rack_positions:''},{id:5,name:'F',rack_positions:'C-1 9'}].sort(compareProductsByRack).map(p=>p.id),[5,3,2,1,4]);
  assert.equal(formatRackPositions([{rack:'C-10',number:1},{rack:'C-2',number:2},{rack:'C-1',number:3}]),'C-1 3; C-2 2; C-10 1');
  const p = db.prepare("SELECT * FROM products WHERE name='Calcium Nitrate' AND manufacturer='Cosmochem' AND packing='500gm'").get() as any;
  assert.equal(getProductStockSummary(p.id).available_stock,86);
  assert.equal(getRackPositions(p.id),'C-1 1 to 49; C-62 1 to 37');
  const priceRows=liveRows.map(r=>r.name==='Calcium Nitrate' && r.manufacturer==='Cosmochem' && r.packing==='500gm'?{...r,reference_price:250}:r);
  const repeat=importStockRegister(priceRows,user);
  assert.equal(repeat.packs,0);
  assert.equal(repeat.skipped,imported.packs);
  assert.equal((db.prepare('SELECT reference_price FROM products WHERE id=?').get(p.id) as any).reference_price,250);
  const payload = {buyer_name:'Test buyer',buyer_state:'Maharashtra',items:[{product_id:p.id,product_name:'Calcium Nitrate',hsn_code:p.hsn_code,gst_rate:p.gst_rate,quantity:5,preferred_rack:'C-62',rate:312.5,discount_type:'PERCENT' as const,discount_value:0,unit:'Pack'}]};
  const draft=saveDraftInvoice(payload,user);
  assert.equal(draft.items[0].rate,312.5);
  assert.equal(draft.items[0].preferred_rack,'C-62');
  assert.equal(getProductStockSummary(p.id).available_stock,86);
  const invoice=await finalizeInvoice({...payload,id:draft.id},user);
  assert.equal(invoice.items[0].rate,312.5);
  assert.equal(invoice.rack_allocations?.length,5);
  assert.ok(invoice.rack_allocations!.every(a=>a.rack_name==='C-62'));
  assert.deepEqual(invoice.rack_allocations!.map(a=>a.pack_number),[1,2,3,4,5]);
  assert.equal(getProductStockSummary(p.id).available_stock,81);
  const sample=liveRows.find(r=>r.name==='Calcium Nitrate'&&r.manufacturer==='Cosmochem'&&r.packing==='500gm')!;
  const priceUpdate=importStockRegister([{...sample,rack_positions:'',quantity:'',reference_price:299}],user);
  assert.equal(priceUpdate.packs,0);
  assert.equal(priceUpdate.updated,1);
  assert.equal(getProductStockSummary(p.id).available_stock,81);
  assert.equal((db.prepare('SELECT reference_price FROM products WHERE id=?').get(p.id) as any).reference_price,299);
  const updated=await editFinalizedInvoice(invoice.id,{...payload,items:[{...payload.items[0],rate:325,quantity:3}]},'Test edit',user);
  assert.equal(updated.items[0].rate,325);
  assert.equal(updated.rack_allocations?.length,3);
  assert.equal(getProductStockSummary(p.id).available_stock,83);
  await cancelInvoice(invoice.id,'Test cancellation',user);
  assert.equal(getProductStockSummary(p.id).available_stock,86);
  const {apiRouter}=await import('../server/routes.ts');
  async function route(method:string,path:string,body:any,params:Record<string,string>={}) {
    const layer=apiRouter.stack.find((l:any)=>l.route?.path===path && l.route.methods[method]);
    assert.ok(layer,'API route missing: '+path);
    const handler=(layer as any).route.stack.at(-1).handle;
    let status=200,result:any; const res:any={status(n:number){status=n;return this;},json(v:any){result=v;return this;}};
    await handler({user,body,params,query:{}},res);return {status,result};
  }
  const racks=await route('get','/stock/racks',{});
  assert.equal(racks.status,200);
  assert.equal(racks.result.packs.length, imported.packs);
  assert.ok(!racks.result.packs.some((row:any)=>row.product_id===manualId));
  const purchase=await route('post','/purchases',{supplier_name:'Test Supplier',supplier_invoice_number:'TEST-001',items:[{product_id:p.id,quantity:2,purchase_rate:100,gst_rate:18,rack_positions:'TEST-PURCHASE 1 to 2'}]});
  assert.equal(purchase.status,201,JSON.stringify(purchase.result));
  assert.equal(purchase.result.purchase.items[0].rack_positions,'TEST-PURCHASE 1 to 2');
  assert.equal(getProductStockSummary(p.id).available_stock,88);
  const conflict=await route('post','/purchases',{supplier_name:'Test Supplier',supplier_invoice_number:'TEST-002',items:[{product_id:p.id,quantity:2,purchase_rate:100,gst_rate:18,rack_positions:'TEST-PURCHASE 1 to 2'}]});
  assert.equal(conflict.status,400);
  assert.equal(getProductStockSummary(p.id).available_stock,88);
  const update=await route('put','/products/:id',{...p,reference_price:275},{id:String(p.id)});
  assert.equal(update.status,200,JSON.stringify(update.result));
  assert.equal(update.result.product.reference_price,275);
  const receive={productId:p.id,batchNumber:'NEW',purchaseDate:'2026-12-24',quantity:2,purchasePrice:50,supplierRef:'Test',movementType:'PURCHASE' as const,userId:1,userName:'Tester'};
  assert.throws(()=>db.transaction(()=>createNumberedStock(receive,'C-1 1 to 2'))(),/already occupied/);
  db.transaction(()=>createNumberedStock(receive,'TEST-RACK 1 to 2'))();
  assert.equal(getProductStockSummary(p.id).available_stock,90);
  assert.equal(getRackPositions(p.id).includes('TEST-RACK 1 to 2'),true);
  // Reusing a sold rack number must not allow cancelling into an occupied location.
  const second = await finalizeInvoice({...payload,items:[{...payload.items[0],quantity:1}]},user);
  const taken=second.rack_allocations![0];
  db.transaction(()=>createNumberedStock({...receive,quantity:1},taken.rack_name+' '+taken.pack_number))();
  await assert.rejects(()=>cancelInvoice(second.id,'Occupied rack',user),/another pack now occupies/);
  assert.equal((db.prepare('SELECT status FROM invoices WHERE id=?').get(second.id) as any).status,'FINALIZED');
  assert.equal((db.prepare('PRAGMA integrity_check').get() as any).integrity_check,'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  // Additive import: old stock remains, existing SKU receives new packs, and
  // unseen SKU is created. Duplicate same-SKU positions never increase stock.
  const sampleRow=liveRows.find(r=>r.name==='Calcium Nitrate'&&r.manufacturer==='Cosmochem'&&r.packing==='500gm')!;
  const incoming=[{...sampleRow,rack_positions:'ADDITIVE 1 to 3',quantity:3,reference_price:''},{...sampleRow,name:'Brand new SKU',rack_positions:'ADDITIVE 4 to 5',quantity:2,reference_price:150}];
  const before=getProductStockSummary(p.id).available_stock;
  const addition=await route('post','/products/import-master',{rows:incoming});
  assert.equal(addition.status,201,JSON.stringify(addition.result));
  assert.deepEqual(addition.result,{imported:1,stocked:1,updated:0,packs:5,skipped:0,historical:0});
  assert.equal(getProductStockSummary(p.id).available_stock,before+3);
  assert.equal(stockRegisterStatus().activeProducts,imported.imported+1);
  const same=await route('post','/products/import-master',{rows:incoming});
  assert.equal(same.result.packs,0);
  assert.equal(same.result.skipped,5);
  assert.equal(getProductStockSummary(p.id).available_stock,before+3);
  const beforeConflict=(db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=1').get() as any).n;
  const wrong=await route('post','/products/import-master',{rows:[{...sampleRow,rack_positions:'ADDITIVE 6',quantity:1,reference_price:999},{...sampleRow,name:'Conflicting SKU',rack_positions:'ADDITIVE 4',quantity:1}]});
  assert.equal(wrong.status,400);
  assert.match(wrong.result.error,/occupied/);
  assert.equal(getProductStockSummary(p.id).available_stock,before+3);
  assert.equal((db.prepare('SELECT reference_price FROM products WHERE id=?').get(p.id) as any).reference_price,275);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=1').get() as any).n,beforeConflict);
  assert.equal((await route('post','/products/import-master',{rows:incoming,mode:'replace',confirmReplacement:true})).status,400);
  // Purge only old inactive stock, keeping current balances and invoice/purchase snapshots.
  assert.equal(countObsoleteStock(),2);
  const backup=join(temp,'before-cleanup.db');
  await db.backup(backup);
  assert.ok(existsSync(backup));
  const activeBefore=stockRegisterStatus().activeProducts;
  const allRackPacksBefore=(await route('get','/stock/racks',{})).result.packs;
  const cleanup=deleteObsoleteStock();
  assert.equal(cleanup.deleted,2);
  assert.equal(countObsoleteStock(),0);
  assert.equal(deleteObsoleteStock().deleted,0);
  assert.equal(stockRegisterStatus().activeProducts,activeBefore);
  assert.deepEqual((await route('get','/stock/racks',{})).result.packs,allRackPacksBefore);
  assert.equal(db.prepare('SELECT id FROM products WHERE id=?').get(oldId),undefined);
  assert.equal((db.prepare('SELECT product_id FROM invoice_items WHERE invoice_id=?').get(legacyInvoice.id) as any).product_id,null);
  assert.equal((db.prepare('SELECT product_id FROM purchase_items WHERE purchase_id=?').get(oldPurchaseId) as any).product_id,null);
  assert.ok(db.prepare('SELECT id FROM invoices WHERE id=?').get(legacyInvoice.id));
  assert.ok(db.prepare('SELECT id FROM purchases WHERE id=?').get(oldPurchaseId));
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  assert.equal((db.prepare('PRAGMA integrity_check').get() as any).integrity_check,'ok');
  console.log('Phase 7 integration checks passed');
} finally { db.close(); rmSync(temp,{recursive:true,force:true}); }
