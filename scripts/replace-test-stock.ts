import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const args=process.argv.slice(2);
const apply=args.includes('--apply');
const files=args.filter(a=>a!=='--apply');
if(files.length!==1 || files[0].startsWith('--')){
  console.error('Usage: npm run stock:replace -- "C:\\path\\new-stock.xlsx" [--apply]');
  console.error('Without --apply, this is a rollback-only preview. With --apply, all TEST invoices, purchases and stock are replaced.');
  process.exitCode=1;
}else{
  const workbook=resolve(files[0]);
  const targetDb=process.env.DB_PATH?resolve(process.env.DB_PATH):resolve('data','solanki_billing.db');
  try{
    if(!existsSync(workbook)||!statSync(workbook).isFile()||extname(workbook).toLowerCase()!=='.xlsx')throw new Error('Select an existing .xlsx workbook.');
    if(statSync(workbook).size>6*1024*1024)throw new Error('The workbook exceeds 6 MB.');
    if(!existsSync(targetDb)||statSync(targetDb).size===0)throw new Error('No existing billing database found at '+targetDb+'. Run this command from the billing project folder or configure DB_PATH.');
    const {db,dbPath,initializeDatabase}=await import('../server/db.ts');
    try{
      initializeDatabase();
      console.log('Database:',dbPath);
      console.log('Workbook:',workbook);
      const {previewStockRegister}=await import('../server/stockRegisterImport.ts');
      const {replaceTestStock}=await import('../server/testStockReset.ts');
      const rows=await previewStockRegister(readFileSync(workbook).toString('base64'));
      const version=db.pragma('data_version',{simple:true}) as number;
      // Validate the exact replacement, then roll back every change.
      const preview=replaceTestStock(rows,{preview:true,expectedDataVersion:version,workbookName:basename(workbook)});
      console.log('Existing products:',preview.before.products,'| occupied packs:',preview.before.occupiedPacks);
      console.log('Test invoices to remove (including drafts/cancelled):',preview.before.invoices);
      console.log('Test purchases to remove:',preview.before.purchases);
      console.log('New workbook:',preview.after.products,'SKUs,',preview.after.occupiedPacks,'numbered packs; crossed-out rows skipped:',preview.imported.historical);
      console.log('Customers retained:',preview.after.customers);
      console.log('Next bill number:',preview.nextInvoiceNumber);
      if(!apply){
        console.log('PREVIEW PASSED — no data was changed.');
        console.log('If these are the correct totals and ALL existing invoices and purchases are test data, run the same command with --apply.');
      }else{
        const backupDir=join(dirname(dbPath),'backups');
        mkdirSync(backupDir,{recursive:true});
        const backup=join(backupDir,'before-test-stock-replacement-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)+'.db');
        await db.backup(backup);
        console.log('Backup created:',backup);
        const result=replaceTestStock(rows,{preview:false,expectedDataVersion:version,workbookName:basename(workbook)});
        console.log('REPLACEMENT COMPLETE — previous products, packs, invoices and purchases removed.');
        console.log('New active SKUs:',result.after.activeProducts,'| numbered packs:',result.after.occupiedPacks);
        console.log('Next bill number:',result.nextInvoiceNumber);
        console.log('Customers, suppliers, administrator, business settings and maintenance audit logs retained.');
      }
    }finally{db.close();}
  }catch(error:any){
    console.error('Stock replacement failed:',error?.message||error);
    console.error('No stock or invoice deletion was committed.');
    process.exitCode=1;
  }
}
