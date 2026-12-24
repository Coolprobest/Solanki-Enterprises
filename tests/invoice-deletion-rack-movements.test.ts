import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {UserProfile} from '../src/shared/types.ts';

const dir=mkdtempSync(join(tmpdir(),'solanki-delete-rack-'));
process.env.DB_PATH=join(dir,'test.db');
const {db,initializeDatabase}=await import('../server/db.ts');
const {hashPassword,mapUserRow,createSession}=await import('../server/auth.ts');
const {finalizeInvoice,cancelInvoice,deleteUnissuedInvoice,getNextAutomaticInvoiceNumber,editFinalizedInvoice,updateInvoicePayment}=await import('../server/invoiceService.ts');
const {createNumberedStock,createBatchFromPurchase,getProductStockSummary,getRackPositions,moveNumberedRackStock}=await import('../server/inventory.ts');
const {apiRouter}=await import('../server/routes.ts');
try{
  initializeDatabase();
  const password='test-admin-password';
  db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES ('Test Admin','test@example.test',?,'ADMIN')").run(hashPassword(password));
  const user=mapUserRow(db.prepare('SELECT * FROM users').get());
  const other={...user,role:'EMPLOYEE'} as unknown as UserProfile;
  const a=Number(db.prepare("INSERT INTO products(name,rack_tracked,hsn_code,gst_rate,unit) VALUES ('Chemical A',1,'28342990',18,'Pack')").run().lastInsertRowid);
  const b=Number(db.prepare("INSERT INTO products(name,rack_tracked,hsn_code,gst_rate,unit) VALUES ('Chemical B',1,'28342990',18,'Pack')").run().lastInsertRowid);
  const c=Number(db.prepare("INSERT INTO products(name,hsn_code,gst_rate,unit) VALUES ('Mixed batch','28342990',18,'Lit')").run().lastInsertRowid);
  const receipt=(productId:number,quantity:number)=>({productId,quantity,batchNumber:'TEST',purchaseDate:'2026-01-01',
    purchasePrice:123,supplierRef:'Test',movementType:'OPENING_STOCK' as const,userId:user.id,userName:user.name});
  db.transaction(()=>createNumberedStock(receipt(a,5),'C-1 1 to 5'))();
  db.transaction(()=>createNumberedStock(receipt(a,2),'C-2 1 to 2'))();
  db.transaction(()=>createNumberedStock(receipt(b,1),'C-2 3'))();
  const stock=(id=a)=>getProductStockSummary(id).total_stock;
  const avail=(id=a)=>getProductStockSummary(id).available_stock;
  const item=(productId=a,quantity=2)=>({product_id:productId,product_name:'Chemical',quantity,hsn_code:'28342990',gst_rate:18,rate:100,unit:productId===c?'Lit':'Pack',discount_type:'PERCENT' as const,discount_value:0});
  const make=(invoice_number?:number,items=[item()])=>finalizeInvoice({buyer_name:'Test buyer',buyer_state:'Maharashtra',items,invoice_number},user);
  const remove=(id:number,pass:unknown=password,confirmed:unknown=true,actor=user)=>deleteUnissuedInvoice(id,'Order not delivered',confirmed,pass,actor);
  const row=(table:string,id:number)=>db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  const registry=(n:number)=>db.prepare('SELECT * FROM invoice_number_registry WHERE invoice_number=?').get(n);
  const count=(table:string,invoiceId:number)=>Number((db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE invoice_id=?`).get(invoiceId) as any).n);
  const first=await make();
  assert.equal(first.invoice_number,1);
  assert.equal(stock(),5);
  assert.throws(()=>remove(first.id,'bad password'),/Incorrect administrator password/);
  assert.throws(()=>remove(first.id,password,false),/Confirm/);
  assert.throws(()=>remove(first.id,password,true,other),/privileges/);
  assert.equal(stock(),5);assert.ok(row('invoices',first.id));assert.ok(registry(1));
  // Edited invoice contains revisions, both active/reversed allocations, and PDF.
  await editFinalizedInvoice(first.id,{buyer_name:'Test buyer',buyer_state:'Maharashtra',items:[item(a,3)]},'Test edit',user);
  assert.equal(stock(),4);
  assert.equal(count('invoice_revisions',first.id),1);
  assert.equal(count('invoice_documents',first.id),1);
  assert.equal(remove(first.id).stock_restored,true);
  assert.equal(stock(),7);assert.equal(getRackPositions(a),'C-1 1 to 5; C-2 1 to 2');
  assert.equal(row('invoices',first.id),undefined);
  for(const table of ['invoice_items','invoice_batch_allocations','invoice_revisions','invoice_documents'])assert.equal(count(table,first.id),0);
  assert.equal(registry(1),undefined);assert.equal(getNextAutomaticInvoiceNumber(),1);
  const audit=db.prepare("SELECT * FROM audit_logs WHERE action='UNISSUED_INVOICE_DELETED' AND entity_id=?").get(String(first.id)) as any;
  assert.ok(audit);assert.equal(JSON.parse(audit.details_json).reason,'Order not delivered');
  assert.ok(!audit.details_json.includes(password));

  const cancelled=await make(1);
  assert.notEqual(cancelled.id,first.id);
  await cancelInvoice(cancelled.id,'Normal cancellation',user);
  assert.equal(stock(),7);assert.ok(registry(1));
  await assert.rejects(make(1),/cannot be reused/);
  const later=await make(5,[item(a,1)]);
  assert.equal(stock(),6);
  assert.equal(remove(cancelled.id).stock_restored,false);
  assert.equal(stock(),6);assert.equal(getNextAutomaticInvoiceNumber(),6);
  const reused=await make(1,[item(a,1)]);
  assert.equal(reused.invoice_number,1);assert.equal(getNextAutomaticInvoiceNumber(),6);
  updateInvoicePayment(reused.id,20,user);
  assert.throws(()=>remove(reused.id),/recorded payment/);
  updateInvoicePayment(reused.id,0,user);
  assert.throws(()=>remove(reused.id),/recorded payment/);
  assert.ok(row('invoices',reused.id));assert.ok(row('invoices',later.id));
  assert.equal(stock(),5);
  // Rack cancellation cannot silently overwrite a replacement pack.
  const conflictInvoice=await make(6,[item(a,1)]);
  const conflict=conflictInvoice.rack_allocations?.[0];
  assert.ok(conflict);
  db.transaction(()=>createNumberedStock(receipt(b,1),`${conflict.rack_name} ${conflict.pack_number}`))();
  const before=stock();
  assert.throws(()=>remove(conflictInvoice.id),/another pack now occupies/);
  assert.equal(stock(),before);assert.ok(registry(6));assert.ok(row('invoices',conflictInvoice.id));

  // Repeated invoice lines allocated from one unnumbered batch must restore exactly.
  createBatchFromPurchase(receipt(c,10));
  const mixed=await make(7,[item(c,2),item(c,3)]);
  assert.equal(stock(c),5);
  remove(mixed.id);
  assert.equal(stock(c),10);
  assert.equal(getNextAutomaticInvoiceNumber(),7);

  // Exercise actual route authentication, authorization and password checks.
  const express=(await import('express')).default;
  const app=express();app.use(express.json());app.use('/api',apiRouter);
  const http=app.listen(0,'127.0.0.1');
  try{
    await new Promise<void>((resolve,reject)=>{http.once('listening',resolve);http.once('error',reject);});
    const port=(http.address() as any).port;
    const token=createSession(user.id).token;
    const post=async(path:string,body:any,auth=true)=>{
      const res=await fetch(`http://127.0.0.1:${port}/api${path}`,{method:'POST',
        headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
      return {status:res.status,body:await res.json()};
    };
    const path=`/invoices/${later.id}/delete-unissued`;
    const input={reason:'Order not delivered',confirmUnissued:true,adminPassword:password};
    assert.equal((await post(path,input,false)).status,401);
    assert.equal((await post(path,{...input,adminPassword:'invalid'})).status,403);
    assert.equal((await post(path,{...input,confirmUnissued:false})).status,400);
    const deletion=await post(path,input);assert.equal(deletion.status,200,JSON.stringify(deletion.body));
    assert.equal(deletion.body.invoice_number,5);
    assert.equal(registry(5),undefined);

    const activePacks=()=>db.prepare('SELECT * FROM inventory_batches WHERE product_id=? AND rack_name=? AND qty_remaining=1 ORDER BY pack_number').all(a,'C-2') as any[];
    const old=activePacks()[0];
    assert.ok(old);
    const transfer={mode:'transfer',product_id:a,rack:'C-2',batch_ids:[old.id],destination_rack:'C-1',starting_number:20,reason:'Shift rack'};
    const n=stock();
    assert.equal((await post('/stock/racks/move',transfer,false)).status,401);
    const wrongRack=await post('/stock/racks/move',{...transfer,rack:'C-99'});
    assert.equal(wrongRack.status,400);
    const occupied=await post('/stock/racks/move',{...transfer,destination_rack:'C-2',starting_number:3});
    assert.equal(occupied.status,400);
    db.transaction(()=>createNumberedStock(receipt(b,1),'C-3 1'))();
    const occupiedOther=await post('/stock/racks/move',{...transfer,destination_rack:'C-3',starting_number:1});
    assert.equal(occupiedOther.status,400);
    assert.equal(stock(),n);
    const moved=await post('/stock/racks/move',transfer);assert.equal(moved.status,200,JSON.stringify(moved.body));
    assert.equal(moved.body.destination,'C-1 20');assert.equal(stock(),n);
    assert.equal((row('inventory_batches',old.id) as any).qty_remaining,0);
    const newBatch=db.prepare("SELECT * FROM inventory_batches WHERE rack_name='C-1' AND pack_number=20 AND qty_remaining=1").get() as any;
    assert.equal(newBatch.product_id,a);assert.equal(newBatch.purchase_price,old.purchase_price);assert.equal(newBatch.purchase_date,old.purchase_date);
    assert.equal((db.prepare("SELECT SUM(quantity_change) n FROM stock_movements WHERE reference_id=? AND reference_type LIKE 'RACK_TRANSFER_%'").get(old.id) as any).n,0);
    assert.equal((await post('/stock/racks/move',transfer)).status,400); // stale batch
    const out={mode:'out',product_id:a,rack:'C-1',batch_ids:[newBatch.id],reason:'Damaged pack'};
    assert.equal((await post('/stock/racks/move',{...out,batch_ids:[newBatch.id,old.id]})).status,400);
    assert.equal(stock(),n); // no partial removal
    assert.equal((await post('/stock/racks/move',out)).status,200);assert.equal(stock(),n-1);
    assert.equal((await post('/stock/racks/move',out)).status,400);
    const expiredParams={...receipt(a,1),expiryDate:'2020-01-01'};
    db.transaction(()=>createNumberedStock(expiredParams,'C-4 1'))();
    const expired=db.prepare("SELECT id FROM inventory_batches WHERE rack_name='C-4'").get() as any;
    const availableBefore=avail();
    const expiredMove=moveNumberedRackStock({mode:'transfer',productId:a,rack:'C-4',batchIds:[expired.id],destinationRack:'C-5',startingNumber:1,reason:'Move expired stock',userId:user.id,userName:user.name});
    assert.equal(expiredMove.destination,'C-5 1');assert.equal(avail(),availableBefore);
    assert.equal((db.prepare("SELECT status FROM inventory_batches WHERE rack_name='C-5' AND qty_remaining=1").get() as any).status,'EXPIRED');
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='RACK_STOCK_TRANSFER'").get());
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='RACK_STOCK_OUT'").get());
    const get=async(path:string)=>{
      const res=await fetch(`http://127.0.0.1:${port}/api${path}`,{headers:{Authorization:'Bearer '+token}});
      assert.equal(res.status,200);
      return await res.json();
    };
    const history=await get('/stock/racks/history?rack=C-1');
    assert.ok(history.movements.some((m:any)=>m.reference_type==='RACK_TRANSFER_IN'&&m.reason.includes('C-2')&&m.reason.includes('C-1 20')));
    assert.ok(history.movements.some((m:any)=>m.reference_type==='RACK_STOCK_OUT'&&m.pack_number===20));
    const racks=await get('/stock/racks');
    assert.ok(racks.racks.includes('C-4')); // emptied source stays accessible for history/receipts
    assert.ok(!racks.packs.some((p:any)=>p.rack==='C-4'));


    // Direct rack stock in preserves existing positions and rejects duplicates.
    const stockBefore=stock();
    const stockIn={quantity_change:2,rack_positions:'C-1 30 to 31',reason:'Stock received'};
    assert.equal((await post(`/products/${a}/adjust-stock`,stockIn)).status,200);
    assert.equal(stock(),stockBefore+2);
    assert.equal((await post(`/products/${a}/adjust-stock`,stockIn)).status,400);
    assert.equal(stock(),stockBefore+2);
    // Password lockout applies only to this destructive action.
    for(let i=0;i<4;i++) assert.throws(()=>remove(conflictInvoice.id,'wrong'),/Incorrect/);
    assert.throws(()=>remove(conflictInvoice.id,'wrong'),/Too many/);
    assert.throws(()=>remove(conflictInvoice.id,password),/Too many/);
  }finally{await new Promise<void>(resolve=>http.close(()=>resolve()));}
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  assert.deepEqual(db.pragma('integrity_check'),[{integrity_check:'ok'}]);
  console.log('Invoice deletion, password protection, stock reversal, bill-number reuse, rack stock-in/out and transfers passed.');
}finally{db.close();rmSync(dir,{recursive:true,force:true});}
