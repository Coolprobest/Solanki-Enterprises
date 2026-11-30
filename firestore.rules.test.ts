/**
 * Phase 0 Payload-First Security TDD Suite for Solanki Enterprises Firestore Rules.
 * Verifies all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.
 *
 * Run against Firebase Emulator:
 *   firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: {
    uid: string;
    email: string;
    email_verified: boolean;
  };
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
  enforcedBy: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-Assigned Admin Privilege Escalation',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: 'admins/emp_001',
    payload: {
      uid: 'emp_001',
      email: 'employee@solanki.in',
      grantedBy: 'emp_001',
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'admins match: only existing verified isAdmin() or bootstrap admin can write',
  },
  {
    id: 2,
    name: 'Unverified Email Spoofing of Bootstrap Admin',
    actor: { uid: 'spoof_001', email: 'vatsalsolanki321@gmail.com', email_verified: false },
    operation: 'get',
    path: 'workspaces/solanki',
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isVerifiedUser() mandates request.auth.token.email_verified == true',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on Customer Create',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: 'workspaces/solanki/customers/99',
    payload: {
      numericId: 99,
      name: 'Shadow Corp',
      state: 'Maharashtra',
      is_active: 1,
      memberEmails: ['vatsalsolanki321@gmail.com', 'employee@solanki.in'],
      createdByUid: 'emp_001',
      isVerified: true, // Ghost field
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidCustomer() enforces data.keys().hasOnly([...])',
  },
  {
    id: 4,
    name: 'PII Cross-Read of Another User Profile',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'get',
    path: 'users/admin_001',
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'users/{userId}: allow get restricted strictly to isOwner(userId) || isAdmin()',
  },
  {
    id: 5,
    name: 'Unauthorized Outsider List Query Scraping',
    actor: { uid: 'outsider_1', email: 'random@gmail.com', email_verified: true },
    operation: 'list',
    path: 'workspaces/solanki/customers',
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'allow list requires request.auth.token.email in resource.data.memberEmails',
  },
  {
    id: 6,
    name: 'Document ID Poisoning / Oversized Junk ID',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: `workspaces/solanki/products/${'a'.repeat(160)}`,
    payload: { numericId: 100, name: 'Bad ID' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidId(productId) requires <= 128 chars matching ^[a-zA-Z0-9_\\-]+$',
  },
  {
    id: 7,
    name: 'Client-Forged Timestamp Bypass',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: 'workspaces/solanki/products/101',
    payload: {
      numericId: 101,
      name: 'Forged Time Chem',
      hsn_code: '29022000',
      gst_rate: 18,
      unit: 'Lit',
      selling_price: 500,
      purchase_price: 400,
      min_stock_threshold: 5,
      is_active: 1,
      createdByUid: 'emp_001',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'Temporal Integrity mandates incoming().createdAt == request.time',
  },
  {
    id: 8,
    name: 'Identity Spoofing via Foreign createdByUid',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: 'workspaces/solanki/customers/102',
    payload: {
      numericId: 102,
      name: 'Spoofed Creator Buyer',
      state: 'Maharashtra',
      is_active: 1,
      createdByUid: 'admin_001',
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidCustomer() enforces data.createdByUid == request.auth.uid on create',
  },
  {
    id: 9,
    name: 'Terminal State Violation on Cancelled Invoice',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'update',
    path: 'workspaces/solanki/invoices/10',
    payload: {
      status: 'FINALIZED',
      grand_total: 1,
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'Terminal State Locking blocks updates when existing().status == "CANCELLED"',
  },
  {
    id: 10,
    name: 'Tampering with Finalized Invoice Line Items / Totals',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'update',
    path: 'workspaces/solanki/invoices/11',
    payload: {
      grand_total: 10,
      items: [],
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'Action-Based Update restricts finalized invoice updates strictly to payment or cancel keys',
  },
  {
    id: 11,
    name: 'Non-Atomic Finalized Invoice Without Registry Entry',
    actor: { uid: 'emp_001', email: 'employee@solanki.in', email_verified: true },
    operation: 'create',
    path: 'workspaces/solanki/invoices/12',
    payload: {
      numericId: 12,
      invoice_number: 12,
      status: 'FINALIZED',
    },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'Pillar 7 Atomicity enforces existsAfter(.../invoice_numbers/$(string(invoice_number)))',
  },
  {
    id: 12,
    name: 'Deleting Permanent Invoice Number Registry or Stock Movement',
    actor: { uid: 'admin_001', email: 'vatsalsolanki321@gmail.com', email_verified: true },
    operation: 'delete',
    path: 'workspaces/solanki/invoice_numbers/1',
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'invoice_numbers and stock_movements permanently set allow delete: if false',
  },
];
