import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { db, initializeDatabase } from './server/db.ts';
import { ensureEnvAdminIfConfigured } from './server/auth.ts';
import { apiRouter } from './server/routes.ts';
import { backupRouter } from './server/backupRoutes.ts';

async function startServer() {
  initializeDatabase();
  console.log('[Database] SQLite settings:', {
    journalMode: db.pragma('journal_mode', { simple: true }),
    synchronous: db.pragma('synchronous', { simple: true }),
    foreignKeys: db.pragma('foreign_keys', { simple: true }),
    busyTimeout: db.pragma('busy_timeout', { simple: true }),
  });
  ensureEnvAdminIfConfigured();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timezone: 'Asia/Kolkata' });
  });

  // Main REST API
  app.use('/api', apiRouter);
  app.use('/api', backupRouter);

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '127.0.0.1', () => {
    console.log(`Solanki Enterprises Billing Server running on http://127.0.0.1:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
