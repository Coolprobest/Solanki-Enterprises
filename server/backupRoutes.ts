import { Router, raw } from 'express';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { db, dbPath } from './db.ts';
import { requireAdmin, requireAuth } from './auth.ts';

export const backupRouter = Router();
const backupDir = path.join(path.dirname(dbPath), 'backups');
const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function createBackup(prefix = 'solanki-backup'): Promise<string> {
  fs.mkdirSync(backupDir, { recursive: true });
  const destination = path.join(backupDir, `${prefix}-${timestamp()}.db`);
  await db.backup(destination);
  return destination;
}

const BACKUP_RETENTION_COUNT = 10;

function pruneBackups(prefix: string): void {
  try {
    if (!fs.existsSync(backupDir)) return;
    const backups = fs.readdirSync(backupDir)
      .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.db'))
      .map((name) => {
        const filePath = path.join(backupDir, name);
        return { filePath, modifiedAt: fs.statSync(filePath).mtimeMs, name };
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt || b.name.localeCompare(a.name));

    for (const backup of backups.slice(BACKUP_RETENTION_COUNT)) {
      fs.rmSync(backup.filePath, { force: true });
    }
  } catch (err) {
    // Retention cleanup must never turn a successful backup or restore into a failure.
    console.error(`[Backup] Could not prune ${prefix} backups:`, err);
  }
}

backupRouter.get('/backup/download', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const filePath = await createBackup();
    pruneBackups('solanki-backup');
    res.download(filePath, path.basename(filePath), (err) => {
      if (err && !res.headersSent) res.status(500).json({ error: 'Could not download the database backup.' });
    });
  } catch (err) {
    console.error('[Backup] Create failed:', err);
    res.status(500).json({ error: 'Could not create a database backup.' });
  }
});

backupRouter.post(
  '/backup/restore',
  requireAuth,
  requireAdmin,
  raw({ type: 'application/octet-stream', limit: MAX_BACKUP_BYTES }),
  (req, res, next) => {
    if (!req.is('application/octet-stream')) {
      res.status(415).json({ error: 'Upload a .db backup file.' });
      return;
    }
    next();
  },
  // The route receives the SQLite file bytes directly; no multipart dependency is needed.
  async (req, res) => {
    const stagedPath = path.join(path.dirname(dbPath), `restore-staged-${timestamp()}.db`);
    let validationDb: Database.Database | null = null;
    try {
      const bytes = req.body as Buffer;
      if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.length > MAX_BACKUP_BYTES) {
        res.status(400).json({ error: 'Backup file is empty, invalid, or larger than 100 MB.' });
        return;
      }
      fs.writeFileSync(stagedPath, bytes, { flag: 'wx' });
      validationDb = new Database(stagedPath, { readonly: true, fileMustExist: true });
      const integrity = validationDb.pragma('integrity_check', { simple: true });
      const requiredTables = [
        'users', 'business_settings', 'customers', 'products', 'purchases',
        'purchase_items', 'inventory_batches', 'stock_movements', 'invoices',
        'invoice_items', 'invoice_number_registry', 'invoice_batch_allocations',
        'invoice_documents', 'audit_logs',
      ];
      const tableRows = validationDb.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      ).all() as Array<{ name: string }>;
      const available = new Set(tableRows.map((row) => row.name));
      if (integrity !== 'ok' || requiredTables.some((name) => !available.has(name))) {
        res.status(400).json({ error: 'This is not a valid Solanki Enterprises database backup, or its integrity check failed.' });
        return;
      }
      const adminCount = validationDb.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN'").get() as { count: number };
      if (adminCount.count < 1) {
        res.status(400).json({ error: 'The backup does not contain an administrator account and cannot be restored.' });
        return;
      }
      validationDb.close();
      validationDb = null;

      // Create a verified safety copy before touching the live database.
      db.pragma('wal_checkpoint(TRUNCATE)');
      const safetyBackup = await createBackup('before-restore');
      const replacementPath = `${dbPath}.restore-tmp`;
      fs.copyFileSync(stagedPath, replacementPath);
      db.close();
      try {
        fs.copyFileSync(replacementPath, dbPath);
      } catch (replaceError) {
        // Best-effort rollback from the verified pre-restore backup if replacement fails.
        fs.copyFileSync(safetyBackup, dbPath);
        throw replaceError;
      } finally {
        if (fs.existsSync(replacementPath)) fs.rmSync(replacementPath, { force: true });
      }
      fs.rmSync(stagedPath, { force: true });
      // Only prune safety backups after the replacement database has been installed.
      pruneBackups('before-restore');
      res.json({
        success: true,
        message: 'Backup validated and restored. Restart the billing application to reopen the restored database.',
        safetyBackup: path.basename(safetyBackup),
        restartRequired: true,
      });
      // better-sqlite3 connections cannot be reopened after close; restart the local server.
      setTimeout(() => process.exit(0), 500);
    } catch (err) {
      console.error('[Backup] Restore failed:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Restore failed. The current database has not been intentionally replaced.' });
    } finally {
      if (validationDb?.open) validationDb.close();
      if (fs.existsSync(stagedPath)) fs.rmSync(stagedPath, { force: true });
    }
  }
);

