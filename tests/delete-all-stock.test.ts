import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import type { UserProfile } from '../src/shared/types.ts';

const dir=mkdtempSync(join(tmpdir(),'solanki-delete-all-stock-'));
process.env.DB_PATH=join(dir,'test.db');
process.env.NODE_ENV='development';
delete process.env.ENABLE_TEST_STOCK_RESET;
const {db,initializeDatabase}=await import('../server/db.ts');
const {hashPassword,createSession,mapUserRow}=await import('../server/auth.ts');
const {apiRouter}=await import('../server/routes.ts');
const {createNumberedStock}=await import('../server/inventory.ts');
const {finalizeInvoice,editFinalizedInvoice,saveDraftInvoice,getNextAutomaticInvoiceNumber}=await import('../server/invoiceService.ts');
const {countTestStockData,clearTestStock}=await import('../server/testStockReset.ts');
try{
  initializeDatabase();
  const pw='administrator-test-password';
  const uid=Number(db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES ('Admin','admin@example.test',?,'ADMIN')").run(hashPassword(pw)).lastInsertRowid);
  const user=mapUserRow(db.prepare('SELECT * FROM users WHERE id=?').get(uid));
  const employee={...user,role:'EMPLOYEE'} as unknown as UserProfile;
  const customer=Number(db.prepare("INSERT INTO customers(name) VALUES ('Retained customer')").run().lastInsertRowid);
  const supplier=Number(db.prepare("INSERT INTO suppliers(name) VALUES ('Retained supplier')").run().lastInsertRowid);
  db.prepare("UPDATE business_settings SET starting_invoice_number=100 WHERE id=1").run();
  const p=Number(db.prepare("INSERT INTO products(name,unit,rack_tracked,hsn_code,gst_rate) VALUES ('Old Chemical A','Pack',1,'28342990',18)").run().lastInsertRowid);
  const p2=Number(db.prepare("INSERT INTO products(name,unit,rack_tracked,hsn_code,gst_rate) VALUES ('Old Chemical B','Pack',1,'28342990',18)").run().lastInsertRowid);
  db.prepare("INSERT INTO products(name,is_active) VALUES ('An old archived SKU',0)").run();
  const purchase=Number(db.prepare("INSERT INTO purchases(supplier_id,supplier_name,supplier_invoice_number,purchase_date) VALUES (?,'Retained supplier','TEST-1','2026-01-01')").run(supplier).lastInsertRowid);
  db.prepare("INSERT INTO purchase_items(purchase_id,product_id,product_name,quantity,purchase_rate) VALUES (?,?,?,3,20)").run(purchase,p,'Old Chemical A');
  const params={productId:p,batchNumber:'TEST',purchaseDate:'2026-01-01',quantity:3,purchasePrice:20,supplierRef:'Test purchase',purchaseId:purchase,movementType:'PURCHASE' as const,userId:uid,userName:user.name};
  db.transaction(()=>{
    createNumberedStock(params,'C-1 1 to 3');
    createNumberedStock({...params,productId:p2,purchaseId:null,quantity:1,movementType:'OPENING_STOCK'},'C-2 1');
  })();
  const payload={buyer_name:'Retained customer',buyer_state:'Maharashtra',customer_id:customer,items:[{product_id:p,product_name:'Old Chemical A',hsn_code:'28342990',gst_rate:18,quantity:1,rate:50,discount_type:'PERCENT' as const,discount_value:0,unit:'Pack'}]};
  const invoice=await finalizeInvoice(payload,user);
  await editFinalizedInvoice(invoice.id,{...payload,items:[{...payload.items[0],quantity:2}]},'Test edit',user);
  saveDraftInvoice(payload,user);
  const before=countTestStockData();
  assert.equal(before.products,3);assert.equal(before.occupiedPacks,2);
  assert.equal(before.invoices,2);assert.equal(before.purchases,1);
  assert.equal(getNextAutomaticInvoiceNumber(),101);
  const count=(table:string)=>(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as any).n;
  assert.ok(count('invoice_revisions'));assert.ok(count('invoice_documents'));assert.ok(count('invoice_batch_allocations'));

  const app=express();app.use(express.json());app.use('/api',apiRouter);
  const server=app.listen(0,'127.0.0.1');
  try{
    await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const token=createSession(uid).token;
    const port=(server.address() as any).port;
    const request=async(path:string,body?:any,authenticated=true)=>{
      const res=await fetch(`http://127.0.0.1:${port}/api${path}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(authenticated?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      return {status:res.status,body:await res.json()};
    };
    const path='/products/test-stock-reset';
    const confirmation={adminPassword:pw,confirmation:'DELETE ALL',confirmTestData:true};

    assert.equal((await request('/products/meta')).body.testStockResetEnabled,true);
    assert.deepEqual((await request(path)).body.counts,before);
    assert.equal((await request(path,confirmation,false)).status,401);
    assert.equal((await request(path,{...confirmation,adminPassword:'wrong'})).status,403);
    assert.equal((await request(path,{...confirmation,confirmTestData:false})).status,400);
    assert.equal((await request(path,{...confirmation,confirmation:'delete all'})).status,400);
    assert.throws(()=>clearTestStock({...confirmation,user:employee}),/privileges/);
    assert.deepEqual(countTestStockData(),before);
    process.env.NODE_ENV='production';
    assert.equal((await request('/products/meta')).body.testStockResetEnabled,false);
    assert.equal((await request(path)).status,403);
    assert.equal((await request(path,confirmation)).status,403);
    assert.deepEqual(countTestStockData(),before);
    process.env.NODE_ENV='development';
    process.env.ENABLE_TEST_STOCK_RESET='false';
    assert.equal((await request('/products/meta')).body.testStockResetEnabled,false);
    assert.equal((await request(path,confirmation)).status,403);
    assert.deepEqual(countTestStockData(),before);
    delete process.env.ENABLE_TEST_STOCK_RESET;

    const result=await request(path,confirmation);
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.deepEqual(result.body.before,before);
    assert.equal(result.body.after.products,0);assert.equal(result.body.after.occupiedPacks,0);
    assert.equal(result.body.after.invoices,0);assert.equal(result.body.after.purchases,0);
    assert.equal(getNextAutomaticInvoiceNumber(),100);
    for (const table of ['products','inventory_batches','stock_movements','historical_stock_register','invoices','invoice_items','invoice_batch_allocations','invoice_revisions','invoice_documents','invoice_number_registry','purchases','purchase_items'])assert.equal(count(table),0,table);
    assert.equal(count('customers'),1);assert.equal(count('suppliers'),1);assert.equal(count('users'),1);
    assert.equal((await request('/products')).body.products.length,0);
    assert.equal((await request('/stock/racks')).body.packs.length,0);
    assert.equal((await request('/products/meta')).status,200); // session preserved
    assert.equal(existsSync(join(dir,'backups')),false,'No backup should be created.');
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='TEST_STOCK_CLEARED' AND user_id=?").get(uid));
    assert.equal((await request(path,confirmation)).status,200); // repeatable
    const importResult=await request('/products/import-master',{rows:[{name:'Fresh Chemical',packing:'500gm',grade:'L.R',manufacturer:'Test',rack_positions:'C-1 1 to 4',quantity:4,hsn_code:'28342990',gst_rate:18,status:'Active'}]});
    assert.equal(importResult.status,201,JSON.stringify(importResult.body));assert.equal(importResult.body.packs,4);
    assert.equal(countTestStockData().products,1);
    assert.equal(countTestStockData().occupiedPacks,4);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  assert.deepEqual(db.pragma('integrity_check'),[{integrity_check:'ok'}]);
  console.log('Delete All Stock passed: explicit confirmation, admin password, production disable, complete reset, no backup, retained customers/settings/session, and fresh additive import.');
}finally{db.close();rmSync(dir,{recursive:true,force:true});}
