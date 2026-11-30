# Solanki Enterprises Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants & Master Source of Truth

- **Master Source of Truth**: `/workspaces/{workspaceId}` (`workspaceId = "solanki"`) is the Master Gate for all business subcollections (`staff`, `customers`, `products`, `batches`, `stock_movements`, `purchases`, `invoices`, `invoice_numbers`, `audit_logs`).
- **Membership Revocation**: Every single-document `get`, `create`, `update`, and `delete` on a workspace subcollection validates membership via `get(/databases/$(database)/documents/workspaces/$(workspaceId)).data.memberEmails`. Removing an employee's email from `workspaces/solanki.memberEmails` synchronously revokes access across all subcollections.
- **Zero-Trust List Queries**: Every `allow list` rule enforces `isVerifiedUser() && request.auth.token.email in resource.data.memberEmails` (or `isAdmin()` for admin-only collections like `users`, `admins`, `staff`, `audit_logs`) with zero `get()`/`exists()` calls inside `allow list`.
- **RBAC Enforcement**: Only verified users (`request.auth.token.email_verified == true`) can write. Admin status is verified exclusively against `/admins/{uid}` or the verified bootstrap admin email (`vatsalsolanki321@gmail.com`). Users can never self-assign `ADMIN` or escalate their own permissions.
- **Temporal Integrity & Immutability**: Every `create` requires `createdAt == request.time && updatedAt == request.time`. Every `update` preserves `createdAt == existing().createdAt` and requires `updatedAt == request.time`.
- **Invoice Terminal State Locking & Number Atomicity**:
  - Finalizing an invoice MUST atomically create `/workspaces/{workspaceId}/invoice_numbers/{numberId}` in the same transaction (`existsAfter` verified in both directions).
  - Finalized invoices cannot have line items, totals, or numbers altered; only payment status updates or cancellation are allowed.
  - Cancelled invoices (`status == 'CANCELLED'`) are permanently locked against non-admin modifications.
  - Invoice number registry entries can never be deleted (`allow delete: if false`).
- **PII Isolation**: `/users/{userId}` is strictly restricted to `isOwner(userId) || isAdmin()`. `/workspaces/{workspaceId}/staff/{staffId}` is restricted to `isAdmin()` or the matching verified email owner on `get`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Privilege Escalation (Self-Admin)**: Non-admin user attempts to create `/admins/{uid}` or set `role: "ADMIN"` on `/users/{uid}`.
2. **Email Spoofing (Unverified Admin Email)**: Token has `email: "vatsalsolanki321@gmail.com"` with `email_verified: false` attempting to read `/workspaces/solanki`.
3. **Shadow Field Injection (Customer)**: Authorized employee creates a customer with an undeclared ghost field `{ ..., isVerified: true }`.
4. **PII Cross-Read**: Authenticated non-admin employee attempts `get` on another employee's `/users/{otherUid}`.
5. **Blanket List Scraping**: Random signed-in Google user (not in `memberEmails`) attempts `list` on `/workspaces/solanki/customers`.
6. **ID Poisoning / Resource Exhaustion**: Authorized user creates a document with a 200-character or special-character document ID (`../../evil`).
7. **Timestamp Forgery**: Authorized user attempts to create a product with client-forged `createdAt: Timestamp(2020-01-01)` instead of `request.time`.
8. **Identity Spoofing (`createdByUid`)**: Employee A creates a customer with `createdByUid: "employee-b-uid"`.
9. **Terminal State Violation (Cancelled Invoice Mutation)**: Employee attempts to update a `CANCELLED` invoice back to `FINALIZED` or alter its `grand_total`.
10. **Finalized Invoice Tampering**: Employee attempts to modify `items` or `grand_total` on a `FINALIZED` invoice.
11. **Orphaned Invoice Number / Missing Atomicity**: Authorized user writes `/workspaces/solanki/invoices/10` with `status: "FINALIZED"` without atomically creating `/workspaces/solanki/invoice_numbers/10`.
12. **Invoice Number Reuse / Deletion**: Admin or employee attempts to `delete` an existing `/workspaces/solanki/invoice_numbers/1` record or overwrite `stock_movements` history.
