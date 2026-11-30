import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, writeAuditLog } from './db.ts';
import type { UserPermissions, UserProfile, UserRole } from '../src/shared/types.ts';

export const DEFAULT_ADMIN_PERMISSIONS: UserPermissions = {
  canManageCustomers: true,
  canManageProducts: true,
  canRecordPurchases: true,
  canCancelInvoices: true,
  canEditInvoiceNumber: true,
  canAdjustStock: true,
  canViewReports: true,
};

export const DEFAULT_EMPLOYEE_PERMISSIONS: UserPermissions = {
  canManageCustomers: true,
  canManageProducts: false,
  canRecordPurchases: true,
  canCancelInvoices: false,
  canEditInvoiceNumber: false,
  canAdjustStock: false,
  canViewReports: true,
};

export interface AuthRequest extends Request {
  user?: UserProfile;
  tokenHash?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parsePermissions(role: UserRole, jsonStr: string | null): UserPermissions {
  if (role === 'ADMIN') return { ...DEFAULT_ADMIN_PERMISSIONS };
  try {
    const parsed = jsonStr ? JSON.parse(jsonStr) : {};
    return {
      ...DEFAULT_EMPLOYEE_PERMISSIONS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_EMPLOYEE_PERMISSIONS };
  }
}

export function mapUserRow(row: any): UserProfile {
  const role: UserRole = row.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role,
    permissions: parsePermissions(role, row.permissions_json),
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
  };
}

export function createSession(userId: number): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, ?)
  `).run(tokenHash, userId, expiresAt);
  return { token, expiresAt };
}

export function ensureEnvAdminIfConfigured(): void {
  const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  if (!envEmail || !envPass) return;

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(envEmail);
  if (!existing) {
    const res = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, permissions_json, is_active)
      VALUES (?, ?, ?, 'ADMIN', ?, 1)
    `).run('Admin', envEmail, hashPassword(envPass), JSON.stringify(DEFAULT_ADMIN_PERMISSIONS));
    writeAuditLog(Number(res.lastInsertRowid), 'System', 'ENV_ADMIN_BOOTSTRAP', 'user', Number(res.lastInsertRowid));
  }
}

export function hasAnyAdmin(): boolean {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'ADMIN' AND is_active = 1").get() as { cnt: number };
  return row.cnt > 0;
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid authorization token.' });
    return;
  }

  const tokenHash = hashToken(token);
  const row = db.prepare(`
    SELECT s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash) as any;

  if (!row) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }

  if (!row.is_active) {
    res.status(403).json({ error: 'Your user account has been deactivated. Contact an administrator.' });
    return;
  }

  req.user = mapUserRow(row);
  req.tokenHash = tokenHash;
  next();
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return;
  }
  next();
}

export function requirePermission(perm: keyof UserPermissions) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role === 'ADMIN' || req.user.permissions[perm]) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: missing ${perm} capability.` });
  };
}
