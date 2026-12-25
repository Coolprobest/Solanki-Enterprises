import { db, writeAuditLog } from './db.ts';
import { requireAdminPassword } from './auth.ts';
import type { UserProfile } from '../src/shared/types.ts';
import { importStockRegister } from './stockRegisterImport.ts';
import { getNextAutomaticInvoiceNumber } from './invoiceService.ts';

export function countTestStockData() {
  const count = (table:string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n:number}).n;
  return {
    products:count('products'),
    activeProducts:(db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=1').get() as {n:number}).n,
    batches:count('inventory_batches'),
    occupiedPacks:(db.prepare('SELECT COUNT(*) AS n FROM inventory_batches WHERE rack_name IS NOT NULL AND qty_remaining>0').get() as {n:number}).n,
    invoices:count('invoices'),
    purchases:count('purchases'),
    customers:count('customers'),
  };
}

// Shared by the one-time replacement command and development-only reset.
function deleteTestStockGraph(): void {
  // Keep customers, suppliers, users, sessions, settings and the audit trail.
  db.exec(`
    DELETE FROM invoice_batch_allocations;
    DELETE FROM invoice_revisions;
    DELETE FROM invoice_documents;
    DELETE FROM invoice_items;
    DELETE FROM invoice_number_registry;
    DELETE FROM invoices;
    DELETE FROM stock_movements;
    DELETE FROM inventory_batches;
    DELETE FROM purchase_items;
    DELETE FROM purchases;
    DELETE FROM products;
    DELETE FROM historical_stock_register;
  `);
}

export function testStockResetEnabled(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.ENABLE_TEST_STOCK_RESET !== 'false';
}

/** Development-only administrative action. Everything in the reset scope
 * must be test data. This intentionally creates no backup. */
export function clearTestStock(params:{
  user:UserProfile; adminPassword:unknown; confirmation:unknown; confirmTestData:unknown;
}) {
  const reject=(message:string,statusCode:number):never=>{throw Object.assign(new Error(message),{statusCode});};
  if(!testStockResetEnabled())reject('Test stock reset is disabled in production.',403);
  if(params.user.role!=='ADMIN')reject('Administrator privileges are required.',403);
  if(params.confirmation!=='DELETE ALL'||params.confirmTestData!==true) {
    reject('Confirm all documents are test data and type DELETE ALL.',400);
  }
  // Password verification and throttling are outside the reset transaction.
  requireAdminPassword(params.user,params.adminPassword);
  return db.transaction(()=>{
    const before=countTestStockData();
    deleteTestStockGraph();
    const after=countTestStockData();
    if(after.products||after.batches||after.occupiedPacks||after.invoices||after.purchases||
       after.customers!==before.customers||(db.pragma('foreign_key_check') as unknown[]).length) {
      throw new Error('The stock reset did not reconcile. No changes were committed.');
    }
    const nextInvoiceNumber=getNextAutomaticInvoiceNumber();
    writeAuditLog(params.user.id,params.user.name,'TEST_STOCK_CLEARED','product','stock-register',{
      before,after,next_invoice_number:nextInvoiceNumber,
      confirmed_test_data:true,backup_created:false,
    });
    return {before,after,nextInvoiceNumber};
  }).immediate();
}

/**
 * Only for explicitly confirmed test databases. Replace the entire inventory
 * and reset test documents and their bill-number reservations together.
 * Normal workbook import is additive and does not call this function.
 */
export function replaceTestStock(rows: any[], options:{preview:boolean;expectedDataVersion?:number;workbookName:string}) {
  let result: {before:ReturnType<typeof countTestStockData>; after:ReturnType<typeof countTestStockData>; imported:ReturnType<typeof importStockRegister>; nextInvoiceNumber:number}|undefined;
  const previewRollback = new Error('ROLLBACK_RESET_PREVIEW');
  try {
    db.transaction(()=>{
      if(options.expectedDataVersion!==undefined && db.pragma('data_version',{simple:true})!==options.expectedDataVersion) {
        throw new Error('The database changed while preparing the reset. Stop the running application and retry.');
      }
      const before = countTestStockData();

      deleteTestStockGraph();
      // The existing importer validates every active SKU and every pack
      // position. A bad workbook rolls the whole reset back, including deletes.
      const imported = importStockRegister(rows,{id:null,name:'Local maintenance'});
      if(imported.packs<1 || imported.imported<1 || imported.skipped!==0) {
        throw new Error('A replacement workbook must contain at least one active SKU with numbered stock.');
      }
      if((db.pragma('foreign_key_check') as unknown[]).length)throw new Error('The reset would leave invalid database references.');
      const after = countTestStockData();
      if(after.products!==imported.imported || after.batches!==imported.packs || after.occupiedPacks!==imported.packs ||
         after.activeProducts!==after.products || after.invoices!==0 || after.purchases!==0 || after.customers!==before.customers) {
        throw new Error('The replacement did not reconcile; no changes were saved.');
      }
      result={before,after,imported,nextInvoiceNumber:getNextAutomaticInvoiceNumber()};
      // Keep an explicit maintenance audit trail. These previous logs do not
      // recreate any old product, invoice, rack or purchase record.
      writeAuditLog(null,'Local maintenance','TEST_DATA_STOCK_REPLACED','product','stock-register',{
        workbook:options.workbookName,before,after,next_invoice_number:result.nextInvoiceNumber,
      });
      if(options.preview) throw previewRollback;
    }).immediate();
  }catch(err){
    if(err!==previewRollback)throw err;
  }
  return result!;
}
