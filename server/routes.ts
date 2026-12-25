import { importStockRegister, previewStockRegister } from './stockRegisterImport.ts';
import { clearTestStock, countTestStockData, testStockResetEnabled } from './testStockReset.ts';
import { parseReferencePrice, parseRackPositions } from '../src/shared/stockRegister.ts';
import crypto from 'crypto';
import { Router, type Response } from 'express';
import { db, writeAuditLog } from './db.ts';
import {
  type AuthRequest,
  createSession,
  DEFAULT_ADMIN_PERMISSIONS,
  ensureEnvAdminIfConfigured,
  hasAnyAdmin,
  hashPassword,
  hashToken,
  mapUserRow,
  requireAdmin,
  requireAuth,
  requirePermission,
  verifyPassword,
} from './auth.ts';
import {
  adjustProductStock,
  moveNumberedRackStock,
  createBatchFromPurchase,
  createNumberedStock,
  getRackPositions,
  getPickableRackPositions,
  getProductBatches,
  getProductStockSummary,
} from './inventory.ts';
import {
  cancelInvoice,
  deleteUnissuedInvoice,
  editFinalizedInvoice,
  finalizeInvoice,
  getBusinessSettings,
  getNextAutomaticInvoiceNumber,
  hydrateInvoice,
  saveDraftInvoice,
  updateInvoicePayment,
} from './invoiceService.ts';
import { generateInvoicePdfBuffer } from './pdfGenerator.ts';
import { getFinancialYearRange, getTodayIST, round2, roundQuantity } from '../src/shared/gst.ts';

export const apiRouter = Router();

function handleError(res: Response, err: any, fallback = 'An unexpected error occurred.') {
  const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
  if (status >= 500) {
    console.error('[API Error]', err);
  }
  const message = status < 500 ? err.message : fallback;
  res.status(status).json({ error: message, code: err?.code });
}

// ============================================================================
// AUTHENTICATION & PASSWORD RECOVERY
// ============================================================================

apiRouter.get('/auth/status', (_req, res) => {
  try {
    ensureEnvAdminIfConfigured();
    const needsSetup = !hasAnyAdmin();
    const settings = getBusinessSettings();
    res.json({
      needsSetup,
      businessName: settings.business_name,
    });
  } catch (err) {
    handleError(res, err, 'Failed to check authentication status.');
  }
});

apiRouter.post('/auth/setup-admin', (req, res) => {
  try {
    ensureEnvAdminIfConfigured();
    if (hasAnyAdmin()) {
      res.status(409).json({ error: 'An administrator account is already configured. Please sign in.' });
      return;
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Administrator name must be at least 2 characters.' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const tx = db.transaction(() => {
      if (hasAnyAdmin()) {
        const e: any = new Error('Administrator account already exists.');
        e.statusCode = 409;
        throw e;
      }
      const insert = db.prepare(`
        INSERT INTO users (name, email, password_hash, role, permissions_json, is_active)
        VALUES (?, ?, ?, 'ADMIN', ?, 1)
      `).run(name, email, hashPassword(password), JSON.stringify(DEFAULT_ADMIN_PERMISSIONS));

      const userId = Number(insert.lastInsertRowid);
      writeAuditLog(userId, name, 'ADMIN_SETUP', 'user', userId, { email });
      return userId;
    });

    const userId = tx();
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const session = createSession(userId);

    res.status(201).json({
      token: session.token,
      user: mapUserRow(userRow),
    });
  } catch (err) {
    handleError(res, err, 'Failed to set up administrator account.');
  }
});

apiRouter.post('/auth/login', (req, res) => {
  try {
    ensureEnvAdminIfConfigured();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const ipAddress = String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const windowMs = 15 * 60 * 1000;
    const lockoutMs = 15 * 60 * 1000;
    const maxAttempts = 5;
    const attempt = db.prepare(
      'SELECT failure_count, window_started_at, locked_until FROM login_attempts WHERE email = ? AND ip_address = ?'
    ).get(email, ipAddress) as { failure_count: number; window_started_at: string; locked_until: string | null } | undefined;

    if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > now) {
      res.status(429).json({ error: 'Too many failed login attempts. Please try again in 15 minutes.' });
      return;
    }

    const windowExpired = !attempt || now - new Date(attempt.window_started_at).getTime() >= windowMs;
    const failureCount = windowExpired ? 0 : attempt.failure_count;

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (!userRow || userRow.role !== 'ADMIN' || !verifyPassword(password, userRow.password_hash)) {
      const nextCount = failureCount + 1;
      const lockedUntil = nextCount >= maxAttempts ? new Date(now + lockoutMs).toISOString() : null;
      db.prepare(`
        INSERT INTO login_attempts (email, ip_address, failure_count, window_started_at, locked_until)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(email, ip_address) DO UPDATE SET
          failure_count = excluded.failure_count,
          window_started_at = excluded.window_started_at,
          locked_until = excluded.locked_until
      `).run(email, ipAddress, nextCount, windowExpired ? nowIso : attempt!.window_started_at, lockedUntil);
      if (lockedUntil) {
        res.status(429).json({ error: 'Too many failed login attempts. Please try again in 15 minutes.' });
        return;
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (!userRow.is_active) {
      res.status(403).json({ error: 'Account is deactivated. Contact your administrator.' });
      return;
    }

    db.prepare('DELETE FROM login_attempts WHERE email = ? AND ip_address = ?').run(email, ipAddress);
    const session = createSession(userRow.id);
    writeAuditLog(userRow.id, userRow.name, 'LOGIN', 'user', userRow.id);

    res.json({
      token: session.token,
      user: mapUserRow(userRow),
    });
  } catch (err) {
    handleError(res, err, 'Login failed.');
  }
});

apiRouter.post('/auth/logout', requireAuth, (req: AuthRequest, res) => {
  try {
    if (req.tokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.tokenHash);
    }
    res.json({ success: true });
  } catch (err) {
    handleError(res, err, 'Logout failed.');
  }
});

apiRouter.get('/auth/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user, settings: getBusinessSettings() });
});

apiRouter.post('/auth/reset-password', (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const resetCode = String(req.body?.resetCode || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!email || !resetCode || newPassword.length < 6) {
      res.status(400).json({ error: 'Email, valid reset code, and a new password (min 6 chars) are required.' });
      return;
    }

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (!userRow || !userRow.reset_token_hash || !userRow.reset_token_expires) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    if (new Date(userRow.reset_token_expires).getTime() < Date.now()) {
      res.status(400).json({ error: 'Reset code has expired. Request a new code from your administrator.' });
      return;
    }

    const expectedBuf = Buffer.from(userRow.reset_token_hash, 'hex');
    const actualBuf = Buffer.from(hashToken(resetCode), 'hex');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      res.status(400).json({ error: 'Invalid reset code.' });
      return;
    }

    db.prepare(`
      UPDATE users
      SET password_hash = ?, reset_token_hash = NULL, reset_token_expires = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(hashPassword(newPassword), userRow.id);

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userRow.id);
    writeAuditLog(userRow.id, userRow.name, 'PASSWORD_RESET', 'user', userRow.id);

    res.json({ success: true, message: 'Password updated successfully. You may now sign in.' });
  } catch (err) {
    handleError(res, err, 'Failed to reset password.');
  }
});

// ============================================================================
// DASHBOARD
// ============================================================================

apiRouter.get('/dashboard', requireAuth, (req: AuthRequest, res) => {
  try {
    const todayIST = getTodayIST();
    const fy = getFinancialYearRange(todayIST);
    const period = String(req.query.period || 'month');
    const customStart = String(req.query.startDate || '');
    const customEnd = String(req.query.endDate || '');

    let startDate = todayIST;
    let endDate = todayIST;

    if (period === 'today') {
      startDate = todayIST;
      endDate = todayIST;
    } else if (period === 'week') {
      const d = new Date(`${todayIST}T00:00:00Z`);
      const day = d.getUTCDay();
      const diff = day === 0 ? 6 : day - 1; // Monday start
      d.setUTCDate(d.getUTCDate() - diff);
      startDate = d.toISOString().slice(0, 10);
      endDate = todayIST;
    } else if (period === 'month') {
      startDate = `${todayIST.slice(0, 7)}-01`;
      endDate = todayIST;
    } else if (period === 'fy') {
      startDate = fy.start;
      endDate = fy.end;
    } else if (period === 'custom' && customStart && customEnd) {
      startDate = customStart;
      endDate = customEnd;
    } else {
      startDate = `${todayIST.slice(0, 7)}-01`;
      endDate = todayIST;
    }

    const monthStart = `${todayIST.slice(0, 7)}-01`;

    const periodStats = db.prepare(`
      SELECT
        COUNT(*) as invoice_count,
        COALESCE(SUM(grand_total), 0) as total_sales,
        COALESCE(SUM(total_taxable), 0) as total_taxable,
        COALESCE(SUM(total_gst), 0) as total_gst
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
    `).get(startDate, endDate) as any;

    const totalInvoicesAll = db.prepare(`
      SELECT COUNT(*) as cnt FROM invoices WHERE status = 'FINALIZED'
    `).get() as { cnt: number };

    const monthSales = db.prepare(`
      SELECT COALESCE(SUM(grand_total), 0) as total
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date >= ?
    `).get(monthStart) as { total: number };

    const fySales = db.prepare(`
      SELECT COALESCE(SUM(grand_total), 0) as total
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
    `).get(fy.start, fy.end) as { total: number };

    const outstanding = db.prepare(`
      SELECT COALESCE(SUM(grand_total - amount_paid), 0) as total
      FROM invoices
      WHERE status = 'FINALIZED' AND payment_status != 'PAID'
    `).get() as { total: number };

    const activeCustomers = db.prepare('SELECT COUNT(*) as cnt FROM customers WHERE is_active = 1').get() as { cnt: number };
    const activeProducts = db.prepare('SELECT COUNT(*) as cnt FROM products WHERE is_active = 1').get() as { cnt: number };

    // Sales trend chart (group by date within selected range, or by month for FY)
    const groupByMonth = period === 'fy' || (startDate && endDate && (new Date(endDate).getTime() - new Date(startDate).getTime()) > 65 * 86400000);
    const trendRows = groupByMonth
      ? (db.prepare(`
          SELECT substr(invoice_date, 1, 7) as label,
                 COUNT(*) as invoices,
                 ROUND(COALESCE(SUM(grand_total), 0), 2) as sales,
                 ROUND(COALESCE(SUM(total_gst), 0), 2) as gst
          FROM invoices
          WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
          GROUP BY substr(invoice_date, 1, 7)
          ORDER BY label ASC
        `).all(startDate, endDate) as any[])
      : (db.prepare(`
          SELECT invoice_date as label,
                 COUNT(*) as invoices,
                 ROUND(COALESCE(SUM(grand_total), 0), 2) as sales,
                 ROUND(COALESCE(SUM(total_gst), 0), 2) as gst
          FROM invoices
          WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
          GROUP BY invoice_date
          ORDER BY label ASC
        `).all(startDate, endDate) as any[]);

    // Low-stock products & approaching expiry alerts (within 60 days or expired with stock remaining)
    const allProducts = db.prepare('SELECT id, name, category, unit, min_stock_threshold FROM products WHERE is_active = 1').all() as any[];
    const lowStockAlerts: any[] = [];
    for (const p of allProducts) {
      const stock = getProductStockSummary(p.id, todayIST);
      if (stock.available_stock <= p.min_stock_threshold) {
        lowStockAlerts.push({
          id: p.id,
          name: p.name,
          category: p.category,
          unit: p.unit,
          available_stock: stock.available_stock,
          min_stock_threshold: p.min_stock_threshold,
        });
      }
    }

    const expiryLimitDate = new Date(`${todayIST}T00:00:00Z`);
    expiryLimitDate.setUTCDate(expiryLimitDate.getUTCDate() + 60);
    const expiryCutoffStr = expiryLimitDate.toISOString().slice(0, 10);

    const expiringBatches = db.prepare(`
      SELECT b.id, b.product_id, p.name as product_name, p.unit,
             b.batch_number, b.expiry_date, b.qty_remaining
      FROM inventory_batches b
      JOIN products p ON p.id = b.product_id
      WHERE p.is_active = 1 AND b.qty_remaining > 0
        AND b.expiry_date IS NOT NULL
        AND b.expiry_date != ''
        AND b.expiry_date <= ?
      ORDER BY b.expiry_date ASC
      LIMIT 15
    `).all(expiryCutoffStr) as any[];

    const todayMs = new Date(`${todayIST}T00:00:00Z`).getTime();
    const expiryAlerts = expiringBatches.map((b) => {
      const expMs = new Date(`${b.expiry_date}T00:00:00Z`).getTime();
      const daysLeft = Math.ceil((expMs - todayMs) / 86400000);
      return {
        ...b,
        days_left: daysLeft,
        is_expired: daysLeft < 0,
      };
    });

    const recentInvoices = db.prepare(`
      SELECT id, invoice_number, invoice_date, buyer_name, grand_total, status, payment_status, created_by_name
      FROM invoices
      ORDER BY id DESC
      LIMIT 8
    `).all();

    const recentTransactions = db.prepare(`
      SELECT m.id, m.movement_type, m.quantity_change, m.reason, m.created_by_name, m.created_at,
             p.name as product_name, p.unit
      FROM stock_movements m
      JOIN products p ON p.id = m.product_id
      ORDER BY m.id DESC
      LIMIT 10
    `).all();

    res.json({
      range: { period, startDate, endDate, fyLabel: fy.label },
      kpis: {
        totalInvoices: totalInvoicesAll.cnt,
        periodInvoices: periodStats.invoice_count,
        periodSales: round2(periodStats.total_sales),
        periodGst: round2(periodStats.total_gst),
        currentMonthSales: round2(monthSales.total),
        financialYearSales: round2(fySales.total),
        outstandingPayments: round2(outstanding.total),
        activeCustomers: activeCustomers.cnt,
        activeProducts: activeProducts.cnt,
      },
      salesTrend: trendRows,
      lowStockAlerts: lowStockAlerts.slice(0, 12),
      expiryAlerts,
      recentInvoices,
      recentTransactions,
    });
  } catch (err) {
    handleError(res, err, 'Failed to load dashboard data.');
  }
});

// ============================================================================
// CUSTOMERS
// ============================================================================

apiRouter.get('/customers', requireAuth, (req, res) => {  try {
    const search = String(req.query.search || '').trim();
    const includeInactive = req.query.includeInactive === 'true';

    let sql = `
      SELECT c.*,
        COALESCE(s.inv_count, 0) as invoice_count,
        COALESCE(s.total_purchases, 0) as total_purchases,
        s.last_purchase_date
      FROM customers c
      LEFT JOIN (
        SELECT customer_id,
               COUNT(*) as inv_count,
               ROUND(SUM(grand_total), 2) as total_purchases,
               MAX(invoice_date) as last_purchase_date
        FROM invoices
        WHERE status = 'FINALIZED' AND customer_id IS NOT NULL
        GROUP BY customer_id
      ) s ON s.customer_id = c.id
      WHERE 1=1
    `;
    const params: any[] = [];

    if (!includeInactive) {
      sql += ' AND c.is_active = 1';
    }
    if (search) {
      const like = `%${search}%`;
      sql += ' AND (c.name LIKE ? OR c.gstin LIKE ? OR c.mobile LIKE ? OR c.city LIKE ? OR c.contact_person LIKE ?)';
      params.push(like, like, like, like, like);
    }

    sql += ' ORDER BY c.name COLLATE NOCASE ASC';
    const rows = db.prepare(sql).all(...params);
    res.json({ customers: rows });
  } catch (err) {
    handleError(res, err, 'Failed to fetch customers.');
  }
});

apiRouter.get('/customers/:id', requireAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const invoices = db.prepare(`
      SELECT id, invoice_number, invoice_date, total_taxable, total_gst, grand_total,
             status, payment_status, amount_paid, created_by_name
      FROM invoices
      WHERE customer_id = ?
      ORDER BY invoice_date DESC, id DESC
    `).all(id);

    const summary = db.prepare(`
      SELECT COUNT(*) as total_invoices,
             COALESCE(SUM(grand_total), 0) as total_purchases,
             COALESCE(SUM(grand_total - amount_paid), 0) as outstanding,
             MAX(invoice_date) as last_purchase_date
      FROM invoices
      WHERE customer_id = ? AND status = 'FINALIZED'
    `).get(id) as any;

    const purchasedProducts = db.prepare(`
      SELECT ii.product_name, ii.hsn_code, ii.unit,
             ROUND(SUM(ii.quantity), 6) as total_qty,
             ROUND(SUM(ii.final_amount), 2) as total_value,
             MAX(i.invoice_date) as last_bought_date,
             COUNT(DISTINCT i.id) as order_count
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      WHERE i.customer_id = ? AND i.status = 'FINALIZED'
      GROUP BY ii.product_name, ii.hsn_code, ii.unit
      ORDER BY total_value DESC
    `).all(id);

    res.json({
      customer,
      summary: {
        total_invoices: summary.total_invoices || 0,
        total_purchases: round2(summary.total_purchases || 0),
        outstanding: round2(summary.outstanding || 0),
        last_purchase_date: summary.last_purchase_date || null,
      },
      invoices,
      purchasedProducts,
    });
  } catch (err) {
    handleError(res, err, 'Failed to load customer details.');
  }
});

apiRouter.post('/customers', requireAuth, requirePermission('canManageCustomers'), (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Customer / business name is required.' });
      return;
    }

    const info = db.prepare(`
      INSERT INTO customers (
        name, contact_person, billing_address, delivery_address,
        city, state, pin_code, gstin, pan, mobile, email,
        customer_type, notes, payment_terms, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      name,
      String(b.contact_person || '').trim(),
      String(b.billing_address || '').trim(),
      String(b.delivery_address || b.billing_address || '').trim(),
      String(b.city || '').trim(),
      String(b.state || 'Maharashtra').trim() || 'Maharashtra',
      String(b.pin_code || '').trim(),
      String(b.gstin || '').trim().toUpperCase(),
      String(b.pan || '').trim().toUpperCase(),
      String(b.mobile || '').trim(),
      String(b.email || '').trim(),
      String(b.customer_type || 'Regular').trim(),
      String(b.notes || '').trim(),
      String(b.payment_terms || 'Immediate').trim()
    );

    const id = Number(info.lastInsertRowid);
    writeAuditLog(req.user!.id, req.user!.name, 'CUSTOMER_CREATED', 'customer', id, { name });
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    res.status(201).json({ customer });
  } catch (err) {
    handleError(res, err, 'Failed to create customer.');
  }
});

apiRouter.put('/customers/:id', requireAuth, requirePermission('canManageCustomers'), (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Customer / business name is required.' });
      return;
    }

    db.prepare(`
      UPDATE customers SET
        name = ?, contact_person = ?, billing_address = ?, delivery_address = ?,
        city = ?, state = ?, pin_code = ?, gstin = ?, pan = ?,
        mobile = ?, email = ?, customer_type = ?, notes = ?,
        payment_terms = ?, is_active = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      name,
      String(b.contact_person || '').trim(),
      String(b.billing_address || '').trim(),
      String(b.delivery_address || '').trim(),
      String(b.city || '').trim(),
      String(b.state || 'Maharashtra').trim() || 'Maharashtra',
      String(b.pin_code || '').trim(),
      String(b.gstin || '').trim().toUpperCase(),
      String(b.pan || '').trim().toUpperCase(),
      String(b.mobile || '').trim(),
      String(b.email || '').trim(),
      String(b.customer_type || 'Regular').trim(),
      String(b.notes || '').trim(),
      String(b.payment_terms || 'Immediate').trim(),
      b.is_active === false || b.is_active === 0 ? 0 : 1,
      id
    );

    writeAuditLog(req.user!.id, req.user!.name, 'CUSTOMER_UPDATED', 'customer', id, { name });
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    res.json({ customer });
  } catch (err) {
    handleError(res, err, 'Failed to update customer.');
  }
});

apiRouter.post('/customers/import', requireAuth, requirePermission('canManageCustomers'), (req: AuthRequest, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'No customer rows provided for import.' });
      return;
    }

    const errors: Array<{ row: number; message: string }> = [];
    const existingNames = new Set(
      (db.prepare('SELECT LOWER(name) as n FROM customers').all() as Array<{ n: string }>).map((r) => r.n)
    );
    const existingGstins = new Set(
      (db.prepare("SELECT UPPER(gstin) as g FROM customers WHERE gstin != ''").all() as Array<{ g: string }>).map(
        (r) => r.g
      )
    );

    const seenInBatch = new Set<string>();
    const validRows: any[] = [];

    rows.forEach((r: any, idx: number) => {
      const rowNum = idx + 1;
      const name = String(r.name || r['Customer Name'] || '').trim();
      const gstin = String(r.gstin || r.GSTIN || '').trim().toUpperCase();
      if (!name) {
        errors.push({ row: rowNum, message: 'Customer name is mandatory.' });
        return;
      }
      if (existingNames.has(name.toLowerCase()) || seenInBatch.has(name.toLowerCase())) {
        errors.push({ row: rowNum, message: `Duplicate customer name: "${name}".` });
        return;
      }
      if (gstin && existingGstins.has(gstin)) {
        errors.push({ row: rowNum, message: `Duplicate GSTIN already exists: "${gstin}".` });
        return;
      }
      seenInBatch.add(name.toLowerCase());
      validRows.push({
        name,
        contact_person: String(r.contact_person || r['Contact Person'] || '').trim(),
        billing_address: String(r.billing_address || r['Billing Address'] || r.address || '').trim(),
        delivery_address: String(r.delivery_address || r['Delivery Address'] || r.billing_address || '').trim(),
        city: String(r.city || r.City || '').trim(),
        state: String(r.state || r.State || 'Maharashtra').trim() || 'Maharashtra',
        pin_code: String(r.pin_code || r['PIN Code'] || '').trim(),
        gstin,
        pan: String(r.pan || r.PAN || '').trim().toUpperCase(),
        mobile: String(r.mobile || r.Mobile || r.Phone || '').trim(),
        email: String(r.email || r.Email || '').trim(),
        customer_type: String(r.customer_type || r.Type || 'Regular').trim(),
        payment_terms: String(r.payment_terms || r['Payment Terms'] || 'Immediate').trim(),
        notes: String(r.notes || r.Notes || '').trim(),
      });
    });

    if (errors.length > 0) {
      res.status(400).json({
        error: `Import aborted: ${errors.length} row(s) have validation or duplicate errors. Fix them before committing.`,
        errors,
      });
      return;
    }

    const insert = db.prepare(`
      INSERT INTO customers (
        name, contact_person, billing_address, delivery_address,
        city, state, pin_code, gstin, pan, mobile, email,
        customer_type, payment_terms, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tx = db.transaction(() => {
      for (const r of validRows) {
        insert.run(
          r.name,
          r.contact_person,
          r.billing_address,
          r.delivery_address,
          r.city,
          r.state,
          r.pin_code,
          r.gstin,
          r.pan,
          r.mobile,
          r.email,
          r.customer_type,
          r.payment_terms,
          r.notes
        );
      }
      writeAuditLog(req.user!.id, req.user!.name, 'CUSTOMERS_IMPORTED', 'customer', 'bulk', {
        count: validRows.length,
      });
    });

    tx();
    res.status(201).json({ imported: validRows.length });
  } catch (err) {
    handleError(res, err, 'Failed to import customers.');
  }
});

// ============================================================================
// PRODUCTS (WITH INTERNAL BATCH & EXPIRY VISIBILITY + STOCK ADJUSTMENT)
// ============================================================================

apiRouter.get('/stock/racks', requireAuth, (_req, res) => {
  try {
    const rows = db.prepare(`SELECT b.id AS batch_id, b.rack_name AS rack, b.pack_number AS number, b.product_id, b.qty_remaining,
      p.name, p.packing, p.grade, p.manufacturer, p.purity,
      CASE WHEN b.status='ACTIVE' AND (b.expiry_date IS NULL OR b.expiry_date='' OR b.expiry_date>=?) THEN 1 ELSE 0 END AS available
      FROM inventory_batches b JOIN products p ON p.id=b.product_id
      WHERE p.is_active=1 AND b.qty_remaining>0 AND b.rack_name IS NOT NULL
      ORDER BY b.rack_name COLLATE NOCASE,b.pack_number`).all(getTodayIST());
    const racks = db.prepare(`SELECT DISTINCT b.rack_name AS rack FROM inventory_batches b JOIN products p ON p.id=b.product_id
      WHERE p.is_active=1 AND b.rack_name IS NOT NULL`).all().map((r:any)=>r.rack);
    res.json({ packs: rows, racks });
  } catch(err) { handleError(res,err,'Failed to load rack inventory.'); }
});

apiRouter.get('/stock/racks/history', requireAuth, (req, res) => {
  try {
    const rack = String(req.query.rack || '').trim();
    if (!rack) { res.status(400).json({error:'Select a rack.'}); return; }
    const movements = db.prepare(`
      SELECT m.id,m.movement_type,m.reference_type,m.quantity_change,m.reason,m.created_by_name,m.created_at,
        p.name,p.packing,p.manufacturer,p.grade,b.rack_name,b.pack_number
      FROM stock_movements m JOIN inventory_batches b ON b.id=m.batch_id JOIN products p ON p.id=m.product_id
      WHERE b.rack_name=? COLLATE NOCASE
      ORDER BY m.id DESC LIMIT 100
    `).all(rack);
    res.json({movements});
  } catch(err) {handleError(res,err,'Failed to load rack history.');}
});

apiRouter.post('/stock/racks/move', requireAuth, requirePermission('canAdjustStock'), (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const result = moveNumberedRackStock({
      mode: b.mode,
      productId: Number(b.product_id),
      rack: String(b.rack || ''),
      batchIds: b.batch_ids,
      destinationRack: b.destination_rack,
      startingNumber: b.starting_number,
      reason: String(b.reason || ''),
      userId: req.user!.id,
      userName: req.user!.name,
    });
    res.json(result);
  } catch (err) { handleError(res,err,'Failed to update rack stock.'); }
});

apiRouter.get('/products/meta', requireAuth, (req: AuthRequest, res) => {
  try {
    const categories = db.prepare('SELECT id, name FROM product_categories ORDER BY name COLLATE NOCASE ASC').all();
    const units = db.prepare('SELECT id, name FROM product_units ORDER BY name COLLATE NOCASE ASC').all();
    res.json({ categories, units, testStockResetEnabled: req.user?.role==='ADMIN' && testStockResetEnabled() });
  } catch (err) {
    handleError(res, err, 'Failed to load product metadata.');
  }
});

// This temporary test-data action is disabled by the server in production.
apiRouter.get('/products/test-stock-reset', requireAuth, requireAdmin, (_req,res) => {
  if(!testStockResetEnabled()){
    res.status(403).json({error:'Test stock reset is disabled in production.'});return;
  }
  try { res.json({counts:countTestStockData()}); }
  catch(err){handleError(res,err,'Failed to load stock reset counts.');}
});

apiRouter.post('/products/test-stock-reset', requireAuth, requireAdmin, (req:AuthRequest,res) => {
  try {
    const result=clearTestStock({
      user:req.user!,adminPassword:req.body?.adminPassword,confirmation:req.body?.confirmation,
      confirmTestData:req.body?.confirmTestData,
    });
    res.json({success:true,...result});
  } catch(err){handleError(res,err,'Failed to clear test stock. No changes were committed.');}
});

apiRouter.post('/products/units', requireAuth, requirePermission('canManageProducts'), (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Unit name is required.' });
      return;
    }
    db.prepare('INSERT OR IGNORE INTO product_units (name) VALUES (?)').run(name);
    const units = db.prepare('SELECT id, name FROM product_units ORDER BY name COLLATE NOCASE ASC').all();
    res.status(201).json({ units });
  } catch (err) {
    handleError(res, err, 'Failed to add unit.');
  }
});

apiRouter.post('/products/categories', requireAuth, requirePermission('canManageProducts'), (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }
    db.prepare('INSERT OR IGNORE INTO product_categories (name) VALUES (?)').run(name);
    const categories = db.prepare('SELECT id, name FROM product_categories ORDER BY name COLLATE NOCASE ASC').all();
    res.status(201).json({ categories });
  } catch (err) {
    handleError(res, err, 'Failed to add category.');
  }
});

apiRouter.get('/products', requireAuth, (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const category = String(req.query.category || '').trim();
    const includeInactive = req.query.includeInactive === 'true';

    const todayIST = getTodayIST();
    let sql = `
      SELECT p.*,
        COALESCE(s.available_stock, 0) AS available_stock,
        COALESCE(s.expired_stock, 0) AS expired_stock,
        COALESCE(s.total_stock, 0) AS total_stock,
        s.nearest_expiry,
        COALESCE(s.active_batch_count, 0) AS active_batch_count
      FROM products p
      LEFT JOIN (
        SELECT product_id,
          SUM(CASE WHEN qty_remaining > 0 AND status = 'ACTIVE'
            AND (expiry_date IS NULL OR expiry_date = '' OR expiry_date >= ?) THEN qty_remaining ELSE 0 END) AS available_stock,
          SUM(CASE WHEN qty_remaining > 0 AND (status = 'EXPIRED' OR (expiry_date IS NOT NULL AND expiry_date != '' AND expiry_date < ?))
            THEN qty_remaining ELSE 0 END) AS expired_stock,
          SUM(CASE WHEN qty_remaining > 0 THEN qty_remaining ELSE 0 END) AS total_stock,
          MIN(CASE WHEN qty_remaining > 0 AND status = 'ACTIVE'
            AND expiry_date IS NOT NULL AND expiry_date != '' AND expiry_date >= ? THEN expiry_date END) AS nearest_expiry,
          SUM(CASE WHEN qty_remaining > 0 AND status = 'ACTIVE'
            AND (expiry_date IS NULL OR expiry_date = '' OR expiry_date >= ?) THEN 1 ELSE 0 END) AS active_batch_count
        FROM inventory_batches
        GROUP BY product_id
      ) s ON s.product_id = p.id
      WHERE 1=1
    `;
    const params: any[] = [todayIST, todayIST, todayIST, todayIST];
    if (!includeInactive) sql += ' AND p.is_active = 1';
    if (search) {
      const like = `%${search}%`;
      sql += ' AND (p.name LIKE ? OR p.hsn_code LIKE ? OR p.description LIKE ? OR p.master_code LIKE ? OR p.supplier_code LIKE ? OR p.packing_code LIKE ? OR p.cas_number LIKE ? OR p.purity LIKE ? OR p.grade LIKE ? OR p.packing LIKE ? OR p.manufacturer LIKE ? OR EXISTS (SELECT 1 FROM inventory_batches rb WHERE rb.product_id = p.id AND rb.qty_remaining > 0 AND rb.rack_name LIKE ?))';
      params.push(like, like, like, like, like, like, like, like, like, like, like, like);
    }
    if (category && category !== 'ALL') {
      sql += ' AND p.category = ?';
      params.push(category);
    }
    sql += ' ORDER BY p.name COLLATE NOCASE ASC, p.packing COLLATE NOCASE ASC';

    const products = db.prepare(sql).all(...params) as any[];
    res.json({ products: products.map(p => ({...p, rack_positions: getRackPositions(p.id), pickable_positions: p.rack_tracked ? getPickableRackPositions(p.id) : undefined})) });
  } catch (err) {
    handleError(res, err, 'Failed to fetch products.');
  }
});

apiRouter.get('/products/:id', requireAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as any;
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const todayIST = getTodayIST();
    const stockSummary = getProductStockSummary(id, todayIST);
    const batches = getProductBatches(id, todayIST);

    const purchaseHistory = db.prepare(`
      SELECT pi.*, pu.supplier_name, pu.supplier_invoice_number, pu.purchase_date
      FROM purchase_items pi
      JOIN purchases pu ON pu.id = pi.purchase_id
      WHERE pi.product_id = ?
      ORDER BY pu.purchase_date DESC, pi.id DESC
      LIMIT 30
    `).all(id);

    const salesHistory = db.prepare(`
      SELECT ii.*, i.invoice_number, i.invoice_date, i.buyer_name, i.status
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      WHERE ii.product_id = ? AND i.status = 'FINALIZED'
      ORDER BY i.invoice_date DESC, ii.id DESC
      LIMIT 30
    `).all(id);

    const movements = db.prepare(`
      SELECT m.*, b.batch_number, b.rack_name, b.pack_number
      FROM stock_movements m      LEFT JOIN inventory_batches b ON b.id = m.batch_id
      WHERE m.product_id = ?
      ORDER BY m.id DESC
      LIMIT 40
    `).all(id);

    res.json({
      product: { ...product, ...stockSummary, rack_positions: getRackPositions(id) },
      batches,
      purchaseHistory,
      salesHistory,
      movements,
    });
  } catch (err) {
    handleError(res, err, 'Failed to fetch product details.');
  }
});

apiRouter.post('/products', requireAuth, requirePermission('canManageProducts'), (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Product name is required.' });
      return;
    }

    const category = String(b.category || 'Laboratory Chemicals').trim() || 'Laboratory Chemicals';
    const unit = String(b.unit || 'Lit').trim() || 'Lit';
    const gstRate = Number(b.gst_rate ?? 18);
    const rawSellingPrice = Number(b.selling_price ?? 0);
    const rawPurchasePrice = Number(b.purchase_price ?? 0);
    const rawMinThreshold = Number(b.min_stock_threshold ?? 5);
    const rawOpeningStock = Number(b.opening_stock ?? 0);

    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
      res.status(400).json({ error: 'GST percentage must be between 0 and 28.' });
      return;
    }
    if (!Number.isFinite(rawSellingPrice) || rawSellingPrice < 0) {
      res.status(400).json({ error: 'Selling price must be a valid non-negative number.' });
      return;
    }
    if (!Number.isFinite(rawPurchasePrice) || rawPurchasePrice < 0) {
      res.status(400).json({ error: 'Purchase price must be a valid non-negative number.' });
      return;
    }
    if (!Number.isFinite(rawMinThreshold) || rawMinThreshold < 0) {
      res.status(400).json({ error: 'Minimum stock threshold must be a valid non-negative number.' });
      return;
    }
    if (!Number.isFinite(rawOpeningStock) || rawOpeningStock < 0) {
      res.status(400).json({ error: 'Opening stock must be a valid non-negative number.' });
      return;
    }

    let reference;
    try { reference = parseReferencePrice(b.reference_price); } catch (e: any) { res.status(400).json({error:e.message}); return; }
    const sellingPrice = round2(rawSellingPrice);
    const purchasePrice = round2(rawPurchasePrice);
    const minThreshold = round2(rawMinThreshold);
    const openingStock = roundQuantity(rawOpeningStock);

    const tx = db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO product_categories (name) VALUES (?)').run(category);
      db.prepare('INSERT OR IGNORE INTO product_units (name) VALUES (?)').run(unit);

      const info = db.prepare(`
        INSERT INTO products (
          name, description, category, hsn_code, gst_rate, unit,
          selling_price, purchase_price, min_stock_threshold,
          batch_tracking, expiry_tracking, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        name,
        String(b.description || '').trim(),
        category,
        String(b.hsn_code || '').trim(),
        gstRate,
        unit,
        sellingPrice,
        purchasePrice,
        minThreshold,
        b.batch_tracking === false || b.batch_tracking === 0 ? 0 : 1,
        b.expiry_tracking === false || b.expiry_tracking === 0 ? 0 : 1
      );

      const productId = Number(info.lastInsertRowid);
      db.prepare('UPDATE products SET manufacturer=?, grade=?, packing=?, reference_price=?, reference_price_is_por=?, rack_tracked=1 WHERE id=?').run(
        String(b.manufacturer ?? '').trim(),String(b.grade ?? '').trim(),String(b.packing ?? '').trim(),reference.price,reference.por,productId);
      if (openingStock > 0) {
        createNumberedStock({
          productId,
          batchNumber: String(b.opening_batch_number || 'OPENING').trim(),
          expiryDate: b.opening_expiry_date || null,
          purchaseDate: getTodayIST(),
          quantity: rawOpeningStock,
          purchasePrice,
          supplierRef: 'Opening Stock',
          movementType: 'OPENING_STOCK',
          userId: req.user!.id,
          userName: req.user!.name,
          reason: 'Initial opening stock recorded on product creation',
        }, b.opening_rack_positions);
      }

      writeAuditLog(req.user!.id, req.user!.name, 'PRODUCT_CREATED', 'product', productId, { name });
      return productId;
    });

    const productId = tx();
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as any;
    res.status(201).json({ product: { ...row, ...getProductStockSummary(productId) } });
  } catch (err) {
    handleError(res, err, 'Failed to create product.');
  }
});

apiRouter.put('/products/:id', requireAuth, requirePermission('canManageProducts'), (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Product name is required.' });
      return;
    }

    const category = String(b.category || 'Laboratory Chemicals').trim() || 'Laboratory Chemicals';
    const unit = String(b.unit || 'Lit').trim() || 'Lit';
    const gstRate = Number(b.gst_rate ?? 18);
    const sellingPrice = Number(b.selling_price ?? 0);
    const purchasePrice = Number(b.purchase_price ?? 0);
    const minThreshold = Number(b.min_stock_threshold ?? 5);

    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
      res.status(400).json({ error: 'GST percentage must be between 0 and 28.' });
      return;
    }
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
      res.status(400).json({ error: 'Selling price must be a valid non-negative number.' });
      return;
    }
    if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
      res.status(400).json({ error: 'Purchase price must be a valid non-negative number.' });
      return;
    }
    if (!Number.isFinite(minThreshold) || minThreshold < 0) {
      res.status(400).json({ error: 'Minimum stock threshold must be a valid non-negative number.' });
      return;
    }

    let ref;
    try { ref = b.reference_price === undefined ? {price:existing.reference_price,por:existing.reference_price_is_por} : parseReferencePrice(b.reference_price); }
    catch (e:any) { res.status(400).json({error:e.message}); return; }
    db.prepare('INSERT OR IGNORE INTO product_categories (name) VALUES (?)').run(category);
    db.prepare('INSERT OR IGNORE INTO product_units (name) VALUES (?)').run(unit);

    db.prepare(`
      UPDATE products SET
        name = ?, description = ?, category = ?, hsn_code = ?, gst_rate = ?,
        unit = ?, selling_price = ?, purchase_price = ?, min_stock_threshold = ?,
        batch_tracking = ?, expiry_tracking = ?, is_active = ?, manufacturer=?, grade=?, packing=?, reference_price=?, reference_price_is_por=?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      name,
      String(b.description || '').trim(),
      category,
      String(b.hsn_code || '').trim(),
      Number(b.gst_rate ?? 18),
      unit,
      round2(Number(b.selling_price ?? 0)),
      round2(Number(b.purchase_price ?? 0)),
      round2(Number(b.min_stock_threshold ?? 5)),
      b.batch_tracking === false || b.batch_tracking === 0 ? 0 : 1,
      b.expiry_tracking === false || b.expiry_tracking === 0 ? 0 : 1,
      b.is_active === undefined ? existing.is_active : b.is_active === false || b.is_active === 0 ? 0 : 1,
      String(b.manufacturer ?? existing.manufacturer ?? '').trim(),String(b.grade ?? existing.grade ?? '').trim(),String(b.packing ?? existing.packing ?? '').trim(),ref.price,ref.por,
      id
    );

    writeAuditLog(req.user!.id, req.user!.name, 'PRODUCT_UPDATED', 'product', id, { name });
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as any;
    res.json({ product: { ...row, ...getProductStockSummary(id) } });
  } catch (err) {
    handleError(res, err, 'Failed to update product.');
  }
});

apiRouter.post(
  '/products/:id/adjust-stock',
  requireAuth,
  requirePermission('canAdjustStock'),
  (req: AuthRequest, res) => {
    try {
      const productId = Number(req.params.id);
      const b = req.body || {};
      adjustProductStock({
        productId,
        batchId: b.batch_id ? Number(b.batch_id) : null,
        quantityChange: Number(b.quantity_change),
        batchNumber: b.batch_number,
        rackPositions: b.rack_positions,
        expiryDate: b.expiry_date || null,
        purchasePrice: b.purchase_price !== undefined ? Number(b.purchase_price) : undefined,
        reason: String(b.reason || ''),
        userId: req.user!.id,
        userName: req.user!.name,
      });

      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as any;
      res.json({
        product: { ...product, ...getProductStockSummary(productId) },
        batches: getProductBatches(productId),
      });
    } catch (err) {
      handleError(res, err, 'Failed to adjust stock.');
    }
  }
);

apiRouter.post('/products/import-master/preview', requireAuth, requirePermission('canManageProducts'), async (req, res) => {
  try {
    res.json({rows: await previewStockRegister(req.body?.workbook)});
  } catch (err) { handleError(res, err, 'Failed to read physical stock workbook.'); }
});

apiRouter.post('/products/import-master', requireAuth, requirePermission('canManageProducts'), async (req: AuthRequest, res) => {
  try {
    const { rows, mode } = req.body ?? {};
    if(mode!==undefined&&mode!=='add') {
      res.status(400).json({error:'Only additive stock imports are supported. Refresh the software and upload the incoming stock workbook.'});
      return;
    }
    res.status(201).json(importStockRegister(rows,req.user!));
  } catch (err) { handleError(res, err, 'Failed to import physical stock register. The existing stock was not changed.'); }
});

apiRouter.post('/products/import', requireAuth, requirePermission('canManageProducts'), (req: AuthRequest, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'No product rows provided for import.' });
      return;
    }

    const errors: Array<{ row: number; message: string }> = [];
    const existingNames = new Set(
      (db.prepare('SELECT LOWER(name) as n FROM products').all() as Array<{ n: string }>).map((r) => r.n)
    );
    const seen = new Set<string>();
    const validRows: any[] = [];

    rows.forEach((r: any, idx: number) => {
      const rowNum = idx + 1;
      const name = String(r.name || r['Product Name'] || '').trim();
      const hsn = String(r.hsn_code || r['HSN Code'] || r.HSN || '').trim();
      const gst = Number(r.gst_rate ?? r['GST %'] ?? r.GST ?? 18);
      const selling = Number(r.selling_price ?? r['Selling Price'] ?? 0);
      const purchase = Number(r.purchase_price ?? r['Purchase Price'] ?? 0);
      const minStockThreshold = Number(r.min_stock_threshold ?? r['Min Stock'] ?? 5);
      const openingStock = Number(r.opening_stock ?? r['Opening Stock'] ?? 0);

      if (!name) {
        errors.push({ row: rowNum, message: 'Product name is mandatory.' });
        return;
      }
      if (existingNames.has(name.toLowerCase()) || seen.has(name.toLowerCase())) {
        errors.push({ row: rowNum, message: `Duplicate product name: "${name}".` });
        return;
      }
      if (!Number.isFinite(gst) || gst < 0 || gst > 28) {
        errors.push({ row: rowNum, message: `Invalid GST % (${gst}) for "${name}".` });
        return;
      }
      if (!Number.isFinite(selling) || selling < 0) {
        errors.push({ row: rowNum, message: `Invalid selling price for "${name}".` });
        return;
      }
      if (!Number.isFinite(purchase) || purchase < 0) {
        errors.push({ row: rowNum, message: `Invalid purchase price for "${name}".` });
        return;
      }
      if (!Number.isFinite(minStockThreshold) || minStockThreshold < 0) {
        errors.push({ row: rowNum, message: `Invalid minimum stock threshold for "${name}".` });
        return;
      }
      if (!Number.isFinite(openingStock) || openingStock < 0) {
        errors.push({ row: rowNum, message: `Opening stock cannot be negative for "${name}".` });
        return;
      }

      seen.add(name.toLowerCase());
      validRows.push({
        name,
        description: String(r.description || r.Description || '').trim(),
        category: String(r.category || r.Category || 'Laboratory Chemicals').trim() || 'Laboratory Chemicals',
        hsn_code: hsn,
        gst_rate: gst,
        unit: String(r.unit || r.Unit || 'Lit').trim() || 'Lit',
        selling_price: round2(selling),
        purchase_price: round2(purchase),
        min_stock_threshold: round2(minStockThreshold),
        opening_stock: round2(openingStock),
        batch_number: String(r.batch_number || r['Batch Number'] || 'OPENING').trim(),
        expiry_date: String(r.expiry_date || r['Expiry Date'] || '').trim() || null,
      });
    });

    if (errors.length > 0) {
      res.status(400).json({
        error: `Import aborted: ${errors.length} row(s) have validation or duplicate errors.`,
        errors,
      });
      return;
    }

    const todayIST = getTodayIST();
    const tx = db.transaction(() => {
      const insertProd = db.prepare(`
        INSERT INTO products (
          name, description, category, hsn_code, gst_rate, unit,
          selling_price, purchase_price, min_stock_threshold, batch_tracking, expiry_tracking, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1)
      `);

      for (const r of validRows) {
        db.prepare('INSERT OR IGNORE INTO product_categories (name) VALUES (?)').run(r.category);
        db.prepare('INSERT OR IGNORE INTO product_units (name) VALUES (?)').run(r.unit);

        const info = insertProd.run(
          r.name,
          r.description,
          r.category,
          r.hsn_code,
          r.gst_rate,
          r.unit,
          r.selling_price,
          r.purchase_price,
          r.min_stock_threshold
        );

        const productId = Number(info.lastInsertRowid);
        if (r.opening_stock > 0) {
          createBatchFromPurchase({
            productId,
            batchNumber: r.batch_number || 'OPENING',
            expiryDate: r.expiry_date,
            purchaseDate: todayIST,
            quantity: r.opening_stock,
            purchasePrice: r.purchase_price,
            supplierRef: 'CSV/Excel Import',
            movementType: 'OPENING_STOCK',
            userId: req.user!.id,
            userName: req.user!.name,
            reason: 'Opening stock imported via Excel/CSV',
          });
        }
      }

      writeAuditLog(req.user!.id, req.user!.name, 'PRODUCTS_IMPORTED', 'product', 'bulk', {
        count: validRows.length,
      });
    });

    tx();
    res.status(201).json({ imported: validRows.length });
  } catch (err) {
    handleError(res, err, 'Failed to import products.');
  }
});

// ============================================================================
// PURCHASES / STOCK-IN
// ============================================================================

apiRouter.get('/purchases', requireAuth, (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    let sql = 'SELECT * FROM purchases WHERE 1=1';
    const params: any[] = [];
    if (search) {
      const like = `%${search}%`;
      sql += ' AND (supplier_name LIKE ? OR supplier_invoice_number LIKE ?)';
      params.push(like, like);
    }
    sql += ' ORDER BY purchase_date DESC, id DESC LIMIT 100';

    const purchases = db.prepare(sql).all(...params) as any[];
    const getItems = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY id ASC');
    const hydrated = purchases.map((p) => ({
      ...p,
      items: getItems.all(p.id),
    }));

    const suppliers = db.prepare('SELECT id, name FROM suppliers ORDER BY name COLLATE NOCASE ASC').all();
    res.json({ purchases: hydrated, suppliers });
  } catch (err) {
    handleError(res, err, 'Failed to load purchases.');
  }
});

apiRouter.post('/purchases', requireAuth, requirePermission('canRecordPurchases'), (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const supplierName = String(b.supplier_name || '').trim();
    const supplierInvoiceNumber = String(b.supplier_invoice_number || '').trim();
    const purchaseDate = String(b.purchase_date || '').trim() || getTodayIST();
    const items = Array.isArray(b.items) ? b.items : [];

    if (!supplierName) {
      res.status(400).json({ error: 'Supplier name is required.' });
      return;
    }
    if (!supplierInvoiceNumber) {
      res.status(400).json({ error: 'Supplier invoice number is required.' });
      return;
    }
    if (items.length === 0) {
      res.status(400).json({ error: 'Add at least one product to record stock-in.' });
      return;
    }

    // Duplicate supplier + supplier invoice check
    const dup = db
      .prepare(
        'SELECT id FROM purchases WHERE LOWER(supplier_name) = LOWER(?) AND LOWER(supplier_invoice_number) = LOWER(?)'
      )      .get(supplierName, supplierInvoiceNumber);

    if (dup) {
      res.status(409).json({
        error: `Duplicate purchase entry: Supplier "${supplierName}" with invoice "${supplierInvoiceNumber}" has already been recorded.`,
      });
      return;
    }

    const tx = db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO suppliers (name) VALUES (?)').run(supplierName);
      const supplierRow = db.prepare('SELECT id FROM suppliers WHERE LOWER(name) = LOWER(?)').get(supplierName) as {
        id: number;
      };

      let totalTaxable = 0;
      let totalGst = 0;
      let totalAmount = 0;

      const preparedItems: any[] = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const productId = Number(it.product_id);
        const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as any;
        if (!prod || !prod.is_active) {
          const e: any = new Error(`Line #${i + 1}: Selected product not found.`);
          e.statusCode = 400;
          throw e;
        }
        const rawQty = Number(it.quantity);
        const rawRate = Number(it.purchase_rate);
        const gstRate = Number(it.gst_rate ?? prod.gst_rate ?? 18);
        if (!Number.isFinite(rawQty) || rawQty <= 0) {
          const e: any = new Error(`Line #${i + 1} (${prod.name}): Quantity must be a finite number greater than 0.`);
          e.statusCode = 400;
          throw e;
        }
        if (!Number.isFinite(rawRate) || rawRate < 0) {
          const e: any = new Error(`Line #${i + 1} (${prod.name}): Purchase rate must be a finite number of 0 or more.`);
          e.statusCode = 400;
          throw e;
        }
        if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
          const e: any = new Error(`Line #${i + 1} (${prod.name}): GST rate must be between 0 and 28%.`);
          e.statusCode = 400;
          throw e;
        }
        try { parseRackPositions(it.rack_positions, rawQty); } catch(e:any) { throw Object.assign(new Error(`Line #${i+1}: ${e.message}`), {statusCode:400}); }
        const qty = roundQuantity(rawQty);
        const rate = round2(rawRate);

        const lineTaxable = round2(qty * rate);
        const lineGst = round2((lineTaxable * gstRate) / 100);
        const lineTotal = round2(lineTaxable + lineGst);

        totalTaxable = round2(totalTaxable + lineTaxable);
        totalGst = round2(totalGst + lineGst);
        totalAmount = round2(totalAmount + lineTotal);

        preparedItems.push({
          product_id: productId,
          product_name: [prod.name,prod.packing,prod.grade,prod.manufacturer].filter(Boolean).join(' · '),
          rack_positions: String(it.rack_positions),
          hsn_code: String(it.hsn_code || prod.hsn_code || '').trim(),
          quantity: qty,
          purchase_rate: rate,
          gst_rate: gstRate,
          gst_amount: lineGst,
          total_amount: lineTotal,
          batch_number: String(it.batch_number || '').trim() || `B-${purchaseDate.replace(/-/g, '')}-${i + 1}`,
          mfg_date: String(it.mfg_date || '').trim() || null,
          expiry_date: String(it.expiry_date || '').trim() || null,
        });
      }

      const purInfo = db.prepare(`
        INSERT INTO purchases (
          supplier_id, supplier_name, supplier_invoice_number, purchase_date,
          total_taxable, total_gst, total_amount, notes, created_by, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        supplierRow.id,
        supplierName,
        supplierInvoiceNumber,
        purchaseDate,
        totalTaxable,
        totalGst,
        totalAmount,
        String(b.notes || '').trim(),
        req.user!.id,
        req.user!.name
      );

      const purchaseId = Number(purInfo.lastInsertRowid);
      const insertItem = db.prepare(`
        INSERT INTO purchase_items (
          purchase_id, product_id, product_name, hsn_code, quantity,
          purchase_rate, gst_rate, gst_amount, total_amount, batch_number, mfg_date, expiry_date, rack_positions
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of preparedItems) {
        insertItem.run(
          purchaseId,
          item.product_id,
          item.product_name,
          item.hsn_code,
          item.quantity,
          item.purchase_rate,
          item.gst_rate,
          item.gst_amount,
          item.total_amount,
          item.batch_number,
          item.mfg_date,
          item.expiry_date, item.rack_positions
        );

        createNumberedStock({
          productId: item.product_id,
          batchNumber: item.batch_number,
          mfgDate: item.mfg_date,
          expiryDate: item.expiry_date,
          purchaseDate,
          quantity: item.quantity,
          purchasePrice: item.purchase_rate,
          supplierRef: `${supplierName} (#${supplierInvoiceNumber})`,
          purchaseId,
          movementType: 'PURCHASE',
          userId: req.user!.id,
          userName: req.user!.name,
          reason: `Purchase stock-in from ${supplierName} Inv #${supplierInvoiceNumber}`,
        }, item.rack_positions);

        // Update product's latest purchase price
        db.prepare("UPDATE products SET purchase_price = ?, updated_at = datetime('now') WHERE id = ?").run(
          item.purchase_rate,
          item.product_id
        );
      }

      writeAuditLog(req.user!.id, req.user!.name, 'PURCHASE_RECORDED', 'purchase', purchaseId, {
        supplier_name: supplierName,
        supplier_invoice_number: supplierInvoiceNumber,
        total_amount: totalAmount,
      });

      return purchaseId;
    });

    const purchaseId = tx();
    const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(purchaseId) as any;
    const purchaseItems = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ?').all(purchaseId);
    res.status(201).json({ purchase: { ...purchase, items: purchaseItems } });
  } catch (err) {
    handleError(res, err, 'Failed to record purchase.');
  }
});

// ============================================================================
// INVOICES
// ============================================================================

apiRouter.get('/invoices/next-number', requireAuth, (_req, res) => {
  try {
    res.json({
      next_invoice_number: getNextAutomaticInvoiceNumber(),
      today_ist: getTodayIST(),
    });
  } catch (err) {
    handleError(res, err, 'Failed to determine next invoice number.');
  }
});

apiRouter.get('/invoices', requireAuth, (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || 'ALL').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const minAmount = req.query.minAmount !== undefined && req.query.minAmount !== '' ? Number(req.query.minAmount) : null;
    const maxAmount = req.query.maxAmount !== undefined && req.query.maxAmount !== '' ? Number(req.query.maxAmount) : null;

    let sql = `
      SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.payment_status, i.amount_paid,
             i.customer_id, i.buyer_name, i.buyer_gstin, i.tax_type,
             i.total_taxable, i.total_cgst, i.total_sgst, i.total_igst, i.total_gst, i.grand_total,
             i.created_by, i.created_by_name, i.created_at, i.finalized_at, i.cancelled_at, i.cancel_reason,
             CASE WHEN d.id IS NOT NULL THEN 1 ELSE 0 END as has_pdf
      FROM invoices i
      LEFT JOIN invoice_documents d ON d.invoice_id = i.id
      WHERE 1=1
    `;
    const params: any[] = [];

    if (search) {
      const like = `%${search}%`;
      sql += ' AND (CAST(i.invoice_number AS TEXT) LIKE ? OR i.buyer_name LIKE ? OR i.buyer_gstin LIKE ?)';
      params.push(like, like, like);
    }
    if (status && status !== 'ALL') {
      sql += ' AND i.status = ?';
      params.push(status);
    }
    if (startDate) {
      sql += ' AND i.invoice_date >= ?';
      params.push(startDate);
    }
    if (endDate) {
      sql += ' AND i.invoice_date <= ?';
      params.push(endDate);
    }
    if (minAmount !== null && Number.isFinite(minAmount)) {
      sql += ' AND i.grand_total >= ?';
      params.push(minAmount);
    }
    if (maxAmount !== null && Number.isFinite(maxAmount)) {
      sql += ' AND i.grand_total <= ?';
      params.push(maxAmount);
    }

    sql += ' ORDER BY COALESCE(i.invoice_number, 999999999) DESC, i.id DESC';
    const invoices = db.prepare(sql).all(...params);
    res.json({ invoices });
  } catch (err) {
    handleError(res, err, 'Failed to fetch invoice history.');
  }
});

apiRouter.get('/invoices/:id', requireAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    const invoice = hydrateInvoice(id);
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    res.json({ invoice });
  } catch (err) {
    handleError(res, err, 'Failed to load invoice.');
  }
});

apiRouter.post('/invoices/draft', requireAuth, (req: AuthRequest, res) => {
  try {
    const invoice = saveDraftInvoice(req.body, req.user!);
    res.status(201).json({ invoice });
  } catch (err) {
    handleError(res, err, 'Failed to save draft invoice.');
  }
});

apiRouter.post('/invoices/finalize', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoice = await finalizeInvoice(req.body, req.user!);
    res.status(201).json({ invoice });
  } catch (err) {
    handleError(res, err, 'Failed to finalize invoice.');
  }
});

apiRouter.put('/invoices/:id/edit', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    const invoice = await editFinalizedInvoice(id, req.body, reason, req.user!);
    res.json({ invoice });
  } catch (err) {
    handleError(res, err, 'Failed to edit finalized invoice.');
  }
});

apiRouter.get('/invoices/:id/revisions', requireAuth, requireAdmin, (req, res) => {
  try {
    const id = Number(req.params.id);
    const exists = db.prepare('SELECT id FROM invoices WHERE id = ?').get(id);
    if (!exists) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    const revisions = db.prepare(`
      SELECT id, revision_number, edit_reason, edited_by_name, created_at
      FROM invoice_revisions
      WHERE invoice_id = ?
      ORDER BY revision_number DESC
    `).all(id);
    res.json({ revisions });
  } catch (err) {
    handleError(res, err, 'Failed to load invoice revision history.');
  }
});

apiRouter.get('/invoices/:id/revisions/:revisionId', requireAuth, requireAdmin, (req, res) => {
  try {
    const invoiceId = Number(req.params.id);
    const revisionId = Number(req.params.revisionId);
    const revision = db.prepare(`
      SELECT id, invoice_id, revision_number, previous_invoice_json, edit_reason,
             edited_by_name, created_at, previous_pdf_filename
      FROM invoice_revisions
      WHERE id = ? AND invoice_id = ?
    `).get(revisionId, invoiceId) as any;
    if (!revision) {
      res.status(404).json({ error: 'Invoice revision not found.' });
      return;
    }
    let invoice;
    try {
      invoice = JSON.parse(revision.previous_invoice_json);
    } catch {
      res.status(500).json({ error: 'The saved invoice revision could not be read.' });
      return;
    }
    res.json({
      revision: {
        id: revision.id,
        revision_number: revision.revision_number,
        edit_reason: revision.edit_reason,
        edited_by_name: revision.edited_by_name,
        created_at: revision.created_at,
        has_pdf: Boolean(revision.previous_pdf_filename),
        invoice,
      },
    });
  } catch (err) {
    handleError(res, err, 'Failed to load invoice revision.');
  }
});

apiRouter.get('/invoices/:id/revisions/:revisionId/pdf', requireAuth, requireAdmin, (req, res) => {
  try {
    const invoiceId = Number(req.params.id);
    const revisionId = Number(req.params.revisionId);
    const revision = db.prepare(`
      SELECT previous_pdf_filename, previous_pdf_data
      FROM invoice_revisions
      WHERE id = ? AND invoice_id = ?
    `).get(revisionId, invoiceId) as { previous_pdf_filename: string | null; previous_pdf_data: Buffer | null } | undefined;
    if (!revision) {
      res.status(404).json({ error: 'Invoice revision not found.' });
      return;
    }
    if (!revision.previous_pdf_data) {
      res.status(404).json({ error: 'No PDF was saved for this invoice revision.' });
      return;
    }
    const filename = revision.previous_pdf_filename || `Solanki_Tax_Invoice_${invoiceId}_previous.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
    res.send(revision.previous_pdf_data);
  } catch (err) {
    handleError(res, err, 'Failed to download previous invoice PDF.');
  }
});

apiRouter.post(
  '/invoices/:id/cancel',
  requireAuth,
  requirePermission('canCancelInvoices'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const reason = String(req.body?.reason || '').trim();
      const invoice = await cancelInvoice(id, reason, req.user!);
      res.json({ invoice });
    } catch (err) {
      handleError(res, err, 'Failed to cancel invoice.');
    }
  }
);

apiRouter.post('/invoices/:id/delete-unissued', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  try {
    const result = deleteUnissuedInvoice(
      Number(req.params.id), req.body?.reason, req.body?.confirmUnissued,
      req.body?.adminPassword, req.user!
    );
    res.json({ success: true, ...result });
  } catch (err) {
    handleError(res, err, 'Failed to delete invoice.');
  }
});

apiRouter.patch('/invoices/:id/payment', requireAuth, (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const amountPaid = Number(req.body?.amount_paid ?? 0);
    const invoice = updateInvoicePayment(id, amountPaid, req.user!);
    res.json({ invoice });
  } catch (err) {
    handleError(res, err, 'Failed to update payment status.');
  }
});

apiRouter.delete('/invoices/:id', requireAuth, (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const inv = db.prepare('SELECT id, status, created_by FROM invoices WHERE id = ?').get(id) as any;
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (inv.status !== 'DRAFT') {
      res.status(400).json({
        error: 'Use the password-protected Delete action for an unissued invoice, or normal cancellation for an issued invoice.',
      });
      return;
    }
    if (req.user!.role !== 'ADMIN' && inv.created_by !== req.user!.id) {
      res.status(403).json({ error: 'You cannot delete another employee’s draft invoice.' });
      return;
    }
    db.prepare('DELETE FROM invoices WHERE id = ?').run(id);
    res.json({ success: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete draft.');
  }
});

apiRouter.get('/invoices/:id/pdf', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const docRow = db.prepare('SELECT filename, pdf_data FROM invoice_documents WHERE invoice_id = ?').get(id) as
      | { filename: string; pdf_data: Buffer }
      | undefined;

    if (docRow && docRow.pdf_data) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${docRow.filename}"`);
      res.send(docRow.pdf_data);
      return;
    }

    const invoice = hydrateInvoice(id);
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    const pdfBuffer = await generateInvoicePdfBuffer(invoice);
    const filename = invoice.status === 'CANCELLED'
      ? `Solanki_Tax_Invoice_${invoice.invoice_number}_CANCELLED.pdf`
      : `Solanki_Tax_Invoice_${invoice.invoice_number ?? `DRAFT_${invoice.id}`}.pdf`;

    // Persist a successfully regenerated document so future downloads use the saved PDF.
    if (invoice.status !== 'DRAFT') {
      db.prepare(`
        INSERT INTO invoice_documents (invoice_id, filename, mime_type, pdf_data, generated_at)
        VALUES (?, ?, 'application/pdf', ?, datetime('now'))
        ON CONFLICT(invoice_id) DO UPDATE SET
          filename = excluded.filename,
          pdf_data = excluded.pdf_data,
          generated_at = datetime('now')
      `).run(id, filename, pdfBuffer);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (err) {
    handleError(res, err, 'Failed to generate invoice PDF.');
  }
});

// ============================================================================
// REPORTS
// ============================================================================

apiRouter.get('/reports', requireAuth, requirePermission('canViewReports'), (req, res) => {
  try {
    const todayIST = getTodayIST();
    const fy = getFinancialYearRange(todayIST);
    const startDate = String(req.query.startDate || fy.start).trim();
    const endDate = String(req.query.endDate || todayIST).trim();

    const summary = db.prepare(`
      SELECT
        COUNT(*) as total_invoices,
        ROUND(COALESCE(SUM(total_taxable), 0), 2) as total_taxable,
        ROUND(COALESCE(SUM(total_cgst), 0), 2) as total_cgst,
        ROUND(COALESCE(SUM(total_sgst), 0), 2) as total_sgst,
        ROUND(COALESCE(SUM(total_igst), 0), 2) as total_igst,
        ROUND(COALESCE(SUM(total_gst), 0), 2) as total_gst,
        ROUND(COALESCE(SUM(grand_total), 0), 2) as grand_total,
        ROUND(COALESCE(SUM(amount_paid), 0), 2) as total_collected,
        ROUND(COALESCE(SUM(grand_total - amount_paid), 0), 2) as total_outstanding
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
    `).get(startDate, endDate);

    const dailySales = db.prepare(`
      SELECT invoice_date as date,
             COUNT(*) as invoice_count,
             ROUND(SUM(total_taxable), 2) as taxable,
             ROUND(SUM(total_cgst), 2) as cgst,
             ROUND(SUM(total_sgst), 2) as sgst,
             ROUND(SUM(total_igst), 2) as igst,
             ROUND(SUM(total_gst), 2) as total_gst,
             ROUND(SUM(grand_total), 2) as grand_total
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
      GROUP BY invoice_date
      ORDER BY invoice_date DESC
    `).all(startDate, endDate);

    const monthlySales = db.prepare(`
      SELECT substr(invoice_date, 1, 7) as month,
             COUNT(*) as invoice_count,
             ROUND(SUM(total_taxable), 2) as taxable,             ROUND(SUM(total_cgst), 2) as cgst,
             ROUND(SUM(total_sgst), 2) as sgst,
             ROUND(SUM(total_igst), 2) as igst,
             ROUND(SUM(total_gst), 2) as total_gst,
             ROUND(SUM(grand_total), 2) as grand_total
      FROM invoices
      WHERE status = 'FINALIZED' AND invoice_date BETWEEN ? AND ?
      GROUP BY substr(invoice_date, 1, 7)
      ORDER BY month DESC
    `).all(startDate, endDate);

    const annualSales = db.prepare(`
      SELECT substr(invoice_date, 1, 4) as year,
             COUNT(*) as invoice_count,
             ROUND(SUM(total_taxable), 2) as taxable,
             ROUND(SUM(total_gst), 2) as total_gst,
             ROUND(SUM(grand_total), 2) as grand_total
      FROM invoices
      WHERE status = 'FINALIZED'
      GROUP BY substr(invoice_date, 1, 4)
      ORDER BY year DESC
    `).all();

    const gstByRate = db.prepare(`
      SELECT ii.gst_rate,
             ROUND(SUM(ii.taxable_amount), 2) as taxable,
             ROUND(SUM(ii.cgst_amount), 2) as cgst,
             ROUND(SUM(ii.sgst_amount), 2) as sgst,
             ROUND(SUM(ii.igst_amount), 2) as igst,
             ROUND(SUM(ii.gst_amount), 2) as total_gst,
             ROUND(SUM(ii.final_amount), 2) as total_value
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      WHERE i.status = 'FINALIZED' AND i.invoice_date BETWEEN ? AND ?
      GROUP BY ii.gst_rate
      ORDER BY ii.gst_rate ASC
    `).all(startDate, endDate);

    const customerSales = db.prepare(`
      SELECT COALESCE(i.customer_id, 0) as customer_id,
             i.buyer_name as customer_name,
             i.buyer_gstin as gstin,
             i.buyer_state as state,
             COUNT(*) as invoice_count,
             ROUND(SUM(i.total_taxable), 2) as taxable,
             ROUND(SUM(i.total_gst), 2) as gst,
             ROUND(SUM(i.grand_total), 2) as total_sales,
             ROUND(SUM(i.grand_total - i.amount_paid), 2) as outstanding,
             MAX(i.invoice_date) as last_invoice_date
      FROM invoices i
      WHERE i.status = 'FINALIZED' AND i.invoice_date BETWEEN ? AND ?
      GROUP BY COALESCE(i.customer_id, 0), i.buyer_name, i.buyer_gstin, i.buyer_state
      ORDER BY total_sales DESC
    `).all(startDate, endDate);

    const productSales = db.prepare(`
      SELECT ii.product_id,
             ii.product_name,
             ii.hsn_code,
             ii.unit,
             ROUND(SUM(ii.quantity), 6) as qty_sold,
             ROUND(SUM(ii.taxable_amount), 2) as taxable_value,
             ROUND(SUM(ii.gst_amount), 2) as gst_collected,
             ROUND(SUM(ii.final_amount), 2) as sales_value,
             COALESCE(p.purchase_price, 0) as current_purchase_cost,
             ROUND(SUM(ii.quantity) * COALESCE(p.purchase_price, 0), 2) as est_purchase_cost
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      LEFT JOIN products p ON p.id = ii.product_id
      WHERE i.status = 'FINALIZED' AND i.invoice_date BETWEEN ? AND ?
      GROUP BY ii.product_id, ii.product_name, ii.hsn_code, ii.unit
      ORDER BY sales_value DESC
    `).all(startDate, endDate);

    // Stock & expiry summaries across all active products
    const allProducts = db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY name COLLATE NOCASE ASC').all() as any[];
    const stockSummary = allProducts.map((p) => {
      const s = getProductStockSummary(p.id, todayIST);
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        hsn_code: p.hsn_code,
        unit: p.unit,
        purchase_price: p.purchase_price,
        selling_price: p.selling_price,
        min_stock_threshold: p.min_stock_threshold,
        available_stock: s.available_stock,
        expired_stock: s.expired_stock,
        nearest_expiry: s.nearest_expiry,
        stock_value: round2(s.available_stock * p.purchase_price),
        is_low_stock: s.available_stock <= p.min_stock_threshold,
      };
    });

    const expiryLimit = new Date(`${todayIST}T00:00:00Z`);
    expiryLimit.setUTCDate(expiryLimit.getUTCDate() + 90);
    const expiringProducts = db.prepare(`
      SELECT b.id, b.product_id, p.name as product_name, p.category, p.unit,
             b.batch_number, b.expiry_date, b.qty_remaining, b.purchase_price
      FROM inventory_batches b
      JOIN products p ON p.id = b.product_id
      WHERE p.is_active = 1 AND b.qty_remaining > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date != ''
        AND b.expiry_date <= ?
      ORDER BY b.expiry_date ASC
    `).all(expiryLimit.toISOString().slice(0, 10));

    res.json({
      range: { startDate, endDate, fyLabel: fy.label },
      summary,
      dailySales,
      monthlySales,
      annualSales,
      gstByRate,
      customerSales,
      productSales,
      stockSummary,
      expiringProducts,
    });
  } catch (err) {
    handleError(res, err, 'Failed to generate business reports.');
  }
});

// ============================================================================
// SETTINGS, EMPLOYEE MANAGEMENT & AUDIT LOGS
// ============================================================================

apiRouter.get('/settings', requireAuth, (req: AuthRequest, res) => {
  try {
    const settings = getBusinessSettings();
    const isAdmin = req.user!.role === 'ADMIN';
    const auditLogs = isAdmin
      ? db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all()
      : [];

    res.json({ settings, auditLogs });
  } catch (err) {
    handleError(res, err, 'Failed to load settings.');
  }
});

apiRouter.put('/settings', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const businessName = String(b.business_name || '').trim();
    if (!businessName) {
      res.status(400).json({ error: 'Business name is required.' });
      return;
    }

    const startNum = Math.max(1, Math.floor(Number(b.starting_invoice_number) || 1));

    db.prepare(`
      UPDATE business_settings SET
        business_name = ?,
        subtitle = ?,
        address = ?,
        city = ?,
        state = ?,
        pin_code = ?,
        phone = ?,
        email = ?,
        gstin = ?,
        pan = ?,
        bank_name = ?,
        bank_branch = ?,
        bank_account_no = ?,
        bank_ifsc = ?,
        starting_invoice_number = ?,
        numbering_policy = ?,
        default_invoice_format = ?,
        default_payment_terms = ?,
        timezone = ?,
        declaration = ?,
        updated_at = datetime('now')
      WHERE id = 1
    `).run(
      businessName,
      String(b.subtitle || '').trim(),
      String(b.address || '').trim(),
      String(b.city || '').trim(),
      String(b.state || 'Maharashtra').trim() || 'Maharashtra',
      String(b.pin_code || '').trim(),
      String(b.phone || '').trim(),
      String(b.email || '').trim(),
      String(b.gstin || '').trim().toUpperCase(),
      String(b.pan || '').trim().toUpperCase(),
      String(b.bank_name || '').trim(),
      String(b.bank_branch || '').trim(),
      String(b.bank_account_no || '').trim(),
      String(b.bank_ifsc || '').trim().toUpperCase(),
      startNum,
      b.numbering_policy === 'FINANCIAL_YEAR' ? 'FINANCIAL_YEAR' : 'CONTINUOUS',
      String(b.default_invoice_format || 'SOLANKI_A4').trim(),
      String(b.default_payment_terms || 'Immediate').trim(),
      String(b.timezone || 'Asia/Kolkata').trim(),
      String(b.declaration || '').trim()
    );

    writeAuditLog(req.user!.id, req.user!.name, 'SETTINGS_UPDATED', 'business_settings', 1);
    res.json({ settings: getBusinessSettings() });
  } catch (err) {
    handleError(res, err, 'Failed to update business settings.');
  }
});