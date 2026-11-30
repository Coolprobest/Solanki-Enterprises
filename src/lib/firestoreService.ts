import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type Timestamp,
  type WriteBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isFirebasePermissionOrQuotaError,
  OperationType,
} from '../firebase.ts';
import {
  calculateInvoiceTotals,
  determineTaxType,
  getFinancialYearRange,
  getTodayIST,
  round2,
} from '../shared/gst.ts';
import type {
  BusinessSettings,
  CalculatedInvoiceItem,
  Customer,
  InvoiceItemInput,
  InvoiceRecord,
  Product,
  ProductBatch,
  PurchaseRecord,
  UserPermissions,
  UserProfile,
  UserRole,
} from '../shared/types.ts';

export const WORKSPACE_ID = 'solanki';
export const BOOTSTRAP_ADMIN_EMAIL = 'vatsalsolanki321@gmail.com';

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

const DEFAULT_CATEGORIES = [
  'Laboratory Chemicals',
  'Solvents',
  'Acids & Bases',
  'Glassware',
  'Lab Consumables',
  'Indicators & Stains',
  'Salts & Reagents',
];

const DEFAULT_UNITS = [
  'Kg',
  'Gm',
  'Litre',
  'Lit',
  'ml',
  'Pieces',
  'Bottles',
  'Packs',
  'Boxes',
  'Drum',
];

const DEFAULT_SETTINGS: Omit<BusinessSettings, 'id'> = {
  business_name: 'SOLANKI ENTERPRISES',
  subtitle: 'Suppliers: All types of Laboratory Chemicals, Glasswares',
  address: '5, Deccan Tower, 14 Sholapur Road, Opp. Pulgate Post Office, Pulgate Pune 411 001',
  city: 'Pune',
  state: 'Maharashtra',
  pin_code: '411001',
  phone: '9823091030, 020-26362716',
  email: 'solanki.eprs@gmail.com',
  gstin: '27ACQPS5411H1ZA',
  pan: 'ACQPS5411H',
  bank_name: 'HDFC Bank',
  bank_branch: 'HDFC Bank Camp Branch',
  bank_account_no: '08378020000096',
  bank_ifsc: 'HDFC0000837',
  starting_invoice_number: 1,
  numbering_policy: 'CONTINUOUS',
  default_invoice_format: 'SOLANKI_A4',
  default_payment_terms: 'Immediate',
  timezone: 'Asia/Kolkata',
  declaration:
    'We hereby declare that this invoice shows the actual price of the goods described and all particulars are true and correct.',
};

export class ServiceError extends Error {
  status: number;
  code?: string;
  details?: any;

  constructor(message: string, status = 400, code?: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class UnauthorizedWorkspaceError extends Error {
  email: string;

  constructor(email: string, message?: string) {
    super(
      message ||
        `Your Google account (${email}) is not authorized to access Solanki Enterprises yet. Ask an Administrator to invite your email under Settings → Employees & Roles.`
    );
    this.email = email;
  }
}

interface WorkspaceSession {
  uid: string;
  email: string;
  user: UserProfile;
  settings: BusinessSettings;
  categories: string[];
  units: string[];
  memberEmails: string[];
  adminEmails: string[];
}

let activeSession: WorkspaceSession | null = null;
let inFlightSession: {
  uid: string;
  promise: Promise<{ user: UserProfile; settings: BusinessSettings }>;
} | null = null;
let idCounter = 0;

function generateNumericId(): number {
  idCounter = (idCounter + 1) % 100;
  return Date.now() * 100 + idCounter;
}

function emailToDocId(email: string): string {
  const cleaned = email
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 120);
  return cleaned || 'user';
}

function clamp(val: unknown, maxLen: number): string {
  const s = val === null || val === undefined ? '' : String(val).trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampNonEmpty(val: unknown, fallback: string, maxLen: number): string {
  const s = clamp(val, maxLen);
  return s.length > 0 ? s : fallback.slice(0, maxLen);
}

function normalizePermissions(role: UserRole, raw?: Partial<UserPermissions> | null): UserPermissions {
  if (role === 'ADMIN') {
    return { ...DEFAULT_ADMIN_PERMISSIONS };
  }
  const src = raw || {};
  return {
    canManageCustomers: Boolean(src.canManageCustomers ?? DEFAULT_EMPLOYEE_PERMISSIONS.canManageCustomers),
    canManageProducts: Boolean(src.canManageProducts ?? DEFAULT_EMPLOYEE_PERMISSIONS.canManageProducts),
    canRecordPurchases: Boolean(src.canRecordPurchases ?? DEFAULT_EMPLOYEE_PERMISSIONS.canRecordPurchases),
    canCancelInvoices: Boolean(src.canCancelInvoices ?? DEFAULT_EMPLOYEE_PERMISSIONS.canCancelInvoices),
    canEditInvoiceNumber: Boolean(src.canEditInvoiceNumber ?? DEFAULT_EMPLOYEE_PERMISSIONS.canEditInvoiceNumber),
    canAdjustStock: Boolean(src.canAdjustStock ?? DEFAULT_EMPLOYEE_PERMISSIONS.canAdjustStock),
    canViewReports: Boolean(src.canViewReports ?? DEFAULT_EMPLOYEE_PERMISSIONS.canViewReports),
  };
}

function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof (val as Timestamp)?.toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  if (typeof (val as any)?.seconds === 'number') {
    return new Date((val as any).seconds * 1000).toISOString();
  }
  return new Date().toISOString();
}

function wsDocRef() {
  return doc(db, 'workspaces', WORKSPACE_ID);
}

function wsCol(name: string) {
  return collection(db, 'workspaces', WORKSPACE_ID, name);
}

function wsSubDoc(colName: string, docId: string | number) {
  return doc(db, 'workspaces', WORKSPACE_ID, colName, String(docId));
}

function mapWorkspaceToSettings(data: DocumentData): BusinessSettings {
  return {
    id: 1,
    business_name: String(data.business_name || DEFAULT_SETTINGS.business_name),
    subtitle: String(data.subtitle ?? DEFAULT_SETTINGS.subtitle),
    address: String(data.address ?? DEFAULT_SETTINGS.address),
    city: String(data.city ?? DEFAULT_SETTINGS.city),
    state: String(data.state || DEFAULT_SETTINGS.state),
    pin_code: String(data.pin_code ?? DEFAULT_SETTINGS.pin_code),
    phone: String(data.phone ?? DEFAULT_SETTINGS.phone),
    email: String(data.email ?? DEFAULT_SETTINGS.email),
    gstin: String(data.gstin ?? DEFAULT_SETTINGS.gstin),
    pan: String(data.pan ?? DEFAULT_SETTINGS.pan),
    bank_name: String(data.bank_name ?? DEFAULT_SETTINGS.bank_name),
    bank_branch: String(data.bank_branch ?? DEFAULT_SETTINGS.bank_branch),
    bank_account_no: String(data.bank_account_no ?? DEFAULT_SETTINGS.bank_account_no),
    bank_ifsc: String(data.bank_ifsc ?? DEFAULT_SETTINGS.bank_ifsc),
    starting_invoice_number: Math.max(1, Number(data.starting_invoice_number) || 1),
    numbering_policy: data.numbering_policy === 'FINANCIAL_YEAR' ? 'FINANCIAL_YEAR' : 'CONTINUOUS',
    default_invoice_format: String(data.default_invoice_format || 'SOLANKI_A4'),
    default_payment_terms: String(data.default_payment_terms || 'Immediate'),
    timezone: String(data.timezone || 'Asia/Kolkata'),
    declaration: String(data.declaration ?? DEFAULT_SETTINGS.declaration),
  };
}

function mapStaffToUserProfile(data: DocumentData): UserProfile {
  const role: UserRole = data.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
  return {
    id: Number(data.numericId) || 1,
    name: String(data.name || ''),
    email: String(data.email || ''),
    role,
    permissions: normalizePermissions(role, data.permissions),
    is_active: Boolean(data.isActive),
    created_at: tsToIso(data.createdAt),
  };
}

function mapCustomerDoc(data: DocumentData): Customer {
  return {
    id: Number(data.numericId),
    name: String(data.name || ''),
    contact_person: String(data.contact_person || ''),
    billing_address: String(data.billing_address || ''),
    delivery_address: String(data.delivery_address || ''),
    city: String(data.city || ''),
    state: String(data.state || 'Maharashtra'),
    pin_code: String(data.pin_code || ''),
    gstin: String(data.gstin || ''),
    pan: String(data.pan || ''),
    mobile: String(data.mobile || ''),
    email: String(data.email || ''),
    customer_type: String(data.customer_type || 'Regular'),
    notes: String(data.notes || ''),
    payment_terms: String(data.payment_terms || 'Immediate'),
    is_active: Number(data.is_active) === 0 ? 0 : 1,
    created_at: tsToIso(data.createdAt),
    updated_at: tsToIso(data.updatedAt),
  };
}

function mapProductDoc(data: DocumentData): Omit<
  Product,
  'available_stock' | 'expired_stock' | 'total_stock' | 'nearest_expiry' | 'active_batch_count'
> {
  return {
    id: Number(data.numericId),
    name: String(data.name || ''),
    description: String(data.description || ''),
    category: String(data.category || 'Laboratory Chemicals'),
    hsn_code: String(data.hsn_code || ''),
    gst_rate: Number(data.gst_rate) || 0,
    unit: String(data.unit || 'Lit'),
    selling_price: round2(Number(data.selling_price) || 0),
    purchase_price: round2(Number(data.purchase_price) || 0),
    min_stock_threshold: round2(Number(data.min_stock_threshold) || 0),
    batch_tracking: Number(data.batch_tracking) === 0 ? 0 : 1,
    expiry_tracking: Number(data.expiry_tracking) === 0 ? 0 : 1,
    is_active: Number(data.is_active) === 0 ? 0 : 1,
    created_at: tsToIso(data.createdAt),
    updated_at: tsToIso(data.updatedAt),
  };
}

function mapBatchDoc(data: DocumentData, todayIST: string): ProductBatch {
  const expiryStr = String(data.expiry_date || '').trim();
  const hasExpiry = expiryStr.length > 0;
  const isExpired = hasExpiry && expiryStr < todayIST;
  let daysToExpiry: number | null = null;
  if (hasExpiry) {
    const todayMs = new Date(`${todayIST}T00:00:00Z`).getTime();
    const expMs = new Date(`${expiryStr}T00:00:00Z`).getTime();
    if (Number.isFinite(expMs)) {
      daysToExpiry = Math.ceil((expMs - todayMs) / 86400000);
    }
  }
  const qtyRemaining = round2(Number(data.qty_remaining) || 0);
  const effectiveStatus: 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED' =
    qtyRemaining <= 0 ? 'EXHAUSTED' : isExpired ? 'EXPIRED' : 'ACTIVE';

  return {
    id: Number(data.numericId),
    product_id: Number(data.productId),
    batch_number: String(data.batch_number || 'DEFAULT'),
    mfg_date: String(data.mfg_date || '').trim() || null,
    expiry_date: hasExpiry ? expiryStr : null,
    purchase_date: String(data.purchase_date || todayIST),
    qty_received: round2(Number(data.qty_received) || 0),
    qty_remaining: qtyRemaining,
    purchase_price: round2(Number(data.purchase_price) || 0),
    supplier_ref: String(data.supplier_ref || ''),
    purchase_id: Number(data.purchaseId) > 0 ? Number(data.purchaseId) : null,
    status: effectiveStatus,
    is_expired: isExpired,
    days_to_expiry: daysToExpiry,
  };
}

function mapInvoiceDoc(data: DocumentData, fallbackSettings: BusinessSettings): InvoiceRecord {
  const invNum = Number(data.invoice_number) || 0;
  const custId = Number(data.customer_id) || 0;
  const status = (data.status || 'DRAFT') as InvoiceRecord['status'];
  return {
    id: Number(data.numericId),
    invoice_number: invNum > 0 ? invNum : null,
    invoice_date: String(data.invoice_date || getTodayIST()),
    status,
    payment_status: (data.payment_status || 'UNPAID') as InvoiceRecord['payment_status'],
    amount_paid: round2(Number(data.amount_paid) || 0),
    customer_id: custId > 0 ? custId : null,
    buyer_name: String(data.buyer_name || ''),
    buyer_address: String(data.buyer_address || ''),
    buyer_city: String(data.buyer_city || ''),
    buyer_state: String(data.buyer_state || 'Maharashtra'),
    buyer_pin: String(data.buyer_pin || ''),
    buyer_gstin: String(data.buyer_gstin || ''),
    buyer_pan: String(data.buyer_pan || ''),
    buyer_phone: String(data.buyer_phone || ''),
    order_no: String(data.order_no || ''),
    order_date: String(data.order_date || ''),
    delivery_challan_no: String(data.delivery_challan_no || ''),
    delivery_challan_date: String(data.delivery_challan_date || ''),
    supplier_snapshot: data.supplier_snapshot
      ? mapWorkspaceToSettings(data.supplier_snapshot)
      : fallbackSettings,
    tax_type: data.tax_type === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE',
    total_taxable: round2(Number(data.total_taxable) || 0),
    total_cgst: round2(Number(data.total_cgst) || 0),
    total_sgst: round2(Number(data.total_sgst) || 0),
    total_igst: round2(Number(data.total_igst) || 0),
    total_gst: round2(Number(data.total_gst) || 0),
    grand_total: round2(Number(data.grand_total) || 0),
    amount_in_words: String(data.amount_in_words || ''),
    cgst_in_words: String(data.cgst_in_words || ''),
    sgst_in_words: String(data.sgst_in_words || ''),
    igst_in_words: String(data.igst_in_words || ''),
    notes: String(data.notes || ''),
    cancel_reason: String(data.cancel_reason || '').trim() || null,
    cancelled_at: String(data.cancelled_at || '').trim() || null,
    finalized_at: String(data.finalized_at || '').trim() || null,
    created_by: 1,
    created_by_name: String(data.createdByName || ''),
    created_at: tsToIso(data.createdAt),
    updated_at: tsToIso(data.updatedAt),
    items: Array.isArray(data.items) ? (data.items as CalculatedInvoiceItem[]) : [],
    has_pdf: status !== 'DRAFT',
  };
}

function mapPurchaseDoc(data: DocumentData): PurchaseRecord {
  return {
    id: Number(data.numericId),
    supplier_id: null,
    supplier_name: String(data.supplier_name || ''),
    supplier_invoice_number: String(data.supplier_invoice_number || ''),
    purchase_date: String(data.purchase_date || ''),
    total_taxable: round2(Number(data.total_taxable) || 0),
    total_gst: round2(Number(data.total_gst) || 0),
    total_amount: round2(Number(data.total_amount) || 0),
    notes: String(data.notes || ''),
    created_by_name: String(data.createdByName || ''),
    created_at: tsToIso(data.createdAt),
    items: Array.isArray(data.items)
      ? data.items.map((it: any, idx: number) => ({
          id: Number(it.id) || idx + 1,
          product_id: Number(it.product_id),
          product_name: String(it.product_name || ''),
          hsn_code: String(it.hsn_code || ''),
          quantity: round2(Number(it.quantity) || 0),
          purchase_rate: round2(Number(it.purchase_rate) || 0),
          gst_rate: Number(it.gst_rate) || 0,
          gst_amount: round2(Number(it.gst_amount) || 0),
          total_amount: round2(Number(it.total_amount) || 0),
          batch_number: String(it.batch_number || ''),
          mfg_date: String(it.mfg_date || '').trim() || null,
          expiry_date: String(it.expiry_date || '').trim() || null,
        }))
      : [],
  };
}

function computeProductStockSummary(
  productBatches: ProductBatch[],
  todayIST: string
): {
  available_stock: number;
  expired_stock: number;
  total_stock: number;
  nearest_expiry: string | null;
  active_batch_count: number;
} {
  const sorted = [...productBatches]
    .filter((b) => b.qty_remaining > 0)
    .sort((a, b) => {
      const aHas = a.expiry_date ? 0 : 1;
      const bHas = b.expiry_date ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (a.expiry_date && b.expiry_date && a.expiry_date !== b.expiry_date) {
        return a.expiry_date.localeCompare(b.expiry_date);
      }
      if (a.purchase_date !== b.purchase_date) {
        return a.purchase_date.localeCompare(b.purchase_date);
      }
      return a.id - b.id;
    });

  let available = 0;
  let expired = 0;
  let nearestExpiry: string | null = null;
  let activeCount = 0;

  for (const b of sorted) {
    const isExpired = Boolean(b.expiry_date && b.expiry_date < todayIST);
    if (isExpired || b.status === 'EXPIRED') {
      expired += b.qty_remaining;
    } else if (b.status === 'ACTIVE') {
      available += b.qty_remaining;
      activeCount++;
      if (b.expiry_date && !nearestExpiry) {
        nearestExpiry = b.expiry_date;
      }
    }
  }

  return {
    available_stock: round2(available),
    expired_stock: round2(expired),
    total_stock: round2(available + expired),
    nearest_expiry: nearestExpiry,
    active_batch_count: activeCount,
  };
}

function sortBatchesFEFO(batches: ProductBatch[]): ProductBatch[] {
  return [...batches].sort((a, b) => {
    const aActive = a.qty_remaining > 0 ? 0 : 1;
    const bActive = b.qty_remaining > 0 ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const aHas = a.expiry_date ? 0 : 1;
    const bHas = b.expiry_date ? 0 : 1;
    if (aHas !== bHas) return aHas - bHas;
    if (a.expiry_date && b.expiry_date && a.expiry_date !== b.expiry_date) {
      return a.expiry_date.localeCompare(b.expiry_date);
    }
    if (a.purchase_date !== b.purchase_date) {
      return a.purchase_date.localeCompare(b.purchase_date);
    }
    return a.id - b.id;
  });
}

function getSession(): WorkspaceSession {
  if (!activeSession || !auth.currentUser) {
    throw new ServiceError('Authentication required. Please sign in.', 401);
  }
  return activeSession;
}

export function clearWorkspaceSession(): void {
  activeSession = null;
  inFlightSession = null;
}

function requireAdminRole(session: WorkspaceSession): void {
  if (session.user.role !== 'ADMIN') {
    throw new ServiceError('Administrator privileges are required for this action.', 403);
  }
}

function requirePerm(session: WorkspaceSession, perm: keyof UserPermissions): void {
  if (session.user.role === 'ADMIN') return;
  if (!session.user.permissions[perm]) {
    throw new ServiceError('You do not have permission to perform this action.', 403);
  }
}

async function listMemberDocs(colName: string, session: WorkspaceSession) {
  const path = `workspaces/${WORKSPACE_ID}/${colName}`;
  try {
    const q = query(wsCol(colName), where('memberEmails', 'array-contains', session.email));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ docId: d.id, data: d.data() }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function listAdminDocs(colName: string, session: WorkspaceSession) {
  const path = `workspaces/${WORKSPACE_ID}/${colName}`;
  try {
    const q = query(wsCol(colName), where('adminEmails', 'array-contains', session.email));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ docId: d.id, data: d.data() }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function buildAuditLogPayload(
  session: WorkspaceSession,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown> = {}
) {
  const numericId = generateNumericId();
  return {
    docId: String(numericId),
    data: {
      numericId,
      action: clampNonEmpty(action, 'EVENT', 80),
      entity_type: clampNonEmpty(entityType, 'system', 50),
      entity_id: clampNonEmpty(entityId, '0', 80),
      details_json: clamp(JSON.stringify(details), 2000),
      userUid: session.uid,
      userName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      adminEmails: session.adminEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
  };
}

async function appendAuditLog(
  session: WorkspaceSession,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown> = {}
): Promise<void> {
  const log = buildAuditLogPayload(session, action, entityType, entityId, details);
  try {
    await setDoc(wsSubDoc('audit_logs', log.docId), log.data);
  } catch {
    // Audit logging is best-effort for secondary metadata
  }
}

function isOfflineTransactionError(err: unknown): boolean {
  const code = (err as any)?.code || '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('unavailable')
  );
}

// ============================================================================
// WORKSPACE SESSION & BOOTSTRAP
// ============================================================================

async function getDocFresh(ref: DocumentReference<DocumentData>) {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      return await getDocFromServer(ref);
    } catch (err) {
      if (!isOfflineTransactionError(err)) {
        throw err;
      }
    }
  }
  return await getDoc(ref);
}

async function ensureBootstrapDoc(
  ref: DocumentReference<DocumentData>,
  path: string,
  buildCreatePayload: () => DocumentData
): Promise<{ existed: boolean; data: DocumentData }> {
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (snap.exists()) {
    return { existed: true, data: snap.data() };
  }

  const payload = buildCreatePayload();
  try {
    await setDoc(ref, payload);
    return { existed: false, data: payload };
  } catch (error: any) {
    // Handle cross-tab or concurrent bootstrap races where another tab created the document moments earlier
    // (causing setDoc with serverTimestamp createdAt to hit allow update and return permission-denied).
    if (error?.code === 'permission-denied') {
      try {
        const recheck = await getDocFresh(ref);
        if (recheck.exists()) {
          return { existed: true, data: recheck.data() };
        }
      } catch {
        // Fall through to report the original create permission error
      }
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function ensureWorkspaceSession(
  fbUser: FirebaseUser
): Promise<{ user: UserProfile; settings: BusinessSettings }> {
  if (inFlightSession && inFlightSession.uid === fbUser.uid) {
    return inFlightSession.promise;
  }

  const promise = ensureWorkspaceSessionInternal(fbUser);
  inFlightSession = { uid: fbUser.uid, promise };
  try {
    return await promise;
  } finally {
    if (inFlightSession?.promise === promise) {
      inFlightSession = null;
    }
  }
}

async function ensureWorkspaceSessionInternal(
  fbUser: FirebaseUser
): Promise<{ user: UserProfile; settings: BusinessSettings }> {
  const email = String(fbUser.email || '').trim().toLowerCase();
  if (!email || !fbUser.emailVerified) {
    throw new UnauthorizedWorkspaceError(
      email || 'unknown',
      'A verified Google email address is required to access Solanki Enterprises.'
    );
  }

  const uid = fbUser.uid;
  const displayName = clampNonEmpty(fbUser.displayName || email.split('@')[0], 'User', 120);
  const isBootstrap = email === BOOTSTRAP_ADMIN_EMAIL;
  const staffDocId = emailToDocId(email);

  if (isBootstrap) {
    // 1. Ensure /admins/{uid} exists
    const adminRef = doc(db, 'admins', uid);
    await ensureBootstrapDoc(adminRef, `admins/${uid}`, () => ({
      uid,
      email,
      grantedBy: 'bootstrap',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }));

    // 2. Ensure /workspaces/solanki exists
    const wsResult = await ensureBootstrapDoc(wsDocRef(), `workspaces/${WORKSPACE_ID}`, () => ({
      ...DEFAULT_SETTINGS,
      categories: DEFAULT_CATEGORIES,
      units: DEFAULT_UNITS,
      memberEmails: [BOOTSTRAP_ADMIN_EMAIL],
      adminEmails: [BOOTSTRAP_ADMIN_EMAIL],
      ownerUid: uid,
      nextSequence: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }));
    let wsData: DocumentData = wsResult.data;

    if (wsResult.existed) {
      const curMembers: string[] = Array.isArray(wsData.memberEmails) ? wsData.memberEmails : [];
      const curAdmins: string[] = Array.isArray(wsData.adminEmails) ? wsData.adminEmails : [];
      if (!curMembers.includes(BOOTSTRAP_ADMIN_EMAIL) || !curAdmins.includes(BOOTSTRAP_ADMIN_EMAIL)) {
        const nextMembers = Array.from(new Set([BOOTSTRAP_ADMIN_EMAIL, ...curMembers])).slice(0, 15);
        const nextAdmins = Array.from(new Set([BOOTSTRAP_ADMIN_EMAIL, ...curAdmins])).slice(0, 15);
        try {
          await updateDoc(wsDocRef(), {
            memberEmails: nextMembers,
            adminEmails: nextAdmins,
            updatedAt: serverTimestamp(),
          });
          wsData = { ...wsData, memberEmails: nextMembers, adminEmails: nextAdmins };
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}`);
        }
      }
    }

    const memberEmails: string[] = Array.isArray(wsData.memberEmails) && wsData.memberEmails.length > 0
      ? wsData.memberEmails
      : [BOOTSTRAP_ADMIN_EMAIL];
    const adminEmails: string[] = Array.isArray(wsData.adminEmails) && wsData.adminEmails.length > 0
      ? wsData.adminEmails
      : [BOOTSTRAP_ADMIN_EMAIL];

    // 3. Ensure /workspaces/solanki/staff/{staffDocId} exists
    const staffRef = wsSubDoc('staff', staffDocId);
    const staffResult = await ensureBootstrapDoc(
      staffRef,
      `workspaces/${WORKSPACE_ID}/staff/${staffDocId}`,
      () => ({
        numericId: 1,
        uid,
        name: displayName,
        email,
        role: 'ADMIN',
        isActive: true,
        permissions: { ...DEFAULT_ADMIN_PERMISSIONS },
        adminEmails,
        createdByUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    let staffData: DocumentData = staffResult.data;

    if (staffResult.existed && !staffData.uid) {
      try {
        await updateDoc(staffRef, { uid, updatedAt: serverTimestamp() });
        staffData = { ...staffData, uid };
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/staff/${staffDocId}`);
      }
    }

    // 4. Ensure /users/{uid} exists
    const userRef = doc(db, 'users', uid);
    await ensureBootstrapDoc(userRef, `users/${uid}`, () => ({
      uid,
      name: clampNonEmpty(staffData.name || displayName, 'Admin', 120),
      email,
      role: 'ADMIN',
      isActive: true,
      permissions: { ...DEFAULT_ADMIN_PERMISSIONS },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }));

    const userProfile = mapStaffToUserProfile(staffData);
    const settings = mapWorkspaceToSettings(wsData);
    activeSession = {
      uid,
      email,
      user: userProfile,
      settings,
      categories: Array.isArray(wsData.categories) ? wsData.categories : DEFAULT_CATEGORIES,
      units: Array.isArray(wsData.units) ? wsData.units : DEFAULT_UNITS,
      memberEmails,
      adminEmails,
    };

    return { user: userProfile, settings };
  }

  // Non-bootstrap invited employee / admin path
  let staffData: DocumentData | null = null;
  try {
    const staffSnap = await getDocFresh(wsSubDoc('staff', staffDocId));
    if (staffSnap.exists()) {
      staffData = staffSnap.data();
    }
  } catch (error: any) {
    if (isFirebasePermissionOrQuotaError(error) && error?.code === 'permission-denied') {
      throw new UnauthorizedWorkspaceError(email);
    }
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/staff/${staffDocId}`);
  }

  if (!staffData || !staffData.isActive) {
    throw new UnauthorizedWorkspaceError(
      email,
      staffData && !staffData.isActive
        ? `Your account (${email}) has been deactivated by an Administrator.`
        : undefined
    );
  }

  let wsData: DocumentData;
  try {
    const wsSnap = await getDocFresh(wsDocRef());
    if (!wsSnap.exists()) {
      throw new UnauthorizedWorkspaceError(email);
    }
    wsData = wsSnap.data();
  } catch (error: any) {
    if (error instanceof UnauthorizedWorkspaceError) throw error;
    if (isFirebasePermissionOrQuotaError(error) && error?.code === 'permission-denied') {
      throw new UnauthorizedWorkspaceError(email);
    }
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}`);
  }

  const memberEmails: string[] = Array.isArray(wsData.memberEmails) ? wsData.memberEmails : [];
  const adminEmails: string[] = Array.isArray(wsData.adminEmails) ? wsData.adminEmails : [];
  if (!memberEmails.includes(email)) {
    throw new UnauthorizedWorkspaceError(email);
  }

  // Link UID on first login if not yet linked
  if (!staffData.uid) {
    try {
      await updateDoc(wsSubDoc('staff', staffDocId), {
        uid,
        updatedAt: serverTimestamp(),
      });
      staffData = { ...staffData, uid };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/staff/${staffDocId}`);
    }
  }

  // Ensure private /users/{uid} profile exists
  try {
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDocFresh(userRef);
    if (!userSnap.exists()) {
      const adminSnap = await getDocFresh(doc(db, 'admins', uid));
      const canSetAdminRole = adminSnap.exists();
      const profileRole: UserRole = canSetAdminRole && staffData.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
      await setDoc(userRef, {
        uid,
        name: clampNonEmpty(staffData.name || displayName, 'Employee', 120),
        email,
        role: profileRole,
        isActive: true,
        permissions: normalizePermissions(profileRole, staffData.permissions),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking if profile creation fails due to offline/role transition
  }

  const userProfile = mapStaffToUserProfile(staffData);
  const settings = mapWorkspaceToSettings(wsData);

  activeSession = {
    uid,
    email,
    user: userProfile,
    settings,
    categories: Array.isArray(wsData.categories) ? wsData.categories : DEFAULT_CATEGORIES,
    units: Array.isArray(wsData.units) ? wsData.units : DEFAULT_UNITS,
    memberEmails,
    adminEmails,
  };

  return { user: userProfile, settings };
}

// ============================================================================
// DASHBOARD
// ============================================================================

async function handleGetDashboard(params: URLSearchParams) {
  const session = getSession();
  const todayIST = getTodayIST();
  const fy = getFinancialYearRange(todayIST);
  const period = String(params.get('period') || 'month');
  const customStart = String(params.get('startDate') || '');
  const customEnd = String(params.get('endDate') || '');

  let startDate = todayIST;
  let endDate = todayIST;

  if (period === 'today') {
    startDate = todayIST;
    endDate = todayIST;
  } else if (period === 'week') {
    const d = new Date(`${todayIST}T00:00:00Z`);
    const day = d.getUTCDay();
    const diff = day === 0 ? 6 : day - 1;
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

  const [invoiceDocs, customerDocs, productDocs, batchDocs, movementDocs] = await Promise.all([
    listMemberDocs('invoices', session),
    listMemberDocs('customers', session),
    listMemberDocs('products', session),
    listMemberDocs('batches', session),
    listMemberDocs('stock_movements', session),
  ]);

  const invoices = invoiceDocs.map((d) => mapInvoiceDoc(d.data, session.settings));
  const finalized = invoices.filter((i) => i.status === 'FINALIZED');

  const inPeriod = finalized.filter((i) => i.invoice_date >= startDate && i.invoice_date <= endDate);
  const periodSales = round2(inPeriod.reduce((s, i) => s + i.grand_total, 0));
  const periodGst = round2(inPeriod.reduce((s, i) => s + i.total_gst, 0));

  const currentMonthSales = round2(
    finalized.filter((i) => i.invoice_date >= monthStart).reduce((s, i) => s + i.grand_total, 0)
  );
  const financialYearSales = round2(
    finalized
      .filter((i) => i.invoice_date >= fy.start && i.invoice_date <= fy.end)
      .reduce((s, i) => s + i.grand_total, 0)
  );
  const outstandingPayments = round2(
    finalized
      .filter((i) => i.payment_status !== 'PAID')
      .reduce((s, i) => s + Math.max(0, i.grand_total - i.amount_paid), 0)
  );

  const activeCustomers = customerDocs.filter((c) => Number(c.data.is_active) !== 0).length;
  const activeProductsList = productDocs
    .map((p) => mapProductDoc(p.data))
    .filter((p) => p.is_active === 1);

  const groupByMonth =
    period === 'fy' ||
    (Boolean(startDate && endDate) &&
      new Date(endDate).getTime() - new Date(startDate).getTime() > 65 * 86400000);

  const trendMap = new Map<string, { label: string; invoices: number; sales: number; gst: number }>();
  for (const inv of inPeriod) {
    const label = groupByMonth ? inv.invoice_date.slice(0, 7) : inv.invoice_date;
    const cur = trendMap.get(label) || { label, invoices: 0, sales: 0, gst: 0 };
    cur.invoices += 1;
    cur.sales = round2(cur.sales + inv.grand_total);
    cur.gst = round2(cur.gst + inv.total_gst);
    trendMap.set(label, cur);
  }
  const salesTrend = Array.from(trendMap.values()).sort((a, b) => a.label.localeCompare(b.label));

  // Batches by product
  const allBatches = batchDocs.map((b) => mapBatchDoc(b.data, todayIST));
  const batchesByProduct = new Map<number, ProductBatch[]>();
  for (const b of allBatches) {
    const list = batchesByProduct.get(b.product_id) || [];
    list.push(b);
    batchesByProduct.set(b.product_id, list);
  }

  const productById = new Map<number, ReturnType<typeof mapProductDoc>>();
  for (const p of productDocs) {
    const mp = mapProductDoc(p.data);
    productById.set(mp.id, mp);
  }

  const lowStockAlerts: any[] = [];
  for (const p of activeProductsList) {
    const stock = computeProductStockSummary(batchesByProduct.get(p.id) || [], todayIST);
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
  const todayMs = new Date(`${todayIST}T00:00:00Z`).getTime();

  const expiryAlerts = allBatches
    .filter((b) => b.qty_remaining > 0 && b.expiry_date && b.expiry_date <= expiryCutoffStr)
    .sort((a, b) => (a.expiry_date || '').localeCompare(b.expiry_date || ''))
    .slice(0, 15)
    .map((b) => {
      const prod = productById.get(b.product_id);
      const expMs = new Date(`${b.expiry_date}T00:00:00Z`).getTime();
      const daysLeft = Math.ceil((expMs - todayMs) / 86400000);
      return {
        id: b.id,
        product_id: b.product_id,
        product_name: prod?.name || `Product #${b.product_id}`,
        unit: prod?.unit || 'Lit',
        batch_number: b.batch_number,
        expiry_date: b.expiry_date,
        qty_remaining: b.qty_remaining,
        days_left: daysLeft,
        is_expired: daysLeft < 0,
      };
    });

  const recentInvoices = [...invoices]
    .sort((a, b) => b.id - a.id)
    .slice(0, 8)
    .map((inv) => ({
      id: inv.id,
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date,
      buyer_name: inv.buyer_name,
      grand_total: inv.grand_total,
      status: inv.status,
      payment_status: inv.payment_status,
      created_by_name: inv.created_by_name,
    }));

  const recentTransactions = movementDocs
    .map((d) => ({
      id: Number(d.data.numericId),
      movement_type: String(d.data.movement_type || ''),
      quantity_change: round2(Number(d.data.quantity_change) || 0),
      reason: String(d.data.reason || ''),
      created_by_name: String(d.data.createdByName || ''),
      created_at: tsToIso(d.data.createdAt),
      product_name: String(d.data.productName || ''),
      unit: String(d.data.unit || ''),
    }))
    .sort((a, b) => b.id - a.id)
    .slice(0, 10);

  return {
    range: { period, startDate, endDate, fyLabel: fy.label },
    kpis: {
      totalInvoices: finalized.length,
      periodInvoices: inPeriod.length,
      periodSales,
      periodGst,
      currentMonthSales,
      financialYearSales,
      outstandingPayments,
      activeCustomers,
      activeProducts: activeProductsList.length,
    },
    salesTrend,
    lowStockAlerts: lowStockAlerts.slice(0, 12),
    expiryAlerts,
    recentInvoices,
    recentTransactions,
  };
}

// ============================================================================
// CUSTOMERS
// ============================================================================

async function handleGetCustomers(params: URLSearchParams) {
  const session = getSession();
  const search = String(params.get('search') || '').trim().toLowerCase();
  const includeInactive = params.get('includeInactive') === 'true';

  const [customerDocs, invoiceDocs] = await Promise.all([
    listMemberDocs('customers', session),
    listMemberDocs('invoices', session),
  ]);

  const statsByCustomer = new Map<
    number,
    { invoice_count: number; total_purchases: number; last_purchase_date: string | null }
  >();

  for (const d of invoiceDocs) {
    const inv = d.data;
    const custId = Number(inv.customer_id) || 0;
    if (inv.status === 'FINALIZED' && custId > 0) {
      const cur = statsByCustomer.get(custId) || {
        invoice_count: 0,
        total_purchases: 0,
        last_purchase_date: null,
      };
      cur.invoice_count += 1;
      cur.total_purchases = round2(cur.total_purchases + (Number(inv.grand_total) || 0));
      const dt = String(inv.invoice_date || '');
      if (!cur.last_purchase_date || dt > cur.last_purchase_date) {
        cur.last_purchase_date = dt;
      }
      statsByCustomer.set(custId, cur);
    }
  }

  let customers = customerDocs.map((d) => {
    const c = mapCustomerDoc(d.data);
    const st = statsByCustomer.get(c.id);
    return {
      ...c,
      invoice_count: st?.invoice_count || 0,
      total_purchases: st?.total_purchases || 0,
      last_purchase_date: st?.last_purchase_date || null,
    };
  });

  if (!includeInactive) {
    customers = customers.filter((c) => c.is_active === 1);
  }
  if (search) {
    customers = customers.filter(
      (c) =>
        c.name.toLowerCase().includes(search) ||
        c.gstin.toLowerCase().includes(search) ||
        c.mobile.toLowerCase().includes(search) ||
        c.city.toLowerCase().includes(search) ||
        c.contact_person.toLowerCase().includes(search)
    );
  }

  customers.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { customers };
}

async function handleGetCustomerById(id: number) {
  const session = getSession();
  const path = `workspaces/${WORKSPACE_ID}/customers/${id}`;
  let custSnap;
  try {
    custSnap = await getDoc(wsSubDoc('customers', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  if (!custSnap.exists()) {
    throw new ServiceError('Customer not found.', 404);
  }
  const customer = mapCustomerDoc(custSnap.data());

  const invoiceDocs = await listMemberDocs('invoices', session);
  const custInvoices = invoiceDocs
    .map((d) => mapInvoiceDoc(d.data, session.settings))
    .filter((i) => i.customer_id === id)
    .sort((a, b) => {
      if (b.invoice_date !== a.invoice_date) return b.invoice_date.localeCompare(a.invoice_date);
      return b.id - a.id;
    });

  const finalized = custInvoices.filter((i) => i.status === 'FINALIZED');
  const totalPurchases = round2(finalized.reduce((s, i) => s + i.grand_total, 0));
  const outstanding = round2(
    finalized.reduce((s, i) => s + Math.max(0, i.grand_total - i.amount_paid), 0)
  );
  const lastPurchaseDate = finalized.length > 0 ? finalized[0].invoice_date : null;

  const prodAgg = new Map<
    string,
    {
      product_name: string;
      hsn_code: string;
      unit: string;
      total_qty: number;
      total_value: number;
      last_bought_date: string;
      invoiceIds: Set<number>;
    }
  >();

  for (const inv of finalized) {
    for (const item of inv.items) {
      const key = `${item.product_name}||${item.hsn_code}||${item.unit}`;
      const cur = prodAgg.get(key) || {
        product_name: item.product_name,
        hsn_code: item.hsn_code,
        unit: item.unit,
        total_qty: 0,
        total_value: 0,
        last_bought_date: inv.invoice_date,
        invoiceIds: new Set<number>(),
      };
      cur.total_qty = round2(cur.total_qty + item.quantity);
      cur.total_value = round2(cur.total_value + item.final_amount);
      if (inv.invoice_date > cur.last_bought_date) cur.last_bought_date = inv.invoice_date;
      cur.invoiceIds.add(inv.id);
      prodAgg.set(key, cur);
    }
  }

  const purchasedProducts = Array.from(prodAgg.values())
    .map(({ invoiceIds, ...rest }) => ({
      ...rest,
      order_count: invoiceIds.size,
    }))
    .sort((a, b) => b.total_value - a.total_value);

  return {
    customer,
    summary: {
      total_invoices: finalized.length,
      total_purchases: totalPurchases,
      outstanding,
      last_purchase_date: lastPurchaseDate,
    },
    invoices: custInvoices.map((i) => ({
      id: i.id,
      invoice_number: i.invoice_number,
      invoice_date: i.invoice_date,
      total_taxable: i.total_taxable,
      total_gst: i.total_gst,
      grand_total: i.grand_total,
      status: i.status,
      payment_status: i.payment_status,
      amount_paid: i.amount_paid,
      created_by_name: i.created_by_name,
    })),
    purchasedProducts,
  };
}

async function handleCreateCustomer(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageCustomers');
  const b = body || {};
  const name = clamp(b.name, 160);
  if (!name) {
    throw new ServiceError('Customer / business name is required.', 400);
  }

  const numericId = generateNumericId();
  const billingAddress = clamp(b.billing_address, 400);
  const payload = {
    numericId,
    name,
    contact_person: clamp(b.contact_person, 120),
    billing_address: billingAddress,
    delivery_address: clamp(b.delivery_address || billingAddress, 400),
    city: clamp(b.city, 80),
    state: clampNonEmpty(b.state, 'Maharashtra', 80),
    pin_code: clamp(b.pin_code, 12),
    gstin: clamp(b.gstin, 20).toUpperCase(),
    pan: clamp(b.pan, 20).toUpperCase(),
    mobile: clamp(b.mobile, 30),
    email: clamp(b.email, 200),
    customer_type: clampNonEmpty(b.customer_type, 'Regular', 50),
    notes: clamp(b.notes, 500),
    payment_terms: clampNonEmpty(b.payment_terms, 'Immediate', 80),
    is_active: 1,
    memberEmails: session.memberEmails,
    createdByUid: session.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(wsSubDoc('customers', numericId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${WORKSPACE_ID}/customers/${numericId}`);
  }

  void appendAuditLog(session, 'CUSTOMER_CREATED', 'customer', numericId, { name });
  return { customer: mapCustomerDoc({ ...payload, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) };
}

async function handleUpdateCustomer(id: number, body: any) {
  const session = getSession();
  requirePerm(session, 'canManageCustomers');

  const ref = wsSubDoc('customers', id);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/customers/${id}`);
  }
  if (!snap.exists()) {
    throw new ServiceError('Customer not found.', 404);
  }

  const b = body || {};
  const name = clamp(b.name, 160);
  if (!name) {
    throw new ServiceError('Customer / business name is required.', 400);
  }

  const updateFields = {
    name,
    contact_person: clamp(b.contact_person, 120),
    billing_address: clamp(b.billing_address, 400),
    delivery_address: clamp(b.delivery_address, 400),
    city: clamp(b.city, 80),
    state: clampNonEmpty(b.state, 'Maharashtra', 80),
    pin_code: clamp(b.pin_code, 12),
    gstin: clamp(b.gstin, 20).toUpperCase(),
    pan: clamp(b.pan, 20).toUpperCase(),
    mobile: clamp(b.mobile, 30),
    email: clamp(b.email, 200),
    customer_type: clampNonEmpty(b.customer_type, 'Regular', 50),
    notes: clamp(b.notes, 500),
    payment_terms: clampNonEmpty(b.payment_terms, 'Immediate', 80),
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    updatedAt: serverTimestamp(),
  };

  try {
    await updateDoc(ref, updateFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/customers/${id}`);
  }

  void appendAuditLog(session, 'CUSTOMER_UPDATED', 'customer', id, { name });
  return {
    customer: mapCustomerDoc({
      ...snap.data(),
      ...updateFields,
      updatedAt: new Date().toISOString(),
    }),
  };
}

async function handleImportCustomers(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageCustomers');

  const rows = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length === 0) {
    throw new ServiceError('No customer rows provided for import.', 400);
  }

  const existingDocs = await listMemberDocs('customers', session);
  const existingNames = new Set(existingDocs.map((d) => String(d.data.name || '').trim().toLowerCase()));
  const existingGstins = new Set(
    existingDocs
      .map((d) => String(d.data.gstin || '').trim().toUpperCase())
      .filter((g) => g.length > 0)
  );

  const errors: Array<{ row: number; message: string }> = [];
  const seenInBatch = new Set<string>();
  const validRows: any[] = [];

  rows.forEach((r: any, idx: number) => {
    const rowNum = idx + 1;
    const name = clamp(r.name || r['Customer Name'], 160);
    const gstin = clamp(r.gstin || r.GSTIN, 20).toUpperCase();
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
    if (gstin) existingGstins.add(gstin);
    const billing = clamp(r.billing_address || r['Billing Address'] || r.address, 400);
    validRows.push({
      name,
      contact_person: clamp(r.contact_person || r['Contact Person'], 120),
      billing_address: billing,
      delivery_address: clamp(r.delivery_address || r['Delivery Address'] || billing, 400),
      city: clamp(r.city || r.City, 80),
      state: clampNonEmpty(r.state || r.State, 'Maharashtra', 80),
      pin_code: clamp(r.pin_code || r['PIN Code'], 12),
      gstin,
      pan: clamp(r.pan || r.PAN, 20).toUpperCase(),
      mobile: clamp(r.mobile || r.Mobile || r.Phone, 30),
      email: clamp(r.email || r.Email, 200),
      customer_type: clampNonEmpty(r.customer_type || r.Type, 'Regular', 50),
      payment_terms: clampNonEmpty(r.payment_terms || r['Payment Terms'], 'Immediate', 80),
      notes: clamp(r.notes || r.Notes, 500),
    });
  });

  if (errors.length > 0) {
    throw new ServiceError(
      `Import aborted: ${errors.length} row(s) have validation or duplicate errors. Fix them before committing.`,
      400,
      'IMPORT_VALIDATION_FAILED',
      { errors }
    );
  }

  // Commit in batches of 400
  for (let i = 0; i < validRows.length; i += 400) {
    const chunk = validRows.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const r of chunk) {
      const numericId = generateNumericId();
      batch.set(wsSubDoc('customers', numericId), {
        numericId,
        ...r,
        is_active: 1,
        memberEmails: session.memberEmails,
        createdByUid: session.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `workspaces/${WORKSPACE_ID}/customers`);
    }
  }

  void appendAuditLog(session, 'CUSTOMERS_IMPORTED', 'customer', 'bulk', { count: validRows.length });
  return { imported: validRows.length };
}

// ============================================================================
// PRODUCTS & INTERNAL BATCHES
// ============================================================================

async function syncCategoriesAndUnits(
  session: WorkspaceSession,
  newCategory?: string,
  newUnit?: string
): Promise<void> {
  let changed = false;
  const categories = [...session.categories];
  const units = [...session.units];

  if (
    newCategory &&
    categories.length < 50 &&
    !categories.some((c) => c.toLowerCase() === newCategory.toLowerCase())
  ) {
    categories.push(clamp(newCategory, 80));
    changed = true;
  }
  if (
    newUnit &&
    units.length < 50 &&
    !units.some((u) => u.toLowerCase() === newUnit.toLowerCase())
  ) {
    units.push(clamp(newUnit, 30));
    changed = true;
  }

  if (changed) {
    try {
      await updateDoc(wsDocRef(), {
        categories,
        units,
        updatedAt: serverTimestamp(),
      });
      session.categories = categories;
      session.units = units;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}`);
    }
  }
}

async function handleGetProductsMeta() {
  const session = getSession();
  const categories = [...session.categories]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((name, idx) => ({ id: idx + 1, name }));
  const units = [...session.units]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((name, idx) => ({ id: idx + 1, name }));
  return { categories, units };
}

async function handleAddUnit(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageProducts');
  const name = clamp(body?.name, 30);
  if (!name) throw new ServiceError('Unit name is required.', 400);
  await syncCategoriesAndUnits(session, undefined, name);
  const meta = await handleGetProductsMeta();
  return { units: meta.units };
}

async function handleAddCategory(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageProducts');
  const name = clamp(body?.name, 80);
  if (!name) throw new ServiceError('Category name is required.', 400);
  await syncCategoriesAndUnits(session, name, undefined);
  const meta = await handleGetProductsMeta();
  return { categories: meta.categories };
}

async function handleGetProducts(params: URLSearchParams) {
  const session = getSession();
  const search = String(params.get('search') || '').trim().toLowerCase();
  const category = String(params.get('category') || '').trim();
  const includeInactive = params.get('includeInactive') === 'true';
  const todayIST = getTodayIST();

  const [productDocs, batchDocs] = await Promise.all([
    listMemberDocs('products', session),
    listMemberDocs('batches', session),
  ]);

  const batchesByProduct = new Map<number, ProductBatch[]>();
  for (const d of batchDocs) {
    const b = mapBatchDoc(d.data, todayIST);
    const arr = batchesByProduct.get(b.product_id) || [];
    arr.push(b);
    batchesByProduct.set(b.product_id, arr);
  }

  let products: Product[] = productDocs.map((d) => {
    const p = mapProductDoc(d.data);
    const summary = computeProductStockSummary(batchesByProduct.get(p.id) || [], todayIST);
    return { ...p, ...summary };
  });

  if (!includeInactive) {
    products = products.filter((p) => p.is_active === 1);
  }
  if (search) {
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(search) ||
        p.hsn_code.toLowerCase().includes(search) ||
        p.description.toLowerCase().includes(search)
    );
  }
  if (category && category !== 'ALL') {
    products = products.filter((p) => p.category === category);
  }

  products.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { products };
}

async function handleGetProductById(id: number) {
  const session = getSession();
  const todayIST = getTodayIST();
  let prodSnap;
  try {
    prodSnap = await getDoc(wsSubDoc('products', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/products/${id}`);
  }
  if (!prodSnap.exists()) {
    throw new ServiceError('Product not found.', 404);
  }

  const baseProd = mapProductDoc(prodSnap.data());
  const [batchDocs, purchaseDocs, invoiceDocs, movementDocs] = await Promise.all([
    listMemberDocs('batches', session),
    listMemberDocs('purchases', session),
    listMemberDocs('invoices', session),
    listMemberDocs('stock_movements', session),
  ]);

  const prodBatches = sortBatchesFEFO(
    batchDocs.filter((d) => Number(d.data.productId) === id).map((d) => mapBatchDoc(d.data, todayIST))
  );
  const batchNumById = new Map<number, string>(prodBatches.map((b) => [b.id, b.batch_number]));
  const stockSummary = computeProductStockSummary(prodBatches, todayIST);

  const purchaseHistory: any[] = [];
  for (const d of purchaseDocs) {
    const pur = mapPurchaseDoc(d.data);
    for (const item of pur.items) {
      if (item.product_id === id) {
        purchaseHistory.push({
          ...item,
          purchase_id: pur.id,
          supplier_name: pur.supplier_name,
          supplier_invoice_number: pur.supplier_invoice_number,
          purchase_date: pur.purchase_date,
        });
      }
    }
  }
  purchaseHistory.sort((a, b) => {
    if (b.purchase_date !== a.purchase_date) return b.purchase_date.localeCompare(a.purchase_date);
    return b.purchase_id - a.purchase_id;
  });

  const salesHistory: any[] = [];
  for (const d of invoiceDocs) {
    const inv = mapInvoiceDoc(d.data, session.settings);
    if (inv.status !== 'FINALIZED') continue;
    for (const item of inv.items) {
      if (item.product_id === id) {
        salesHistory.push({
          ...item,
          invoice_id: inv.id,
          invoice_number: inv.invoice_number,
          invoice_date: inv.invoice_date,
          buyer_name: inv.buyer_name,
          status: inv.status,
        });
      }
    }
  }
  salesHistory.sort((a, b) => {
    if (b.invoice_date !== a.invoice_date) return b.invoice_date.localeCompare(a.invoice_date);
    return b.invoice_id - a.invoice_id;
  });

  const movements = movementDocs
    .filter((d) => Number(d.data.productId) === id)
    .map((d) => {
      const bId = Number(d.data.batchId) || 0;
      return {
        id: Number(d.data.numericId),
        product_id: id,
        batch_id: bId > 0 ? bId : null,
        batch_number: bId > 0 ? batchNumById.get(bId) || '' : '',
        movement_type: String(d.data.movement_type || ''),
        quantity_change: round2(Number(d.data.quantity_change) || 0),
        reference_type: String(d.data.reference_type || ''),
        reference_id: Number(d.data.reference_id) || null,
        reason: String(d.data.reason || ''),
        created_by_name: String(d.data.createdByName || ''),
        created_at: tsToIso(d.data.createdAt),
      };
    })
    .sort((a, b) => b.id - a.id)
    .slice(0, 40);

  return {
    product: { ...baseProd, ...stockSummary },
    batches: prodBatches,
    purchaseHistory: purchaseHistory.slice(0, 30),
    salesHistory: salesHistory.slice(0, 30),
    movements,
  };
}

async function handleCreateProduct(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageProducts');

  const b = body || {};
  const name = clamp(b.name, 180);
  if (!name) throw new ServiceError('Product name is required.', 400);

  const category = clampNonEmpty(b.category, 'Laboratory Chemicals', 80);
  const unit = clampNonEmpty(b.unit, 'Lit', 30);
  const gstRate = Number(b.gst_rate ?? 18);
  const sellingPrice = round2(Math.max(0, Number(b.selling_price ?? 0) || 0));
  const purchasePrice = round2(Math.max(0, Number(b.purchase_price ?? 0) || 0));
  const minThreshold = round2(Math.max(0, Number(b.min_stock_threshold ?? 5) || 0));
  const openingStock = round2(Math.max(0, Number(b.opening_stock ?? 0) || 0));

  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
    throw new ServiceError('GST percentage must be between 0 and 28.', 400);
  }

  await syncCategoriesAndUnits(session, category, unit);

  const productId = generateNumericId();
  const todayIST = getTodayIST();
  const productPayload = {
    numericId: productId,
    name,
    description: clamp(b.description, 400),
    category,
    hsn_code: clamp(b.hsn_code, 20),
    gst_rate: gstRate,
    unit,
    selling_price: sellingPrice,
    purchase_price: purchasePrice,
    min_stock_threshold: minThreshold,
    batch_tracking: b.batch_tracking === false || b.batch_tracking === 0 ? 0 : 1,
    expiry_tracking: b.expiry_tracking === false || b.expiry_tracking === 0 ? 0 : 1,
    is_active: 1,
    memberEmails: session.memberEmails,
    createdByUid: session.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);
  batch.set(wsSubDoc('products', productId), productPayload);

  const createdBatches: ProductBatch[] = [];
  if (openingStock > 0) {
    const batchId = generateNumericId();
    const expiryDate = clamp(b.opening_expiry_date, 20);
    const status = expiryDate && expiryDate < todayIST ? 'EXPIRED' : 'ACTIVE';
    const batchPayload = {
      numericId: batchId,
      productId,
      batch_number: clampNonEmpty(b.opening_batch_number, 'OPENING', 80),
      mfg_date: '',
      expiry_date: expiryDate,
      purchase_date: todayIST,
      qty_received: openingStock,
      qty_remaining: openingStock,
      purchase_price: purchasePrice,
      supplier_ref: 'Opening Stock',
      purchaseId: 0,
      status,
      memberEmails: session.memberEmails,
      createdByUid: session.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(wsSubDoc('batches', batchId), batchPayload);

    const movId = generateNumericId();
    batch.set(wsSubDoc('stock_movements', movId), {
      numericId: movId,
      productId,
      productName: name,
      unit,
      batchId,
      movement_type: 'OPENING_STOCK',
      quantity_change: openingStock,
      reference_type: 'OPENING_STOCK',
      reference_id: batchId,
      reason: 'Initial opening stock recorded on product creation',
      createdByUid: session.uid,
      createdByName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    createdBatches.push(mapBatchDoc(batchPayload, todayIST));
  }

  const audit = buildAuditLogPayload(session, 'PRODUCT_CREATED', 'product', productId, { name });
  batch.set(wsSubDoc('audit_logs', audit.docId), audit.data);

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${WORKSPACE_ID}/products/${productId}`);
  }

  const summary = computeProductStockSummary(createdBatches, todayIST);
  const nowIso = new Date().toISOString();
  return {
    product: {
      ...mapProductDoc({ ...productPayload, createdAt: nowIso, updatedAt: nowIso }),
      ...summary,
    },
  };
}

async function handleUpdateProduct(id: number, body: any) {
  const session = getSession();
  requirePerm(session, 'canManageProducts');

  const ref = wsSubDoc('products', id);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/products/${id}`);
  }
  if (!snap.exists()) {
    throw new ServiceError('Product not found.', 404);
  }

  const b = body || {};
  const name = clamp(b.name, 180);
  if (!name) throw new ServiceError('Product name is required.', 400);

  const category = clampNonEmpty(b.category, 'Laboratory Chemicals', 80);
  const unit = clampNonEmpty(b.unit, 'Lit', 30);
  const gstRate = Number(b.gst_rate ?? 18);
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
    throw new ServiceError('GST percentage must be between 0 and 28.', 400);
  }

  await syncCategoriesAndUnits(session, category, unit);

  const updateFields = {
    name,
    description: clamp(b.description, 400),
    category,
    hsn_code: clamp(b.hsn_code, 20),
    gst_rate: gstRate,
    unit,
    selling_price: round2(Math.max(0, Number(b.selling_price ?? 0) || 0)),
    purchase_price: round2(Math.max(0, Number(b.purchase_price ?? 0) || 0)),
    min_stock_threshold: round2(Math.max(0, Number(b.min_stock_threshold ?? 5) || 0)),
    batch_tracking: b.batch_tracking === false || b.batch_tracking === 0 ? 0 : 1,
    expiry_tracking: b.expiry_tracking === false || b.expiry_tracking === 0 ? 0 : 1,
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    updatedAt: serverTimestamp(),
  };

  try {
    await updateDoc(ref, updateFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/products/${id}`);
  }

  void appendAuditLog(session, 'PRODUCT_UPDATED', 'product', id, { name });

  const todayIST = getTodayIST();
  const batchDocs = await listMemberDocs('batches', session);
  const prodBatches = batchDocs
    .filter((d) => Number(d.data.productId) === id)
    .map((d) => mapBatchDoc(d.data, todayIST));
  const summary = computeProductStockSummary(prodBatches, todayIST);

  return {
    product: {
      ...mapProductDoc({ ...snap.data(), ...updateFields, updatedAt: new Date().toISOString() }),
      ...summary,
    },
  };
}

async function handleAdjustStock(productId: number, body: any) {
  const session = getSession();
  requirePerm(session, 'canAdjustStock');

  const b = body || {};
  const change = round2(Number(b.quantity_change) || 0);
  const reason = clamp(b.reason, 300);
  const targetBatchId = b.batch_id ? Number(b.batch_id) : null;

  if (change === 0) {
    throw new ServiceError('Adjustment quantity cannot be zero.', 400);
  }
  if (reason.length < 3) {
    throw new ServiceError('Please provide a clear reason for this stock adjustment.', 400);
  }

  const todayIST = getTodayIST();
  let prodSnap;
  try {
    prodSnap = await getDoc(wsSubDoc('products', productId));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/products/${productId}`);
  }
  if (!prodSnap.exists()) {
    throw new ServiceError('Product not found.', 404);
  }
  const prod = mapProductDoc(prodSnap.data());

  const allBatchDocs = await listMemberDocs('batches', session);
  const prodBatches = sortBatchesFEFO(
    allBatchDocs
      .filter((d) => Number(d.data.productId) === productId)
      .map((d) => mapBatchDoc(d.data, todayIST))
  );

  const wb = writeBatch(db);

  if (targetBatchId) {
    const batchObj = prodBatches.find((x) => x.id === targetBatchId);
    if (!batchObj) {
      throw new ServiceError('Selected batch not found for this product.', 404);
    }
    const nextQty = round2(batchObj.qty_remaining + change);
    if (nextQty < 0) {
      throw new ServiceError(
        `Adjustment would make batch ${batchObj.batch_number} stock negative (current: ${batchObj.qty_remaining}).`,
        400
      );
    }
    const isExpired = Boolean(batchObj.expiry_date && batchObj.expiry_date < todayIST);
    const nextStatus = nextQty <= 0 ? 'EXHAUSTED' : isExpired ? 'EXPIRED' : 'ACTIVE';

    wb.update(wsSubDoc('batches', batchObj.id), {
      qty_remaining: nextQty,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    const movId = generateNumericId();
    wb.set(wsSubDoc('stock_movements', movId), {
      numericId: movId,
      productId,
      productName: prod.name,
      unit: prod.unit,
      batchId: batchObj.id,
      movement_type: 'ADJUSTMENT',
      quantity_change: change,
      reference_type: 'MANUAL_ADJUSTMENT',
      reference_id: batchObj.id,
      reason,
      createdByUid: session.uid,
      createdByName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else if (change > 0) {
    const batchId = generateNumericId();
    const expiryDate = clamp(b.expiry_date, 20);
    const status = expiryDate && expiryDate < todayIST ? 'EXPIRED' : 'ACTIVE';
    wb.set(wsSubDoc('batches', batchId), {
      numericId: batchId,
      productId,
      batch_number: clampNonEmpty(b.batch_number, `ADJ-${todayIST.replace(/-/g, '')}`, 80),
      mfg_date: '',
      expiry_date: expiryDate,
      purchase_date: todayIST,
      qty_received: change,
      qty_remaining: change,
      purchase_price: round2(
        Math.max(0, b.purchase_price !== undefined ? Number(b.purchase_price) : prod.purchase_price)
      ),
      supplier_ref: 'Stock Adjustment',
      purchaseId: 0,
      status,
      memberEmails: session.memberEmails,
      createdByUid: session.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const movId = generateNumericId();
    wb.set(wsSubDoc('stock_movements', movId), {
      numericId: movId,
      productId,
      productName: prod.name,
      unit: prod.unit,
      batchId,
      movement_type: 'OPENING_STOCK',
      quantity_change: change,
      reference_type: 'OPENING_STOCK',
      reference_id: batchId,
      reason,
      createdByUid: session.uid,
      createdByName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    const needed = Math.abs(change);
    const summary = computeProductStockSummary(prodBatches, todayIST);
    if (summary.available_stock + 1e-6 < needed) {
      throw new ServiceError(
        `Cannot deduct ${needed}; only ${summary.available_stock} non-expired units available.`,
        400
      );
    }

    const activeBatches = prodBatches.filter(
      (x) => x.qty_remaining > 0 && x.status === 'ACTIVE' && (!x.expiry_date || x.expiry_date >= todayIST)
    );
    let rem = needed;
    for (const batchObj of activeBatches) {
      if (rem <= 1e-6) break;
      const take = round2(Math.min(batchObj.qty_remaining, rem));
      const nextQty = round2(Math.max(0, batchObj.qty_remaining - take));
      wb.update(wsSubDoc('batches', batchObj.id), {
        qty_remaining: nextQty,
        status: nextQty <= 1e-6 ? 'EXHAUSTED' : 'ACTIVE',
        updatedAt: serverTimestamp(),
      });
      const movId = generateNumericId();
      wb.set(wsSubDoc('stock_movements', movId), {
        numericId: movId,
        productId,
        productName: prod.name,
        unit: prod.unit,
        batchId: batchObj.id,
        movement_type: 'ADJUSTMENT',
        quantity_change: -take,
        reference_type: 'MANUAL_ADJUSTMENT',
        reference_id: batchObj.id,
        reason,
        createdByUid: session.uid,
        createdByName: clampNonEmpty(session.user.name, 'User', 120),
        memberEmails: session.memberEmails,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      rem = round2(rem - take);
    }
  }

  const audit = buildAuditLogPayload(session, 'STOCK_ADJUSTMENT', 'product', productId, {
    batchId: targetBatchId,
    quantityChange: change,
    reason,
  });
  wb.set(wsSubDoc('audit_logs', audit.docId), audit.data);

  try {
    await wb.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `workspaces/${WORKSPACE_ID}/batches`);
  }

  const freshDetails = await handleGetProductById(productId);
  return { product: freshDetails.product, batches: freshDetails.batches };
}

async function handleImportProducts(body: any) {
  const session = getSession();
  requirePerm(session, 'canManageProducts');

  const rows = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length === 0) {
    throw new ServiceError('No product rows provided for import.', 400);
  }

  const existingDocs = await listMemberDocs('products', session);
  const existingNames = new Set(existingDocs.map((d) => String(d.data.name || '').trim().toLowerCase()));
  const seen = new Set<string>();
  const errors: Array<{ row: number; message: string }> = [];
  const validRows: any[] = [];

  rows.forEach((r: any, idx: number) => {
    const rowNum = idx + 1;
    const name = clamp(r.name || r['Product Name'], 180);
    const hsn = clamp(r.hsn_code || r['HSN Code'] || r.HSN, 20);
    const gst = Number(r.gst_rate ?? r['GST %'] ?? r.GST ?? 18);
    const selling = Number(r.selling_price ?? r['Selling Price'] ?? 0);
    const purchase = Number(r.purchase_price ?? r['Purchase Price'] ?? 0);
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
    if (!Number.isFinite(openingStock) || openingStock < 0) {
      errors.push({ row: rowNum, message: `Opening stock cannot be negative for "${name}".` });
      return;
    }

    seen.add(name.toLowerCase());
    validRows.push({
      name,
      description: clamp(r.description || r.Description, 400),
      category: clampNonEmpty(r.category || r.Category, 'Laboratory Chemicals', 80),
      hsn_code: hsn,
      gst_rate: gst,
      unit: clampNonEmpty(r.unit || r.Unit, 'Lit', 30),
      selling_price: round2(selling),
      purchase_price: round2(Number.isFinite(purchase) && purchase >= 0 ? purchase : 0),
      min_stock_threshold: round2(Math.max(0, Number(r.min_stock_threshold ?? r['Min Stock'] ?? 5) || 5)),
      opening_stock: round2(openingStock),
      batch_number: clampNonEmpty(r.batch_number || r['Batch Number'], 'OPENING', 80),
      expiry_date: clamp(r.expiry_date || r['Expiry Date'], 20),
    });
  });

  if (errors.length > 0) {
    throw new ServiceError(
      `Import aborted: ${errors.length} row(s) have validation or duplicate errors.`,
      400,
      'IMPORT_VALIDATION_FAILED',
      { errors }
    );
  }

  const todayIST = getTodayIST();

  // Ensure any new categories/units are added to workspace metadata
  let metaChanged = false;
  const categories = [...session.categories];
  const units = [...session.units];
  for (const r of validRows) {
    if (categories.length < 50 && !categories.some((c) => c.toLowerCase() === r.category.toLowerCase())) {
      categories.push(r.category);
      metaChanged = true;
    }
    if (units.length < 50 && !units.some((u) => u.toLowerCase() === r.unit.toLowerCase())) {
      units.push(r.unit);
      metaChanged = true;
    }
  }
  if (metaChanged) {
    await updateDoc(wsDocRef(), { categories, units, updatedAt: serverTimestamp() });
    session.categories = categories;
    session.units = units;
  }

  // Up to 3 writes per row -> chunk by 120 rows (360 ops < 500 Firestore batch limit)
  for (let i = 0; i < validRows.length; i += 120) {
    const chunk = validRows.slice(i, i + 120);
    const wb = writeBatch(db);
    for (const r of chunk) {
      const productId = generateNumericId();
      wb.set(wsSubDoc('products', productId), {
        numericId: productId,
        name: r.name,
        description: r.description,
        category: r.category,
        hsn_code: r.hsn_code,
        gst_rate: r.gst_rate,
        unit: r.unit,
        selling_price: r.selling_price,
        purchase_price: r.purchase_price,
        min_stock_threshold: r.min_stock_threshold,
        batch_tracking: 1,
        expiry_tracking: 1,
        is_active: 1,
        memberEmails: session.memberEmails,
        createdByUid: session.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (r.opening_stock > 0) {
        const batchId = generateNumericId();
        const status = r.expiry_date && r.expiry_date < todayIST ? 'EXPIRED' : 'ACTIVE';
        wb.set(wsSubDoc('batches', batchId), {
          numericId: batchId,
          productId,
          batch_number: r.batch_number,
          mfg_date: '',
          expiry_date: r.expiry_date,
          purchase_date: todayIST,
          qty_received: r.opening_stock,
          qty_remaining: r.opening_stock,
          purchase_price: r.purchase_price,
          supplier_ref: 'CSV/Excel Import',
          purchaseId: 0,
          status,
          memberEmails: session.memberEmails,
          createdByUid: session.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const movId = generateNumericId();
        wb.set(wsSubDoc('stock_movements', movId), {
          numericId: movId,
          productId,
          productName: r.name,
          unit: r.unit,
          batchId,
          movement_type: 'OPENING_STOCK',
          quantity_change: r.opening_stock,
          reference_type: 'OPENING_STOCK',
          reference_id: batchId,
          reason: 'Opening stock imported via Excel/CSV',
          createdByUid: session.uid,
          createdByName: clampNonEmpty(session.user.name, 'User', 120),
          memberEmails: session.memberEmails,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    try {
      await wb.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `workspaces/${WORKSPACE_ID}/products`);
    }
  }

  void appendAuditLog(session, 'PRODUCTS_IMPORTED', 'product', 'bulk', { count: validRows.length });
  return { imported: validRows.length };
}

// ============================================================================
// PURCHASES / STOCK-IN
// ============================================================================

async function handleGetPurchases(params: URLSearchParams) {
  const session = getSession();
  const search = String(params.get('search') || '').trim().toLowerCase();

  const docs = await listMemberDocs('purchases', session);
  const allPurchases = docs.map((d) => mapPurchaseDoc(d.data));

  const supplierNames = Array.from(
    new Set(allPurchases.map((p) => p.supplier_name.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const suppliers = supplierNames.map((name, idx) => ({ id: idx + 1, name }));

  let purchases = allPurchases;
  if (search) {
    purchases = purchases.filter(
      (p) =>
        p.supplier_name.toLowerCase().includes(search) ||
        p.supplier_invoice_number.toLowerCase().includes(search)
    );
  }

  purchases.sort((a, b) => {
    if (b.purchase_date !== a.purchase_date) return b.purchase_date.localeCompare(a.purchase_date);
    return b.id - a.id;
  });

  return { purchases: purchases.slice(0, 100), suppliers };
}

async function handleCreatePurchase(body: any) {
  const session = getSession();
  requirePerm(session, 'canRecordPurchases');

  const b = body || {};
  const supplierName = clamp(b.supplier_name, 160);
  const supplierInvoiceNumber = clamp(b.supplier_invoice_number, 80);
  const purchaseDate = clampNonEmpty(b.purchase_date, getTodayIST(), 20);
  const items = Array.isArray(b.items) ? b.items : [];

  if (!supplierName) throw new ServiceError('Supplier name is required.', 400);
  if (!supplierInvoiceNumber) throw new ServiceError('Supplier invoice number is required.', 400);
  if (items.length === 0) throw new ServiceError('Add at least one product to record stock-in.', 400);
  if (items.length > 50) throw new ServiceError('Maximum 50 line items per purchase entry.', 400);

  const [existingPurchases, productDocs] = await Promise.all([
    listMemberDocs('purchases', session),
    listMemberDocs('products', session),
  ]);

  const dup = existingPurchases.find(
    (d) =>
      String(d.data.supplier_name || '').trim().toLowerCase() === supplierName.toLowerCase() &&
      String(d.data.supplier_invoice_number || '').trim().toLowerCase() ===
        supplierInvoiceNumber.toLowerCase()
  );
  if (dup) {
    throw new ServiceError(
      `Duplicate purchase entry: Supplier "${supplierName}" with invoice "${supplierInvoiceNumber}" has already been recorded.`,
      409
    );
  }

  const productById = new Map<number, ReturnType<typeof mapProductDoc>>();
  for (const d of productDocs) {
    const p = mapProductDoc(d.data);
    productById.set(p.id, p);
  }

  let totalTaxable = 0;
  let totalGst = 0;
  let totalAmount = 0;
  const preparedItems: any[] = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const productId = Number(it.product_id);
    const prod = productById.get(productId);
    if (!prod) {
      throw new ServiceError(`Line #${i + 1}: Selected product not found.`, 400);
    }
    const qty = round2(Number(it.quantity) || 0);
    const rate = round2(Number(it.purchase_rate) || 0);
    const gstRate = Number(it.gst_rate ?? prod.gst_rate ?? 18);
    if (qty <= 0) {
      throw new ServiceError(`Line #${i + 1} (${prod.name}): Quantity must be greater than 0.`, 400);
    }
    if (rate < 0) {
      throw new ServiceError(`Line #${i + 1} (${prod.name}): Purchase rate cannot be negative.`, 400);
    }

    const lineTaxable = round2(qty * rate);
    const lineGst = round2((lineTaxable * gstRate) / 100);
    const lineTotal = round2(lineTaxable + lineGst);

    totalTaxable = round2(totalTaxable + lineTaxable);
    totalGst = round2(totalGst + lineGst);
    totalAmount = round2(totalAmount + lineTotal);

    preparedItems.push({
      id: i + 1,
      product_id: productId,
      product_name: prod.name,
      unit: prod.unit,
      hsn_code: clamp(it.hsn_code || prod.hsn_code, 20),
      quantity: qty,
      purchase_rate: rate,
      gst_rate: gstRate,
      gst_amount: lineGst,
      total_amount: lineTotal,
      batch_number: clampNonEmpty(it.batch_number, `B-${purchaseDate.replace(/-/g, '')}-${i + 1}`, 80),
      mfg_date: clamp(it.mfg_date, 20),
      expiry_date: clamp(it.expiry_date, 20),
    });
  }

  const purchaseId = generateNumericId();
  const todayIST = getTodayIST();
  const purchasePayload = {
    numericId: purchaseId,
    supplier_name: supplierName,
    supplier_invoice_number: supplierInvoiceNumber,
    purchase_date: purchaseDate,
    total_taxable: totalTaxable,
    total_gst: totalGst,
    total_amount: totalAmount,
    notes: clamp(b.notes, 500),
    items: preparedItems.map(({ unit: _u, ...rest }) => rest),
    createdByUid: session.uid,
    createdByName: clampNonEmpty(session.user.name, 'User', 120),
    memberEmails: session.memberEmails,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const wb = writeBatch(db);
  wb.set(wsSubDoc('purchases', purchaseId), purchasePayload);

  for (const item of preparedItems) {
    const batchId = generateNumericId();
    const status = item.expiry_date && item.expiry_date < todayIST ? 'EXPIRED' : 'ACTIVE';
    wb.set(wsSubDoc('batches', batchId), {
      numericId: batchId,
      productId: item.product_id,
      batch_number: item.batch_number,
      mfg_date: item.mfg_date,
      expiry_date: item.expiry_date,
      purchase_date: purchaseDate,
      qty_received: item.quantity,
      qty_remaining: item.quantity,
      purchase_price: item.purchase_rate,
      supplier_ref: clamp(`${supplierName} (#${supplierInvoiceNumber})`, 160),
      purchaseId,
      status,
      memberEmails: session.memberEmails,
      createdByUid: session.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const movId = generateNumericId();
    wb.set(wsSubDoc('stock_movements', movId), {
      numericId: movId,
      productId: item.product_id,
      productName: item.product_name,
      unit: item.unit,
      batchId,
      movement_type: 'PURCHASE',
      quantity_change: item.quantity,
      reference_type: 'PURCHASE',
      reference_id: purchaseId,
      reason: clamp(`Purchase stock-in from ${supplierName} Inv #${supplierInvoiceNumber}`, 300),
      createdByUid: session.uid,
      createdByName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    wb.update(wsSubDoc('products', item.product_id), {
      purchase_price: item.purchase_rate,
      updatedAt: serverTimestamp(),
    });
  }

  const audit = buildAuditLogPayload(session, 'PURCHASE_RECORDED', 'purchase', purchaseId, {
    supplier_name: supplierName,
    supplier_invoice_number: supplierInvoiceNumber,
    total_amount: totalAmount,
  });
  wb.set(wsSubDoc('audit_logs', audit.docId), audit.data);

  try {
    await wb.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${WORKSPACE_ID}/purchases/${purchaseId}`);
  }

  const nowIso = new Date().toISOString();
  return { purchase: mapPurchaseDoc({ ...purchasePayload, createdAt: nowIso, updatedAt: nowIso }) };
}

// ============================================================================
// INVOICES
// ============================================================================

async function getNextAutomaticInvoiceNumber(session: WorkspaceSession): Promise<number> {
  const startNum = Math.max(1, Number(session.settings.starting_invoice_number) || 1);
  const regDocs = await listMemberDocs('invoice_numbers', session);
  let maxNum = 0;
  for (const d of regDocs) {
    const n = Number(d.data.invoice_number) || 0;
    if (n > maxNum) maxNum = n;
  }
  return maxNum === 0 ? startNum : Math.max(startNum, maxNum + 1);
}

async function enforceCatalogFields(
  session: WorkspaceSession,
  items: InvoiceItemInput[]
): Promise<{ lockedItems: InvoiceItemInput[]; productById: Map<number, ReturnType<typeof mapProductDoc>> }> {
  const productDocs = await listMemberDocs('products', session);
  const productById = new Map<number, ReturnType<typeof mapProductDoc>>();
  for (const d of productDocs) {
    const p = mapProductDoc(d.data);
    productById.set(p.id, p);
  }

  const lockedItems = items.map((item) => {
    if (!item.product_id) return item;
    const prod = productById.get(Number(item.product_id));
    if (!prod) return item;
    return {
      ...item,
      hsn_code: prod.hsn_code || '',
      gst_rate: Number(prod.gst_rate) || 0,
      rate: Number(prod.selling_price) || 0,
    };
  });

  return { lockedItems, productById };
}

function validateInvoicePayload(payload: any, items: InvoiceItemInput[], isFinalizing: boolean): void {
  if (!payload?.buyer_name || !String(payload.buyer_name).trim()) {
    throw new ServiceError('Customer / Buyer name is required.', 400);
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new ServiceError('At least one product line item is required.', 400);
  }
  if (items.length > 50) {
    throw new ServiceError('Maximum 50 line items allowed per invoice.', 400);
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item.product_name || !String(item.product_name).trim()) {
      throw new ServiceError(`Line item #${i + 1}: Product name is required.`, 400);
    }
    if (isFinalizing && (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)) {
      throw new ServiceError(
        `Line item #${i + 1} (${item.product_name}): Quantity must be greater than 0.`,
        400
      );
    }
    if (!Number.isFinite(Number(item.rate)) || Number(item.rate) < 0) {
      throw new ServiceError(`Line item #${i + 1} (${item.product_name}): Rate cannot be negative.`, 400);
    }
  }
}

async function handleGetNextInvoiceNumber() {
  const session = getSession();
  const next = await getNextAutomaticInvoiceNumber(session);
  return {
    next_invoice_number: next,
    today_ist: getTodayIST(),
  };
}

async function handleGetInvoices(params: URLSearchParams) {
  const session = getSession();
  const search = String(params.get('search') || '').trim().toLowerCase();
  const status = String(params.get('status') || 'ALL').trim();
  const startDate = String(params.get('startDate') || '').trim();
  const endDate = String(params.get('endDate') || '').trim();
  const minAmount =
    params.get('minAmount') !== null && params.get('minAmount') !== ''
      ? Number(params.get('minAmount'))
      : null;
  const maxAmount =
    params.get('maxAmount') !== null && params.get('maxAmount') !== ''
      ? Number(params.get('maxAmount'))
      : null;

  const docs = await listMemberDocs('invoices', session);
  let invoices = docs.map((d) => mapInvoiceDoc(d.data, session.settings));

  if (search) {
    invoices = invoices.filter(
      (i) =>
        (i.invoice_number !== null && String(i.invoice_number).includes(search)) ||
        i.buyer_name.toLowerCase().includes(search) ||
        i.buyer_gstin.toLowerCase().includes(search)
    );
  }
  if (status && status !== 'ALL') {
    invoices = invoices.filter((i) => i.status === status);
  }
  if (startDate) {
    invoices = invoices.filter((i) => i.invoice_date >= startDate);
  }
  if (endDate) {
    invoices = invoices.filter((i) => i.invoice_date <= endDate);
  }
  if (minAmount !== null && Number.isFinite(minAmount)) {
    invoices = invoices.filter((i) => i.grand_total >= minAmount);
  }
  if (maxAmount !== null && Number.isFinite(maxAmount)) {
    invoices = invoices.filter((i) => i.grand_total <= maxAmount);
  }

  invoices.sort((a, b) => {
    const aNum = a.invoice_number ?? 999999999;
    const bNum = b.invoice_number ?? 999999999;
    if (bNum !== aNum) return bNum - aNum;
    return b.id - a.id;
  });

  return { invoices };
}

export async function getInvoiceForPdf(invoiceId: number): Promise<InvoiceRecord> {
  const session = getSession();
  let snap;
  try {
    snap = await getDoc(wsSubDoc('invoices', invoiceId));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }
  if (!snap.exists()) {
    throw new ServiceError('Invoice not found.', 404);
  }
  return mapInvoiceDoc(snap.data(), session.settings);
}

async function handleSaveDraft(payload: any) {
  const session = getSession();
  const rawItems: InvoiceItemInput[] = Array.isArray(payload?.items) ? payload.items : [];
  const { lockedItems } = await enforceCatalogFields(session, rawItems);
  validateInvoicePayload(payload, lockedItems, false);

  const settings = session.settings;
  const invoiceDate = clampNonEmpty(payload.invoice_date, getTodayIST(), 20);
  const buyerState = clampNonEmpty(payload.buyer_state, settings.state, 80);
  const taxType = determineTaxType(settings.state, buyerState, payload.buyer_gstin, settings.gstin);
  const calc = calculateInvoiceTotals(lockedItems, taxType);

  const commonFields = {
    invoice_date: invoiceDate,
    customer_id: Number(payload.customer_id) > 0 ? Number(payload.customer_id) : 0,
    buyer_name: clamp(payload.buyer_name, 180),
    buyer_address: clamp(payload.buyer_address, 400),
    buyer_city: clamp(payload.buyer_city, 80),
    buyer_state: buyerState,
    buyer_pin: clamp(payload.buyer_pin, 12),
    buyer_gstin: clamp(payload.buyer_gstin, 20).toUpperCase(),
    buyer_pan: clamp(payload.buyer_pan, 20).toUpperCase(),
    buyer_phone: clamp(payload.buyer_phone, 30),
    order_no: clamp(payload.order_no, 80),
    order_date: clamp(payload.order_date, 20),
    delivery_challan_no: clamp(payload.delivery_challan_no, 80),
    delivery_challan_date: clamp(payload.delivery_challan_date, 20),
    supplier_snapshot: { ...settings },
    tax_type: taxType,
    total_taxable: calc.total_taxable,
    total_cgst: calc.total_cgst,
    total_sgst: calc.total_sgst,
    total_igst: calc.total_igst,
    total_gst: calc.total_gst,
    grand_total: calc.grand_total,
    amount_in_words: clamp(calc.amount_in_words, 300),
    cgst_in_words: clamp(calc.cgst_in_words, 300),
    sgst_in_words: clamp(calc.sgst_in_words, 300),
    igst_in_words: clamp(calc.igst_in_words, 300),
    notes: clamp(payload.notes, 500),
    items: calc.items,
  };

  const existingId = payload.id ? Number(payload.id) : null;
  if (existingId) {
    const ref = wsSubDoc('invoices', existingId);
    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/invoices/${existingId}`);
    }
    if (!snap.exists()) throw new ServiceError('Draft invoice not found.', 404);
    const existing = snap.data();
    if (existing.status !== 'DRAFT') {
      throw new ServiceError('Finalized or cancelled invoices cannot be edited directly.', 409);
    }
    if (session.user.role !== 'ADMIN' && existing.createdByUid !== session.uid) {
      throw new ServiceError('You cannot overwrite another employee’s draft invoice.', 403);
    }

    try {
      await updateDoc(ref, {
        ...commonFields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/invoices/${existingId}`);
    }

    return {
      invoice: mapInvoiceDoc(
        { ...existing, ...commonFields, updatedAt: new Date().toISOString() },
        settings
      ),
    };
  }

  const numericId = generateNumericId();
  const newDoc = {
    numericId,
    invoice_number: 0,
    status: 'DRAFT',
    payment_status: 'UNPAID',
    amount_paid: 0,
    ...commonFields,
    cancel_reason: '',
    cancelled_at: '',
    finalized_at: '',
    allocations: [],
    createdByUid: session.uid,
    createdByName: clampNonEmpty(session.user.name, 'User', 120),
    memberEmails: session.memberEmails,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(wsSubDoc('invoices', numericId), newDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${WORKSPACE_ID}/invoices/${numericId}`);
  }

  const nowIso = new Date().toISOString();
  return {
    invoice: mapInvoiceDoc({ ...newDoc, createdAt: nowIso, updatedAt: nowIso }, settings),
  };
}

async function handleFinalizeInvoice(payload: any) {
  const session = getSession();
  const rawItems: InvoiceItemInput[] = Array.isArray(payload?.items) ? payload.items : [];
  const { lockedItems, productById } = await enforceCatalogFields(session, rawItems);
  validateInvoicePayload(payload, lockedItems, true);

  const settings = session.settings;
  const invoiceDate = clampNonEmpty(payload.invoice_date, getTodayIST(), 20);
  const buyerState = clampNonEmpty(payload.buyer_state, settings.state, 80);
  const taxType = determineTaxType(settings.state, buyerState, payload.buyer_gstin, settings.gstin);
  const calc = calculateInvoiceTotals(lockedItems, taxType);
  const todayIST = getTodayIST();

  const manualRequested =
    payload.invoice_number !== undefined &&
    payload.invoice_number !== null &&
    String(payload.invoice_number).trim() !== '';

  const nextAutoNum = await getNextAutomaticInvoiceNumber(session);
  let targetInvoiceNumber = nextAutoNum;

  if (manualRequested) {
    const parsedNum = Number(payload.invoice_number);
    if (!Number.isInteger(parsedNum) || parsedNum < 1) {
      throw new ServiceError('Invoice number must be a positive whole number.', 400);
    }
    if (
      parsedNum !== nextAutoNum &&
      session.user.role !== 'ADMIN' &&
      !session.user.permissions.canEditInvoiceNumber
    ) {
      throw new ServiceError('You do not have permission to assign a manual invoice number.', 403);
    }
    targetInvoiceNumber = parsedNum;
  }

  // Load candidate batches for all linked products so we can validate/lock them inside transaction or batch
  const linkedProductIds = Array.from(
    new Set(calc.items.filter((i) => i.product_id).map((i) => Number(i.product_id)))
  );
  const allBatchDocs = linkedProductIds.length > 0 ? await listMemberDocs('batches', session) : [];
  const candidateBatchIdsByProduct = new Map<number, number[]>();
  for (const pid of linkedProductIds) {
    const pBatches = sortBatchesFEFO(
      allBatchDocs
        .filter((d) => Number(d.data.productId) === pid && Number(d.data.qty_remaining) > 0)
        .map((d) => mapBatchDoc(d.data, todayIST))
    );
    candidateBatchIdsByProduct.set(
      pid,
      pBatches.map((b) => b.id)
    );
  }

  const existingDraftId = payload.id ? Number(payload.id) : null;
  const invoiceNumericId = existingDraftId || generateNumericId();
  const invoiceDocId = String(invoiceNumericId);
  const nowIso = new Date().toISOString();

  const buildFinalizedFields = (allocations: any[]) => ({
    invoice_number: targetInvoiceNumber,
    invoice_date: invoiceDate,
    status: 'FINALIZED',
    customer_id: Number(payload.customer_id) > 0 ? Number(payload.customer_id) : 0,
    buyer_name: clamp(payload.buyer_name, 180),
    buyer_address: clamp(payload.buyer_address, 400),
    buyer_city: clamp(payload.buyer_city, 80),
    buyer_state: buyerState,
    buyer_pin: clamp(payload.buyer_pin, 12),
    buyer_gstin: clamp(payload.buyer_gstin, 20).toUpperCase(),
    buyer_pan: clamp(payload.buyer_pan, 20).toUpperCase(),
    buyer_phone: clamp(payload.buyer_phone, 30),
    order_no: clamp(payload.order_no, 80),
    order_date: clamp(payload.order_date, 20),
    delivery_challan_no: clamp(payload.delivery_challan_no, 80),
    delivery_challan_date: clamp(payload.delivery_challan_date, 20),
    supplier_snapshot: { ...settings },
    tax_type: taxType,
    total_taxable: calc.total_taxable,
    total_cgst: calc.total_cgst,
    total_sgst: calc.total_sgst,
    total_igst: calc.total_igst,
    total_gst: calc.total_gst,
    grand_total: calc.grand_total,
    amount_in_words: clamp(calc.amount_in_words, 300),
    cgst_in_words: clamp(calc.cgst_in_words, 300),
    sgst_in_words: clamp(calc.sgst_in_words, 300),
    igst_in_words: clamp(calc.igst_in_words, 300),
    notes: clamp(payload.notes, 500),
    finalized_at: nowIso,
    items: calc.items,
    allocations,
  });

  // Helper that computes FEFO allocations given freshly read batch states
  const computeFEFOPlan = (batchStateMap: Map<number, ProductBatch>) => {
    const workingQty = new Map<number, number>();
    batchStateMap.forEach((b, bid) => workingQty.set(bid, b.qty_remaining));

    const allocations: Array<{
      product_id: number;
      batch_id: number;
      batch_number: string;
      quantity_allocated: number;
      unit: string;
      product_name: string;
    }> = [];

    for (const item of calc.items) {
      if (!item.product_id) continue;
      const pid = Number(item.product_id);
      const prod = productById.get(pid);
      const needed = round2(item.quantity);

      const candidateIds = candidateBatchIdsByProduct.get(pid) || [];
      const activeBatches: ProductBatch[] = [];
      let expiredQty = 0;

      for (const bid of candidateIds) {
        const b = batchStateMap.get(bid);
        if (!b) continue;
        const curQty = workingQty.get(bid) ?? 0;
        if (curQty <= 1e-6) continue;
        const isExpired = Boolean(b.expiry_date && b.expiry_date < todayIST);
        if (isExpired || b.status === 'EXPIRED') {
          expiredQty += curQty;
        } else if (b.status === 'ACTIVE') {
          activeBatches.push(b);
        }
      }

      const totalAvailable = round2(
        activeBatches.reduce((sum, b) => sum + (workingQty.get(b.id) ?? 0), 0)
      );

      if (totalAvailable + 1e-6 < needed) {
        const expiredNote =
          expiredQty > 0
            ? ` (${round2(expiredQty)} unit(s) exist in expired batches and cannot be allocated)`
            : '';
        throw new ServiceError(
          `Insufficient non-expired stock for "${item.product_name}". Requested: ${needed}, Available: ${totalAvailable}${expiredNote}.`,
          400,
          'INSUFFICIENT_STOCK'
        );
      }

      let rem = needed;
      for (const b of activeBatches) {
        if (rem <= 1e-6) break;
        const avail = workingQty.get(b.id) ?? 0;
        if (avail <= 1e-6) continue;
        const take = round2(Math.min(avail, rem));
        workingQty.set(b.id, round2(Math.max(0, avail - take)));
        allocations.push({
          product_id: pid,
          batch_id: b.id,
          batch_number: b.batch_number,
          quantity_allocated: take,
          unit: prod?.unit || item.unit || 'Lit',
          product_name: prod?.name || item.product_name,
        });
        rem = round2(rem - take);
      }
    }

    const updatedBatches: Array<{ id: number; qty_remaining: number; status: 'ACTIVE' | 'EXHAUSTED' }> = [];
    batchStateMap.forEach((orig, bid) => {
      const next = workingQty.get(bid) ?? orig.qty_remaining;
      if (Math.abs(next - orig.qty_remaining) > 1e-6) {
        updatedBatches.push({
          id: bid,
          qty_remaining: next,
          status: next <= 1e-6 ? 'EXHAUSTED' : 'ACTIVE',
        });
      }
    });

    return { allocations, updatedBatches };
  };

  const applyWrites = (
    writer: { set: (ref: any, data: any) => any; update: (ref: any, data: any) => any },
    existingDraftData: DocumentData | null,
    allocations: Array<{
      product_id: number;
      batch_id: number;
      batch_number: string;
      quantity_allocated: number;
      unit: string;
      product_name: string;
    }>,
    updatedBatches: Array<{ id: number; qty_remaining: number; status: 'ACTIVE' | 'EXHAUSTED' }>
  ) => {
    const storedAllocations = allocations.map((a) => ({
      product_id: a.product_id,
      batch_id: a.batch_id,
      batch_number: a.batch_number,
      quantity_allocated: a.quantity_allocated,
      reversed: false,
    }));

    const finalFields = buildFinalizedFields(storedAllocations);
    const invRef = wsSubDoc('invoices', invoiceDocId);
    const numRef = wsSubDoc('invoice_numbers', targetInvoiceNumber);

    if (existingDraftData) {
      writer.update(invRef, {
        ...finalFields,
        updatedAt: serverTimestamp(),
      });
    } else {
      writer.set(invRef, {
        numericId: invoiceNumericId,
        payment_status: 'UNPAID',
        amount_paid: 0,
        ...finalFields,
        cancel_reason: '',
        cancelled_at: '',
        createdByUid: session.uid,
        createdByName: clampNonEmpty(session.user.name, 'User', 120),
        memberEmails: session.memberEmails,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    writer.set(numRef, {
      invoice_number: targetInvoiceNumber,
      invoiceDocId,
      status: 'FINALIZED',
      memberEmails: session.memberEmails,
      createdByUid: session.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const ub of updatedBatches) {
      writer.update(wsSubDoc('batches', ub.id), {
        qty_remaining: ub.qty_remaining,
        status: ub.status,
        updatedAt: serverTimestamp(),
      });
    }

    for (const alloc of allocations) {
      const movId = generateNumericId();
      writer.set(wsSubDoc('stock_movements', movId), {
        numericId: movId,
        productId: alloc.product_id,
        productName: clampNonEmpty(alloc.product_name, 'Product', 180),
        unit: clampNonEmpty(alloc.unit, 'Lit', 30),
        batchId: alloc.batch_id,
        movement_type: 'INVOICE_DEDUCTION',
        quantity_change: -alloc.quantity_allocated,
        reference_type: 'INVOICE',
        reference_id: invoiceNumericId,
        reason: clamp(`Allocated from batch ${alloc.batch_number} for Invoice #${targetInvoiceNumber}`, 300),
        createdByUid: session.uid,
        createdByName: clampNonEmpty(session.user.name, 'User', 120),
        memberEmails: session.memberEmails,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const audit = buildAuditLogPayload(session, 'INVOICE_FINALIZED', 'invoice', invoiceNumericId, {
      invoice_number: targetInvoiceNumber,
      buyer_name: clamp(payload.buyer_name, 180),
      grand_total: calc.grand_total,
    });
    writer.set(wsSubDoc('audit_logs', audit.docId), audit.data);

    return existingDraftData
      ? { ...existingDraftData, ...finalFields, updatedAt: nowIso }
      : {
          numericId: invoiceNumericId,
          payment_status: 'UNPAID',
          amount_paid: 0,
          ...finalFields,
          cancel_reason: '',
          cancelled_at: '',
          createdByUid: session.uid,
          createdByName: clampNonEmpty(session.user.name, 'User', 120),
          memberEmails: session.memberEmails,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
  };

  // Run online atomic transaction first; fall back to offline-compatible atomic writeBatch if offline
  const executeOfflineBatchFallback = async () => {
    const numSnap = await getDoc(wsSubDoc('invoice_numbers', targetInvoiceNumber));
    if (numSnap.exists()) {
      const regStatus = String(numSnap.data().status || 'ISSUED').toLowerCase();
      throw new ServiceError(
        `Invoice number ${targetInvoiceNumber} has already been ${regStatus} and cannot be reused.`,
        409,
        'DUPLICATE_INVOICE_NUMBER'
      );
    }

    let existingDraftData: DocumentData | null = null;
    if (existingDraftId) {
      const draftSnap = await getDoc(wsSubDoc('invoices', existingDraftId));
      if (!draftSnap.exists()) throw new ServiceError('Invoice not found.', 404);
      existingDraftData = draftSnap.data();
      if (existingDraftData.status !== 'DRAFT') {
        throw new ServiceError('This invoice is already finalized or cancelled.', 409);
      }
      if (session.user.role !== 'ADMIN' && existingDraftData.createdByUid !== session.uid) {
        throw new ServiceError('You cannot finalize another employee’s draft invoice.', 403);
      }
    }

    const batchStateMap = new Map<number, ProductBatch>();
    for (const d of allBatchDocs) {
      const mb = mapBatchDoc(d.data, todayIST);
      batchStateMap.set(mb.id, mb);
    }

    const { allocations, updatedBatches } = computeFEFOPlan(batchStateMap);
    const wb = writeBatch(db);
    const resultData = applyWrites(wb, existingDraftData, allocations, updatedBatches);
    await wb.commit();
    return resultData;
  };

  let finalDocData: DocumentData;
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  if (!isOnline) {
    try {
      finalDocData = await executeOfflineBatchFallback();
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      handleFirestoreError(error, OperationType.WRITE, `workspaces/${WORKSPACE_ID}/invoices/${invoiceDocId}`);
    }
  } else {
    try {
      finalDocData = await runTransaction(db, async (tx) => {
        const numRef = wsSubDoc('invoice_numbers', targetInvoiceNumber);
        const numSnap = await tx.get(numRef);
        if (numSnap.exists()) {
          const regStatus = String(numSnap.data().status || 'ISSUED').toLowerCase();
          throw new ServiceError(
            `Invoice number ${targetInvoiceNumber} has already been ${regStatus} and cannot be reused.`,
            409,
            'DUPLICATE_INVOICE_NUMBER'
          );
        }

        let existingDraftData: DocumentData | null = null;
        if (existingDraftId) {
          const draftSnap = await tx.get(wsSubDoc('invoices', existingDraftId));
          if (!draftSnap.exists()) throw new ServiceError('Invoice not found.', 404);
          existingDraftData = draftSnap.data();
          if (existingDraftData.status !== 'DRAFT') {
            throw new ServiceError('This invoice is already finalized or cancelled.', 409);
          }
          if (session.user.role !== 'ADMIN' && existingDraftData.createdByUid !== session.uid) {
            throw new ServiceError('You cannot finalize another employee’s draft invoice.', 403);
          }
        }

        const batchStateMap = new Map<number, ProductBatch>();
        const uniqueBatchIds = new Set<number>();
        candidateBatchIdsByProduct.forEach((ids) => ids.forEach((id) => uniqueBatchIds.add(id)));

        for (const bid of uniqueBatchIds) {
          const bSnap = await tx.get(wsSubDoc('batches', bid));
          if (bSnap.exists()) {
            batchStateMap.set(bid, mapBatchDoc(bSnap.data(), todayIST));
          }
        }

        const { allocations, updatedBatches } = computeFEFOPlan(batchStateMap);
        return applyWrites(tx, existingDraftData, allocations, updatedBatches);
      });
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (isOfflineTransactionError(error)) {
        try {
          finalDocData = await executeOfflineBatchFallback();
        } catch (fallbackErr) {
          if (fallbackErr instanceof ServiceError) throw fallbackErr;
          handleFirestoreError(
            fallbackErr,
            OperationType.WRITE,
            `workspaces/${WORKSPACE_ID}/invoices/${invoiceDocId}`
          );
        }
      } else {
        handleFirestoreError(error, OperationType.WRITE, `workspaces/${WORKSPACE_ID}/invoices/${invoiceDocId}`);
      }
    }
  }

  return { invoice: mapInvoiceDoc(finalDocData, settings) };
}

async function handleDeleteDraft(invoiceId: number) {
  const session = getSession();
  const ref = wsSubDoc('invoices', invoiceId);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }
  if (!snap.exists()) {
    throw new ServiceError('Invoice not found.', 404);
  }
  const inv = snap.data();
  if (inv.status !== 'DRAFT') {
    throw new ServiceError(
      'Finalized or cancelled invoices cannot be deleted. Cancel a finalized invoice to reverse stock while preserving audit and numbering records.',
      400
    );
  }
  if (session.user.role !== 'ADMIN' && inv.createdByUid !== session.uid) {
    throw new ServiceError('You cannot delete another employee’s draft invoice.', 403);
  }
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }
  return { success: true };
}

async function handleCancelInvoice(invoiceId: number, body: any) {
  const session = getSession();
  requirePerm(session, 'canCancelInvoices');

  const reason = clamp(body?.reason, 300);
  if (reason.length < 3) {
    throw new ServiceError('Please provide a reason for cancelling this invoice.', 400);
  }

  const todayIST = getTodayIST();
  const nowIso = new Date().toISOString();

  const invRef = wsSubDoc('invoices', invoiceId);
  let invSnap;
  try {
    invSnap = await getDoc(invRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }
  if (!invSnap.exists()) throw new ServiceError('Invoice not found.', 404);
  const invData = invSnap.data();
  if (invData.status !== 'FINALIZED') {
    throw new ServiceError('Only finalized invoices can be cancelled.', 400);
  }

  const allocations: any[] = Array.isArray(invData.allocations) ? invData.allocations : [];
  const productDocs = allocations.length > 0 ? await listMemberDocs('products', session) : [];
  const productById = new Map<number, ReturnType<typeof mapProductDoc>>();
  for (const d of productDocs) {
    const p = mapProductDoc(d.data);
    productById.set(p.id, p);
  }

  const wb = writeBatch(db);

  // Aggregate batch restorations (a batch could appear more than once if same product on 2 lines)
  const batchRestoreQty = new Map<number, number>();
  for (const alloc of allocations) {
    if (alloc.reversed) continue;
    const bid = Number(alloc.batch_id);
    const qty = round2(Number(alloc.quantity_allocated) || 0);
    if (bid > 0 && qty > 0) {
      batchRestoreQty.set(bid, round2((batchRestoreQty.get(bid) || 0) + qty));
    }
  }

  for (const [bid, restoreQty] of batchRestoreQty.entries()) {
    const bRef = wsSubDoc('batches', bid);
    const bSnap = await getDoc(bRef);
    if (!bSnap.exists()) continue;
    const b = mapBatchDoc(bSnap.data(), todayIST);
    const nextQty = round2(b.qty_remaining + restoreQty);
    const isExpired = Boolean(b.expiry_date && b.expiry_date < todayIST);
    const nextStatus = isExpired ? 'EXPIRED' : 'ACTIVE';

    wb.update(bRef, {
      qty_remaining: nextQty,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
  }

  for (const alloc of allocations) {
    if (alloc.reversed) continue;
    const pid = Number(alloc.product_id);
    const bid = Number(alloc.batch_id);
    const qty = round2(Number(alloc.quantity_allocated) || 0);
    if (pid <= 0 || qty <= 0) continue;
    const prod = productById.get(pid);
    const movId = generateNumericId();
    wb.set(wsSubDoc('stock_movements', movId), {
      numericId: movId,
      productId: pid,
      productName: clampNonEmpty(prod?.name, `Product #${pid}`, 180),
      unit: clampNonEmpty(prod?.unit, 'Lit', 30),
      batchId: bid > 0 ? bid : 0,
      movement_type: 'INVOICE_REVERSAL',
      quantity_change: qty,
      reference_type: 'INVOICE_CANCEL',
      reference_id: invoiceId,
      reason: clamp(`Stock reversed from cancelled Invoice #${invData.invoice_number}: ${reason}`, 300),
      createdByUid: session.uid,
      createdByName: clampNonEmpty(session.user.name, 'User', 120),
      memberEmails: session.memberEmails,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Exact allowed keys for Action 4 (Cancel Finalized Invoice) in firestore.rules
  wb.update(invRef, {
    status: 'CANCELLED',
    cancel_reason: reason,
    cancelled_at: nowIso,
    updatedAt: serverTimestamp(),
  });

  if (Number(invData.invoice_number) >= 1) {
    wb.update(wsSubDoc('invoice_numbers', Number(invData.invoice_number)), {
      status: 'CANCELLED',
      updatedAt: serverTimestamp(),
    });
  }

  const audit = buildAuditLogPayload(session, 'INVOICE_CANCELLED', 'invoice', invoiceId, {
    invoice_number: invData.invoice_number,
    reason,
  });
  wb.set(wsSubDoc('audit_logs', audit.docId), audit.data);

  try {
    await wb.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }

  return {
    invoice: mapInvoiceDoc(
      {
        ...invData,
        status: 'CANCELLED',
        cancel_reason: reason,
        cancelled_at: nowIso,
        updatedAt: nowIso,
      },
      session.settings
    ),
  };
}

async function handleUpdatePayment(invoiceId: number, body: any) {
  const session = getSession();
  const invRef = wsSubDoc('invoices', invoiceId);
  let snap;
  try {
    snap = await getDoc(invRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }
  if (!snap.exists()) throw new ServiceError('Invoice not found.', 404);
  const inv = snap.data();
  if (inv.status !== 'FINALIZED') {
    throw new ServiceError('Payments can only be recorded on finalized invoices.', 400);
  }

  const grandTotal = round2(Number(inv.grand_total) || 0);
  const cleanPaid = round2(Math.max(0, Math.min(grandTotal, Number(body?.amount_paid) || 0)));
  const paymentStatus =
    cleanPaid <= 0 ? 'UNPAID' : cleanPaid + 0.005 >= grandTotal ? 'PAID' : 'PARTIAL';

  try {
    await updateDoc(invRef, {
      amount_paid: cleanPaid,
      payment_status: paymentStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/invoices/${invoiceId}`);
  }

  void appendAuditLog(session, 'PAYMENT_UPDATED', 'invoice', invoiceId, {
    invoice_number: inv.invoice_number,
    amount_paid: cleanPaid,
    payment_status: paymentStatus,
  });

  return {
    invoice: mapInvoiceDoc(
      {
        ...inv,
        amount_paid: cleanPaid,
        payment_status: paymentStatus,
        updatedAt: new Date().toISOString(),
      },
      session.settings
    ),
  };
}

// ============================================================================
// REPORTS
// ============================================================================

async function handleGetReports(params: URLSearchParams) {
  const session = getSession();
  requirePerm(session, 'canViewReports');

  const todayIST = getTodayIST();
  const fy = getFinancialYearRange(todayIST);
  const startDate = String(params.get('startDate') || fy.start).trim();
  const endDate = String(params.get('endDate') || todayIST).trim();

  const [invoiceDocs, productDocs, batchDocs] = await Promise.all([
    listMemberDocs('invoices', session),
    listMemberDocs('products', session),
    listMemberDocs('batches', session),
  ]);

  const allFinalized = invoiceDocs
    .map((d) => mapInvoiceDoc(d.data, session.settings))
    .filter((i) => i.status === 'FINALIZED');
  const inRange = allFinalized.filter(
    (i) => i.invoice_date >= startDate && i.invoice_date <= endDate
  );

  const summary = {
    total_invoices: inRange.length,
    total_taxable: round2(inRange.reduce((s, i) => s + i.total_taxable, 0)),
    total_cgst: round2(inRange.reduce((s, i) => s + i.total_cgst, 0)),
    total_sgst: round2(inRange.reduce((s, i) => s + i.total_sgst, 0)),
    total_igst: round2(inRange.reduce((s, i) => s + i.total_igst, 0)),
    total_gst: round2(inRange.reduce((s, i) => s + i.total_gst, 0)),
    grand_total: round2(inRange.reduce((s, i) => s + i.grand_total, 0)),
    total_collected: round2(inRange.reduce((s, i) => s + i.amount_paid, 0)),
    total_outstanding: round2(
      inRange.reduce((s, i) => s + Math.max(0, i.grand_total - i.amount_paid), 0)
    ),
  };

  // Daily
  const dailyMap = new Map<string, any>();
  const monthlyMap = new Map<string, any>();
  for (const inv of inRange) {
    const dKey = inv.invoice_date;
    const dRow = dailyMap.get(dKey) || {
      date: dKey,
      invoice_count: 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total_gst: 0,
      grand_total: 0,
    };
    dRow.invoice_count += 1;
    dRow.taxable = round2(dRow.taxable + inv.total_taxable);
    dRow.cgst = round2(dRow.cgst + inv.total_cgst);
    dRow.sgst = round2(dRow.sgst + inv.total_sgst);
    dRow.igst = round2(dRow.igst + inv.total_igst);
    dRow.total_gst = round2(dRow.total_gst + inv.total_gst);
    dRow.grand_total = round2(dRow.grand_total + inv.grand_total);
    dailyMap.set(dKey, dRow);

    const mKey = inv.invoice_date.slice(0, 7);
    const mRow = monthlyMap.get(mKey) || {
      month: mKey,
      invoice_count: 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total_gst: 0,
      grand_total: 0,
    };
    mRow.invoice_count += 1;
    mRow.taxable = round2(mRow.taxable + inv.total_taxable);
    mRow.cgst = round2(mRow.cgst + inv.total_cgst);
    mRow.sgst = round2(mRow.sgst + inv.total_sgst);
    mRow.igst = round2(mRow.igst + inv.total_igst);
    mRow.total_gst = round2(mRow.total_gst + inv.total_gst);
    mRow.grand_total = round2(mRow.grand_total + inv.grand_total);
    monthlyMap.set(mKey, mRow);
  }

  const dailySales = Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date));
  const monthlySales = Array.from(monthlyMap.values()).sort((a, b) => b.month.localeCompare(a.month));

  // Annual across all finalized
  const annualMap = new Map<string, any>();
  for (const inv of allFinalized) {
    const yKey = inv.invoice_date.slice(0, 4);
    const yRow = annualMap.get(yKey) || {
      year: yKey,
      invoice_count: 0,
      taxable: 0,
      total_gst: 0,
      grand_total: 0,
    };
    yRow.invoice_count += 1;
    yRow.taxable = round2(yRow.taxable + inv.total_taxable);
    yRow.total_gst = round2(yRow.total_gst + inv.total_gst);
    yRow.grand_total = round2(yRow.grand_total + inv.grand_total);
    annualMap.set(yKey, yRow);
  }
  const annualSales = Array.from(annualMap.values()).sort((a, b) => b.year.localeCompare(a.year));

  // Products lookup for purchase cost
  const products = productDocs.map((d) => mapProductDoc(d.data));
  const productById = new Map(products.map((p) => [p.id, p]));

  // GST by rate, Customer sales, Product sales
  const gstMap = new Map<number, any>();
  const customerMap = new Map<string, any>();
  const productSalesMap = new Map<string, any>();

  for (const inv of inRange) {
    const cKey = `${inv.customer_id || 0}||${inv.buyer_name}||${inv.buyer_gstin}||${inv.buyer_state}`;
    const cRow = customerMap.get(cKey) || {
      customer_id: inv.customer_id || 0,
      customer_name: inv.buyer_name,
      gstin: inv.buyer_gstin,
      state: inv.buyer_state,
      invoice_count: 0,
      taxable: 0,
      gst: 0,
      total_sales: 0,
      outstanding: 0,
      last_invoice_date: inv.invoice_date,
    };
    cRow.invoice_count += 1;
    cRow.taxable = round2(cRow.taxable + inv.total_taxable);
    cRow.gst = round2(cRow.gst + inv.total_gst);
    cRow.total_sales = round2(cRow.total_sales + inv.grand_total);
    cRow.outstanding = round2(cRow.outstanding + Math.max(0, inv.grand_total - inv.amount_paid));
    if (inv.invoice_date > cRow.last_invoice_date) cRow.last_invoice_date = inv.invoice_date;
    customerMap.set(cKey, cRow);

    for (const item of inv.items) {
      const rate = Number(item.gst_rate) || 0;
      const gRow = gstMap.get(rate) || {
        gst_rate: rate,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total_gst: 0,
        total_value: 0,
      };
      gRow.taxable = round2(gRow.taxable + item.taxable_amount);
      gRow.cgst = round2(gRow.cgst + item.cgst_amount);
      gRow.sgst = round2(gRow.sgst + item.sgst_amount);
      gRow.igst = round2(gRow.igst + item.igst_amount);
      gRow.total_gst = round2(gRow.total_gst + item.gst_amount);
      gRow.total_value = round2(gRow.total_value + item.final_amount);
      gstMap.set(rate, gRow);

      const pKey = `${item.product_id || 0}||${item.product_name}||${item.hsn_code}||${item.unit}`;
      const curPurchasePrice = item.product_id ? productById.get(item.product_id)?.purchase_price ?? 0 : 0;
      const pRow = productSalesMap.get(pKey) || {
        product_id: item.product_id,
        product_name: item.product_name,
        hsn_code: item.hsn_code,
        unit: item.unit,
        qty_sold: 0,
        taxable_value: 0,
        gst_collected: 0,
        sales_value: 0,
        current_purchase_cost: curPurchasePrice,
        est_purchase_cost: 0,
      };
      pRow.qty_sold = round2(pRow.qty_sold + item.quantity);
      pRow.taxable_value = round2(pRow.taxable_value + item.taxable_amount);
      pRow.gst_collected = round2(pRow.gst_collected + item.gst_amount);
      pRow.sales_value = round2(pRow.sales_value + item.final_amount);
      pRow.est_purchase_cost = round2(pRow.qty_sold * curPurchasePrice);
      productSalesMap.set(pKey, pRow);
    }
  }

  const gstByRate = Array.from(gstMap.values()).sort((a, b) => a.gst_rate - b.gst_rate);
  const customerSales = Array.from(customerMap.values()).sort((a, b) => b.total_sales - a.total_sales);
  const productSales = Array.from(productSalesMap.values()).sort((a, b) => b.sales_value - a.sales_value);

  // Stock & expiry summaries
  const allBatches = batchDocs.map((d) => mapBatchDoc(d.data, todayIST));
  const batchesByProduct = new Map<number, ProductBatch[]>();
  for (const b of allBatches) {
    const arr = batchesByProduct.get(b.product_id) || [];
    arr.push(b);
    batchesByProduct.set(b.product_id, arr);
  }

  const stockSummary = products
    .filter((p) => p.is_active === 1)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map((p) => {
      const s = computeProductStockSummary(batchesByProduct.get(p.id) || [], todayIST);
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
  const expiryCutoff = expiryLimit.toISOString().slice(0, 10);

  const expiringProducts = allBatches
    .filter((b) => b.qty_remaining > 0 && b.expiry_date && b.expiry_date <= expiryCutoff)
    .sort((a, b) => (a.expiry_date || '').localeCompare(b.expiry_date || ''))
    .map((b) => {
      const prod = productById.get(b.product_id);
      return {
        id: b.id,
        product_id: b.product_id,
        product_name: prod?.name || `Product #${b.product_id}`,
        category: prod?.category || '',
        unit: prod?.unit || 'Lit',
        batch_number: b.batch_number,
        expiry_date: b.expiry_date,
        qty_remaining: b.qty_remaining,
        purchase_price: b.purchase_price,
      };
    });

  return {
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
  };
}

// ============================================================================
// SETTINGS, EMPLOYEES & AUDIT LOGS
// ============================================================================

async function propagateMemberEmailsAcrossWorkspace(
  session: WorkspaceSession,
  nextMemberEmails: string[],
  nextAdminEmails: string[]
): Promise<void> {
  const memberCols = [
    'customers',
    'products',
    'batches',
    'stock_movements',
    'purchases',
    'invoices',
    'invoice_numbers',
  ];

  const ops: Array<{ ref: any; data: Record<string, any> }> = [];

  for (const colName of memberCols) {
    const docs = await listMemberDocs(colName, session);
    for (const d of docs) {
      ops.push({
        ref: wsSubDoc(colName, d.docId),
        data: { memberEmails: nextMemberEmails, updatedAt: serverTimestamp() },
      });
    }
  }

  const [staffDocs, auditDocs] = await Promise.all([
    listAdminDocs('staff', session),
    listAdminDocs('audit_logs', session),
  ]);

  for (const d of staffDocs) {
    ops.push({
      ref: wsSubDoc('staff', d.docId),
      data: { adminEmails: nextAdminEmails, updatedAt: serverTimestamp() },
    });
  }
  for (const d of auditDocs) {
    ops.push({
      ref: wsSubDoc('audit_logs', d.docId),
      data: {
        memberEmails: nextMemberEmails,
        adminEmails: nextAdminEmails,
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (let i = 0; i < ops.length; i += 400) {
    const chunk = ops.slice(i, i + 400);
    const wb: WriteBatch = writeBatch(db);
    for (const op of chunk) {
      wb.update(op.ref, op.data);
    }
    try {
      await wb.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}`);
    }
  }
}

async function handleGetSettings() {
  const session = getSession();
  const isAdmin = session.user.role === 'ADMIN';

  let users: UserProfile[] = [];
  let auditLogs: any[] = [];

  if (isAdmin) {
    const [staffDocs, logDocs] = await Promise.all([
      listAdminDocs('staff', session),
      listAdminDocs('audit_logs', session),
    ]);

    users = staffDocs
      .map((d) => mapStaffToUserProfile(d.data))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role.localeCompare(b.role);
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

    auditLogs = logDocs
      .map((d) => ({
        id: Number(d.data.numericId),
        user_name: String(d.data.userName || ''),
        action: String(d.data.action || ''),
        entity_type: String(d.data.entity_type || ''),
        entity_id: String(d.data.entity_id || ''),
        details_json: String(d.data.details_json || '{}'),
        created_at: tsToIso(d.data.createdAt),
      }))
      .sort((a, b) => b.id - a.id)
      .slice(0, 100);
  }

  return {
    settings: session.settings,
    users,
    auditLogs,
  };
}

async function handleUpdateSettings(body: any) {
  const session = getSession();
  requireAdminRole(session);

  const b = body || {};
  const businessName = clamp(b.business_name, 150);
  if (!businessName) {
    throw new ServiceError('Business name is required.', 400);
  }

  const updateFields = {
    business_name: businessName,
    subtitle: clamp(b.subtitle, 200),
    address: clamp(b.address, 300),
    city: clamp(b.city, 80),
    state: clampNonEmpty(b.state, 'Maharashtra', 80),
    pin_code: clamp(b.pin_code, 12),
    phone: clamp(b.phone, 80),
    email: clamp(b.email, 200),
    gstin: clamp(b.gstin, 20).toUpperCase(),
    pan: clamp(b.pan, 20).toUpperCase(),
    bank_name: clamp(b.bank_name, 120),
    bank_branch: clamp(b.bank_branch, 150),
    bank_account_no: clamp(b.bank_account_no, 40),
    bank_ifsc: clamp(b.bank_ifsc, 20).toUpperCase(),
    starting_invoice_number: Math.max(1, Math.floor(Number(b.starting_invoice_number) || 1)),
    numbering_policy: b.numbering_policy === 'FINANCIAL_YEAR' ? 'FINANCIAL_YEAR' : 'CONTINUOUS',
    default_invoice_format: clampNonEmpty(b.default_invoice_format, 'SOLANKI_A4', 30),
    default_payment_terms: clampNonEmpty(b.default_payment_terms, 'Immediate', 80),
    timezone: clampNonEmpty(b.timezone, 'Asia/Kolkata', 50),
    declaration: clamp(b.declaration, 500),
    updatedAt: serverTimestamp(),
  };

  try {
    await updateDoc(wsDocRef(), updateFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}`);
  }

  session.settings = mapWorkspaceToSettings({ ...session.settings, ...updateFields });
  void appendAuditLog(session, 'SETTINGS_UPDATED', 'business_settings', 1);
  return { settings: session.settings };
}

async function handleCreateUser(body: any) {
  const session = getSession();
  requireAdminRole(session);

  const b = body || {};
  const name = clamp(b.name, 120);
  const email = clamp(b.email, 200).toLowerCase();
  const role: UserRole = b.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';

  if (name.length < 2) throw new ServiceError('Employee name is required.', 400);
  if (!email || !email.includes('@')) throw new ServiceError('Valid Google email address is required.', 400);

  if (session.memberEmails.length >= 15 && !session.memberEmails.includes(email)) {
    throw new ServiceError('Maximum 15 active team members supported per workspace.', 400);
  }

  const staffDocId = emailToDocId(email);
  const existingSnap = await getDoc(wsSubDoc('staff', staffDocId));
  if (existingSnap.exists()) {
    throw new ServiceError('An account with this email already exists.', 409);
  }

  const perms = normalizePermissions(role, b.permissions);
  const nextMemberEmails = Array.from(new Set([...session.memberEmails, email])).slice(0, 15);
  const nextAdminEmails =
    role === 'ADMIN'
      ? Array.from(new Set([...session.adminEmails, email])).slice(0, 15)
      : [...session.adminEmails];

  const numericId = generateNumericId();
  const newStaff = {
    numericId,
    uid: '',
    name,
    email,
    role,
    isActive: true,
    permissions: perms,
    adminEmails: nextAdminEmails,
    createdByUid: session.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(wsSubDoc('staff', staffDocId), newStaff);
    await updateDoc(wsDocRef(), {
      memberEmails: nextMemberEmails,
      adminEmails: nextAdminEmails,
      updatedAt: serverTimestamp(),
    });
    await propagateMemberEmailsAcrossWorkspace(session, nextMemberEmails, nextAdminEmails);
    session.memberEmails = nextMemberEmails;
    session.adminEmails = nextAdminEmails;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${WORKSPACE_ID}/staff/${staffDocId}`);
  }

  void appendAuditLog(session, 'USER_CREATED', 'user', numericId, { name, email, role });
  return {
    user: mapStaffToUserProfile({ ...newStaff, createdAt: new Date().toISOString() }),
  };
}

async function handleUpdateUser(numericId: number, body: any) {
  const session = getSession();
  requireAdminRole(session);

  const staffDocs = await listAdminDocs('staff', session);
  const target = staffDocs.find((d) => Number(d.data.numericId) === numericId);
  if (!target) {
    throw new ServiceError('User not found.', 404);
  }

  const existing = target.data;
  const b = body || {};
  const name = clampNonEmpty(b.name, String(existing.name || 'User'), 120);
  const role: UserRole = b.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
  const isActive = b.is_active === false || b.is_active === 0 ? false : true;

  if ((role !== 'ADMIN' || !isActive) && existing.role === 'ADMIN') {
    const otherActiveAdmins = staffDocs.filter(
      (d) =>
        Number(d.data.numericId) !== numericId &&
        d.data.role === 'ADMIN' &&
        Boolean(d.data.isActive)
    );
    if (otherActiveAdmins.length === 0) {
      throw new ServiceError('Cannot demote or deactivate the only active administrator.', 400);
    }
  }

  const perms = normalizePermissions(role, b.permissions);
  const targetEmail = String(existing.email || '').trim().toLowerCase();

  // Compute updated memberEmails & adminEmails across all active staff
  const updatedStaffSnapshot = staffDocs.map((d) => {
    if (Number(d.data.numericId) === numericId) {
      return { email: targetEmail, role, isActive };
    }
    return {
      email: String(d.data.email || '').trim().toLowerCase(),
      role: d.data.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE',
      isActive: Boolean(d.data.isActive),
    };
  });

  const nextMemberEmails = Array.from(
    new Set([
      BOOTSTRAP_ADMIN_EMAIL,
      ...updatedStaffSnapshot.filter((s) => s.isActive).map((s) => s.email),
    ])
  ).slice(0, 15);

  const nextAdminEmails = Array.from(
    new Set([
      BOOTSTRAP_ADMIN_EMAIL,
      ...updatedStaffSnapshot.filter((s) => s.isActive && s.role === 'ADMIN').map((s) => s.email),
    ])
  ).slice(0, 15);

  try {
    await updateDoc(wsSubDoc('staff', target.docId), {
      name,
      role,
      isActive,
      permissions: perms,
      adminEmails: nextAdminEmails,
      updatedAt: serverTimestamp(),
    });

    // Sync /admins/{uid} if staff user has already signed in and linked UID
    const targetUid = String(existing.uid || '').trim();
    if (targetUid && targetUid !== session.uid) {
      const adminRef = doc(db, 'admins', targetUid);
      if (role === 'ADMIN' && isActive) {
        const snap = await getDoc(adminRef);
        if (!snap.exists()) {
          await setDoc(adminRef, {
            uid: targetUid,
            email: targetEmail,
            grantedBy: session.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        const snap = await getDoc(adminRef);
        if (snap.exists()) {
          await deleteDoc(adminRef);
        }
      }
    }

    await updateDoc(wsDocRef(), {
      memberEmails: nextMemberEmails,
      adminEmails: nextAdminEmails,
      updatedAt: serverTimestamp(),
    });
    await propagateMemberEmailsAcrossWorkspace(session, nextMemberEmails, nextAdminEmails);
    session.memberEmails = nextMemberEmails;
    session.adminEmails = nextAdminEmails;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${WORKSPACE_ID}/staff/${target.docId}`);
  }

  void appendAuditLog(session, 'USER_UPDATED', 'user', numericId, {
    name,
    role,
    is_active: isActive ? 1 : 0,
  });

  return {
    user: mapStaffToUserProfile({
      ...existing,
      name,
      role,
      isActive,
      permissions: perms,
    }),
  };
}

// ============================================================================
// UNIFIED ROUTE DISPATCHER (MATCHES EXISTING FRONTEND API PATHS)
// ============================================================================

export async function dispatchFirestoreApi<T = any>(
  rawPath: string,
  method = 'GET',
  body?: any
): Promise<T> {
  const upperMethod = method.toUpperCase();
  const [pathname, queryStr] = rawPath.split('?');
  const params = new URLSearchParams(queryStr || '');

  // Dashboard
  if (upperMethod === 'GET' && pathname === '/dashboard') {
    return (await handleGetDashboard(params)) as T;
  }

  // Customers
  if (upperMethod === 'GET' && pathname === '/customers') {
    return (await handleGetCustomers(params)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/customers/import') {
    return (await handleImportCustomers(body)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/customers') {
    return (await handleCreateCustomer(body)) as T;
  }
  const custMatch = /^\/customers\/(\d+)$/.exec(pathname);
  if (custMatch) {
    const id = Number(custMatch[1]);
    if (upperMethod === 'GET') return (await handleGetCustomerById(id)) as T;
    if (upperMethod === 'PUT') return (await handleUpdateCustomer(id, body)) as T;
  }

  // Products
  if (upperMethod === 'GET' && pathname === '/products/meta') {
    return (await handleGetProductsMeta()) as T;
  }
  if (upperMethod === 'POST' && pathname === '/products/units') {
    return (await handleAddUnit(body)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/products/categories') {
    return (await handleAddCategory(body)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/products/import') {
    return (await handleImportProducts(body)) as T;
  }
  if (upperMethod === 'GET' && pathname === '/products') {
    return (await handleGetProducts(params)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/products') {
    return (await handleCreateProduct(body)) as T;
  }
  const prodAdjustMatch = /^\/products\/(\d+)\/adjust-stock$/.exec(pathname);
  if (prodAdjustMatch && upperMethod === 'POST') {
    return (await handleAdjustStock(Number(prodAdjustMatch[1]), body)) as T;
  }
  const prodMatch = /^\/products\/(\d+)$/.exec(pathname);
  if (prodMatch) {
    const id = Number(prodMatch[1]);
    if (upperMethod === 'GET') return (await handleGetProductById(id)) as T;
    if (upperMethod === 'PUT') return (await handleUpdateProduct(id, body)) as T;
  }

  // Purchases
  if (upperMethod === 'GET' && pathname === '/purchases') {
    return (await handleGetPurchases(params)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/purchases') {
    return (await handleCreatePurchase(body)) as T;
  }

  // Invoices
  if (upperMethod === 'GET' && pathname === '/invoices/next-number') {
    return (await handleGetNextInvoiceNumber()) as T;
  }
  if (upperMethod === 'GET' && pathname === '/invoices') {
    return (await handleGetInvoices(params)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/invoices/draft') {
    return (await handleSaveDraft(body)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/invoices/finalize') {
    return (await handleFinalizeInvoice(body)) as T;
  }
  const invCancelMatch = /^\/invoices\/(\d+)\/cancel$/.exec(pathname);
  if (invCancelMatch && upperMethod === 'POST') {
    return (await handleCancelInvoice(Number(invCancelMatch[1]), body)) as T;
  }
  const invPayMatch = /^\/invoices\/(\d+)\/payment$/.exec(pathname);
  if (invPayMatch && upperMethod === 'PATCH') {
    return (await handleUpdatePayment(Number(invPayMatch[1]), body)) as T;
  }
  const invMatch = /^\/invoices\/(\d+)$/.exec(pathname);
  if (invMatch) {
    const id = Number(invMatch[1]);
    if (upperMethod === 'GET') return ({ invoice: await getInvoiceForPdf(id) }) as T;
    if (upperMethod === 'DELETE') return (await handleDeleteDraft(id)) as T;
  }

  // Reports
  if (upperMethod === 'GET' && pathname === '/reports') {
    return (await handleGetReports(params)) as T;
  }

  // Settings & Users
  if (upperMethod === 'GET' && pathname === '/settings') {
    return (await handleGetSettings()) as T;
  }
  if (upperMethod === 'PUT' && pathname === '/settings') {
    return (await handleUpdateSettings(body)) as T;
  }
  if (upperMethod === 'POST' && pathname === '/users') {
    return (await handleCreateUser(body)) as T;
  }
  const userMatch = /^\/users\/(\d+)$/.exec(pathname);
  if (userMatch && upperMethod === 'PUT') {
    return (await handleUpdateUser(Number(userMatch[1]), body)) as T;
  }

  throw new ServiceError(`Unsupported endpoint: ${upperMethod} ${pathname}`, 404);
}
