import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import type { UserProfile } from '../src/shared/types.ts';

const dir=mkdtempSync(join(tmpdir(),'solanki-test-stock-reset-'));
process.env.DB_PATH=join(dir,'test.db');
const {db,initializeDatabase}=await import('../server/db.ts');
const {createNumberedStock}=await import('../server/inventory.ts');
const {finalizeInvoice,editFinalizedInvoice,saveDraftInvoice,getNextAutomaticInvoiceNumber}=await import('../server/invoiceService.ts');
const {replaceTestStock,countTestStockData}=await import('../server/testStockReset.ts');
const {previewStockRegister}=await import('../server/stockRegisterImport.ts');

try{
  initializeDatabase();
  const uid=Number(db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES ('Admin','admin@example.test','test','ADMIN')").run().lastInsertRowid);
  const admin={id:uid,name:'Admin',role:'ADMIN',permissions:{}} as UserProfile;
  const customer=Number(db.prepare("INSERT INTO customers(name) VALUES ('Kept customer')").run().lastInsertRowid);
  const supplier=Number(db.prepare("INSERT INTO suppliers(name) VALUES ('Kept supplier')").run().lastInsertRowid);
  db.prepare("UPDATE business_settings SET business_name='Kept settings', starting_invoice_number=42 WHERE id=1").run();
  const old=Number(db.prepare("INSERT INTO products(name,rack_tracked,unit,hsn_code,gst_rate,physical_stock_key) VALUES ('Old test product',1,'Pack','28342990',18,'OLD')").run().lastInsertRowid);
  const purchase=Number(db.prepare("INSERT INTO purchases(supplier_id,supplier_name,supplier_invoice_number,purchase_date) VALUES (?,'Kept supplier','TEST-PUR','2026-01-01')").run(supplier).lastInsertRowid);
  db.prepare("INSERT INTO purchase_items(purchase_id,product_id,product_name,quantity,purchase_rate) VALUES (?,?,?,3,20)").run(purchase,old,'Old test product');
  db.transaction(()=>createNumberedStock({productId:old,batchNumber:'OLD',purchaseDate:'2026-01-01',quantity:3,purchasePrice:20,supplierRef:'Old purchase',purchaseId:purchase,movementType:'PURCHASE',userId:uid,userName:admin.name},'C-1 1 to 3'))();
  const payload={buyer_name:'Kept customer',buyer_state:'Maharashtra',customer_id:customer,items:[{product_id:old,product_name:'Old test product',hsn_code:'28342990',gst_rate:18,quantity:1,rate:100,discount_type:'PERCENT' as const,discount_value:0,unit:'Pack'}]};
  const finalized=await finalizeInvoice(payload,admin);
  await editFinalizedInvoice(finalized.id,{...payload,items:[{...payload.items[0],quantity:2}]},'Test revision',admin);
  saveDraftInvoice(payload,admin);
  const count=(table:string)=>(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as any).n;
  assert.ok(count('invoice_revisions'));assert.ok(count('invoice_documents'));assert.ok(count('invoice_batch_allocations'));
  assert.equal(getNextAutomaticInvoiceNumber(),43);
  const before=countTestStockData();
  const rows=[{name:'Replacement SKU',packing:'500gm',grade:'L.R',manufacturer:'Test',hsn_code:'28342990',gst_rate:18,quantity:2,rack_positions:'C-1 1 to 2',reference_price:150,status:'Active'}];
  const preview=replaceTestStock(rows,{preview:true,workbookName:'test.xlsx'});
  assert.equal(preview.after.products,1);assert.equal(preview.after.occupiedPacks,2);
  assert.equal(preview.after.invoices,0);assert.equal(preview.after.purchases,0);
  assert.equal(preview.nextInvoiceNumber,42);assert.deepEqual(countTestStockData(),before);
  assert.ok(count('invoice_revisions'));assert.ok(count('invoice_documents'));assert.ok(count('invoice_number_registry'));
  assert.throws(()=>replaceTestStock([...rows,{...rows[0],name:'Conflicting SKU'}],{preview:false,workbookName:'invalid.xlsx'}),/Duplicate rack position/);
  assert.deepEqual(countTestStockData(),before);assert.equal(getNextAutomaticInvoiceNumber(),43);
  assert.throws(()=>replaceTestStock([{...rows[0],status:'Crossed Out'}],{preview:false,workbookName:'empty.xlsx'}),/No active stock/);
  assert.deepEqual(countTestStockData(),before);

  // Test the actual CLI against the provided stock workbook when available.
  const fixture=process.argv[2]&&resolve(process.argv[2]);
  if(fixture){
    const actual=await previewStockRegister(readFileSync(fixture).toString('base64'));
    const expected=replaceTestStock(actual,{preview:true,workbookName:'fixture.xlsx'});
    const script=resolve('scripts/replace-test-stock.ts');
    const invoke=(...args:string[])=>spawnSync(process.execPath,['--experimental-strip-types',script,fixture,...args],{encoding:'utf8',env:process.env,timeout:60000});
    const trial=invoke();assert.equal(trial.status,0,trial.stdout+trial.stderr);assert.match(trial.stdout,/PREVIEW PASSED/);
    assert.deepEqual(countTestStockData(),before);
    assert.equal(getNextAutomaticInvoiceNumber(),43);
    const applied=invoke('--apply');assert.equal(applied.status,0,applied.stdout+applied.stderr);
    assert.match(applied.stdout,/REPLACEMENT COMPLETE/);
    assert.deepEqual(countTestStockData(),expected.after);
    const backups=readdirSync(join(dir,'backups'));
    assert.equal(backups.length,1);
    const backup=new Database(join(dir,'backups',backups[0]),{readonly:true,fileMustExist:true});
    try{
      assert.equal((backup.prepare('SELECT COUNT(*) n FROM products').get() as any).n,before.products);
      assert.equal((backup.prepare('SELECT COUNT(*) n FROM invoices').get() as any).n,before.invoices);
      assert.deepEqual(backup.pragma('integrity_check'),[{integrity_check:'ok'}]);
    }finally{backup.close();}
    console.log('Actual workbook replacement:',expected.after.activeProducts,'SKUs;',expected.after.occupiedPacks,'packs.');
  }else{
    const applied=replaceTestStock(rows,{preview:false,workbookName:'replacement.xlsx'});
    assert.deepEqual(applied.after,preview.after);
  }

  for(const table of ['invoices','invoice_items','invoice_documents','invoice_revisions','invoice_batch_allocations','invoice_number_registry','purchases','purchase_items']){
    assert.equal(count(table),0,table);
  }
  assert.equal((db.prepare('SELECT COUNT(*) n FROM products WHERE id=?').get(old) as any).n,0);
  assert.equal((db.prepare('SELECT name FROM customers WHERE id=?').get(customer) as any).name,'Kept customer');
  assert.equal((db.prepare('SELECT name FROM suppliers WHERE id=?').get(supplier) as any).name,'Kept supplier');
  assert.equal((db.prepare('SELECT name FROM users WHERE id=?').get(uid) as any).name,'Admin');
  assert.equal((db.prepare('SELECT business_name FROM business_settings WHERE id=1').get() as any).business_name,'Kept settings');
  assert.equal(getNextAutomaticInvoiceNumber(),42);
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='TEST_DATA_STOCK_REPLACED'").get());
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  assert.deepEqual(db.pragma('integrity_check'),[{integrity_check:'ok'}]);
  console.log('Test-data stock reset passed: preview rollback, invalid-workbook rollback, complete reset, retained account/settings/customers, bill number reset and backup verified.');
}finally{db.close();rmSync(dir,{recursive:true,force:true});}
