import { db, writeAuditLog } from './db.ts';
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

      // Keep all customers, suppliers, users, settings and authentication data.
      // Clear the complete document/stock graph in foreign-key order, including
      // drafts, PDFs, revisions and old number reservations.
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
