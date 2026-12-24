import 'dotenv/config';
import { db, dbPath, initializeDatabase } from '../server/db.ts';
import { countObsoleteStock, deleteObsoleteStock } from '../server/legacyStockCleanup.ts';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

try {
  initializeDatabase();
  const count=countObsoleteStock();
  if(!count) {
    console.log('No obsolete archived stock from a previous physical master replacement was found. No stock changed.');
  } else {
    const backupDir=join(dirname(dbPath),'backups');
    mkdirSync(backupDir,{recursive:true});
    const filename=join(backupDir,'before-old-stock-cleanup-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)+'.db');
    await db.backup(filename);
    const activeBefore=(db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=1').get() as {n:number}).n;
    const result=deleteObsoleteStock();
    const activeAfter=(db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active=1').get() as {n:number}).n;
    console.log('Backup:',filename);
    console.log('Obsolete catalogue products permanently removed:',result.deleted);
    console.log('Old inventory batches removed:',result.batches);
    console.log('Active products before/after:',activeBefore,'/',activeAfter);
    console.log('Existing invoice and purchase document snapshots retained. Current stock untouched.');
  }
} catch(error) {
  console.error('Old stock cleanup failed:',error);
  process.exitCode=1;
} finally { db.close(); }
