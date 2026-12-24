import { db, writeAuditLog } from './db.ts';
import { requireAdminPassword } from './auth.ts';
import { allocateStockFEFO, reverseInvoiceStockAllocations, reverseInvoiceStockAllocationsForEdit } from './inventory.ts';
import { generateInvoicePdfBuffer } from './pdfGenerator.ts';
import { calculateInvoiceTotals, determineTaxType, getTodayIST, round2 } from '../src/shared/gst.ts';
import type {
  BusinessSettings,
  InvoiceItemInput,
  InvoiceRecord,
  UserProfile,
} from '../src/shared/types.ts';

export function getBusinessSettings(): BusinessSettings {
  return db.prepare('SELECT * FROM business_settings WHERE id = 1').get() as BusinessSettings;
}

/**
 * Computes the next automatic invoice number strictly from invoice_number_registry.
 * Retains issued/cancelled numbers; an explicitly deleted unissued bill releases its reservation.
 */
export function getNextAutomaticInvoiceNumber(): number {
  const settings = getBusinessSettings();
  const startNum = Math.max(1, Number(settings.starting_invoice_number) || 1);
  const row = db
    .prepare('SELECT MAX(invoice_number) as max_num FROM invoice_number_registry')
    .get() as { max_num: number | null };
  if (row.max_num == null) {
    return startNum;
  }
  return Math.max(startNum, row.max_num + 1);
}

export function hydrateInvoice(invoiceId: number): InvoiceRecord | null {
  const row = db.prepare(`
    SELECT i.*,
      CASE WHEN d.id IS NOT NULL THEN 1 ELSE 0 END as has_pdf
    FROM invoices i
    LEFT JOIN invoice_documents d ON d.invoice_id = i.id
    WHERE i.id = ?
  `).get(invoiceId) as any;

  if (!row) return null;

  const items = db
    .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY serial_no ASC, id ASC')
    .all(invoiceId) as any[];

  const allocations = db.prepare(`
    SELECT a.invoice_item_id, a.quantity_allocated, a.reversed, b.rack_name, b.pack_number
    FROM invoice_batch_allocations a JOIN inventory_batches b ON b.id = a.batch_id
    WHERE a.invoice_id = ? AND b.rack_name IS NOT NULL ORDER BY a.id
  `).all(invoiceId);
  let supplierSnapshot: BusinessSettings;
  try {
    supplierSnapshot = JSON.parse(row.supplier_snapshot_json);
  } catch {
    supplierSnapshot = getBusinessSettings();
  }

  return {
    id: row.id,
    invoice_number: row.invoice_number,
    invoice_date: row.invoice_date,
    status: row.status,
    payment_status: row.payment_status,
    amount_paid: row.amount_paid,
    customer_id: row.customer_id,
    buyer_name: row.buyer_name,
    buyer_address: row.buyer_address,
    buyer_city: row.buyer_city,
    buyer_state: row.buyer_state,
    buyer_pin: row.buyer_pin,
    buyer_gstin: row.buyer_gstin,
    buyer_pan: row.buyer_pan,
    buyer_phone: row.buyer_phone,
    order_no: row.order_no,
    order_date: row.order_date,
    delivery_challan_no: row.delivery_challan_no,
    delivery_challan_date: row.delivery_challan_date,
    supplier_snapshot: supplierSnapshot,
    tax_type: row.tax_type,
    total_taxable: row.total_taxable,
    total_cgst: row.total_cgst,
    total_sgst: row.total_sgst,
    total_igst: row.total_igst,
    total_gst: row.total_gst,
    grand_total: row.grand_total,
    amount_in_words: row.amount_in_words,
    cgst_in_words: row.cgst_in_words,
    sgst_in_words: row.sgst_in_words,
    igst_in_words: row.igst_in_words,
    notes: row.notes,
    cancel_reason: row.cancel_reason,
    cancelled_at: row.cancelled_at,
    finalized_at: row.finalized_at,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    items,
    rack_allocations: allocations as InvoiceRecord['rack_allocations'],
    has_pdf: Boolean(row.has_pdf),
  };
}

export interface InvoicePayload {
  id?: number | null;
  invoice_number?: number | null;
  invoice_date?: string;
  customer_id?: number | null;
  buyer_name: string;
  buyer_address?: string;
  buyer_city?: string;
  buyer_state?: string;
  buyer_pin?: string;
  buyer_gstin?: string;
  buyer_pan?: string;
  buyer_phone?: string;
  order_no?: string;
  order_date?: string;
  delivery_challan_no?: string;
  delivery_challan_date?: string;
  notes?: string;
  items: InvoiceItemInput[];
}

function validatePayload(payload: InvoicePayload, isFinalizing: boolean): void {
  if (!payload.buyer_name || !payload.buyer_name.trim()) {
    const err: any = new Error('Customer / Buyer name is required.');
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    const err: any = new Error('At least one product line item is required.');
    err.statusCode = 400;
    throw err;
  }
  for (let i = 0; i < payload.items.length; i++) {
    const item = payload.items[i];
    if (!item.product_name || !item.product_name.trim()) {
      const err: any = new Error(`Line item #${i + 1}: Product name is required.`);
      err.statusCode = 400;
      throw err;
    }
    if (item.preferred_rack != null && (typeof item.preferred_rack !== 'string' || item.preferred_rack.length > 120)) throw Object.assign(new Error('Invalid preferred rack.'), {statusCode:400});
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity < 0 || (isFinalizing && quantity <= 0)) {
      const err: any = new Error(
        `Line item #${i + 1} (${item.product_name}): Quantity must be a finite number${isFinalizing ? ' greater than 0' : ' of 0 or more'}.`
      );
      err.statusCode = 400;
      throw err;
    }
    if (!Number.isFinite(Number(item.rate)) || Number(item.rate) < 0) {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): Rate must be a finite number of 0 or more.`);
      err.statusCode = 400;
      throw err;
    }
    if (!Number.isFinite(Number(item.gst_rate)) || Number(item.gst_rate) < 0 || Number(item.gst_rate) > 28) {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): GST rate must be between 0 and 28%.`);
      err.statusCode = 400;
      throw err;
    }
    if (!Number.isFinite(Number(item.discount_value)) || Number(item.discount_value) < 0) {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): Discount must be a finite number of 0 or more.`);
      err.statusCode = 400;
      throw err;
    }
    if (item.discount_type === 'PERCENT' && Number(item.discount_value) > 100) {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): Percentage discount cannot exceed 100%.`);
      err.statusCode = 400;
      throw err;
    }
    if (item.discount_type !== 'PERCENT' && item.discount_type !== 'FIXED') {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): Invalid discount type.`);
      err.statusCode = 400;
      throw err;
    }
    if (item.product_id !== null && item.product_id !== undefined &&
        (!Number.isInteger(Number(item.product_id)) || Number(item.product_id) <= 0)) {
      const err: any = new Error(`Line item #${i + 1} (${item.product_name}): Invalid product reference.`);
      err.statusCode = 400;
      throw err;
    }
  }
}

function enforceProductCatalogFields(items: InvoiceItemInput[]): InvoiceItemInput[] {
  const findProduct = db.prepare(
    'SELECT id, hsn_code, gst_rate, selling_price FROM products WHERE id = ? AND is_active=1'
  );
  return items.map((item) => {
    if (!item.product_id) return item;
    const prod = findProduct.get(item.product_id) as
      | { id: number; hsn_code: string; gst_rate: number; selling_price: number }
      | undefined;
    if (!prod) {
      const err: any = new Error(`Selected product for "${item.product_name}" no longer exists. Remove it from the invoice and select a valid product.`);
      err.statusCode = 400;
      throw err;
    }
    return {
      ...item,
      hsn_code: prod.hsn_code || '',
      gst_rate: Number(prod.gst_rate) || 0,
      rate: Number(item.rate),
    };
  });
}

/**
 * Saves or updates a DRAFT invoice. Does NOT allocate stock and does NOT reserve a permanent invoice number.
 */
export function saveDraftInvoice(payload: InvoicePayload, user: UserProfile): InvoiceRecord {
  const lockedItems = enforceProductCatalogFields(Array.isArray(payload.items) ? payload.items : []);
  validatePayload({ ...payload, items: lockedItems }, false);

  const settings = getBusinessSettings();
  const invoiceDate = (payload.invoice_date || '').trim() || getTodayIST();
  const buyerState = (payload.buyer_state || '').trim() || settings.state;
  const taxType = determineTaxType(settings.state, buyerState, payload.buyer_gstin, settings.gstin);
  const calc = calculateInvoiceTotals(lockedItems, taxType);

  const tx = db.transaction((): number => {
    let invoiceId = payload.id ?? null;

    if (invoiceId) {
      const existing = db.prepare('SELECT id, status, created_by FROM invoices WHERE id = ?').get(invoiceId) as any;
      if (!existing) {
        const err: any = new Error('Draft invoice not found.');
        err.statusCode = 404;
        throw err;
      }
      if (existing.status !== 'DRAFT') {
        const err: any = new Error('Finalized or cancelled invoices cannot be edited directly.');
        err.statusCode = 409;
        throw err;
      }
      if (user.role !== 'ADMIN' && existing.created_by !== user.id) {
        const err: any = new Error('You cannot overwrite another employee’s draft invoice.');
        err.statusCode = 403;
        throw err;
      }

      db.prepare(`
        UPDATE invoices SET
          invoice_date = ?,
          customer_id = ?,
          buyer_name = ?,
          buyer_address = ?,
          buyer_city = ?,
          buyer_state = ?,
          buyer_pin = ?,
          buyer_gstin = ?,
          buyer_pan = ?,
          buyer_phone = ?,
          order_no = ?,
          order_date = ?,
          delivery_challan_no = ?,
          delivery_challan_date = ?,
          supplier_snapshot_json = ?,
          tax_type = ?,
          total_taxable = ?,
          total_cgst = ?,
          total_sgst = ?,
          total_igst = ?,
          total_gst = ?,
          grand_total = ?,
          amount_in_words = ?,
          cgst_in_words = ?,
          sgst_in_words = ?,
          igst_in_words = ?,
          notes = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        invoiceDate,
        payload.customer_id ?? null,
        payload.buyer_name.trim(),
        (payload.buyer_address || '').trim(),
        (payload.buyer_city || '').trim(),
        buyerState,
        (payload.buyer_pin || '').trim(),
        (payload.buyer_gstin || '').trim().toUpperCase(),
        (payload.buyer_pan || '').trim().toUpperCase(),
        (payload.buyer_phone || '').trim(),
        (payload.order_no || '').trim(),
        (payload.order_date || '').trim(),
        (payload.delivery_challan_no || '').trim(),
        (payload.delivery_challan_date || '').trim(),
        JSON.stringify(settings),
        taxType,
        calc.total_taxable,
        calc.total_cgst,
        calc.total_sgst,
        calc.total_igst,
        calc.total_gst,
        calc.grand_total,
        calc.amount_in_words,
        calc.cgst_in_words,
        calc.sgst_in_words,
        calc.igst_in_words,
        (payload.notes || '').trim(),
        invoiceId
      );

      db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(invoiceId);
    } else {
      const res = db.prepare(`
        INSERT INTO invoices (
          invoice_number, invoice_date, status, payment_status, amount_paid,
          customer_id, buyer_name, buyer_address, buyer_city, buyer_state, buyer_pin,
          buyer_gstin, buyer_pan, buyer_phone,
          order_no, order_date, delivery_challan_no, delivery_challan_date,
          supplier_snapshot_json, tax_type,
          total_taxable, total_cgst, total_sgst, total_igst, total_gst, grand_total,
          amount_in_words, cgst_in_words, sgst_in_words, igst_in_words,
          notes, created_by, created_by_name
        ) VALUES (
          NULL, ?, 'DRAFT', 'UNPAID', 0,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?
        )
      `).run(
        invoiceDate,
        payload.customer_id ?? null,
        payload.buyer_name.trim(),
        (payload.buyer_address || '').trim(),
        (payload.buyer_city || '').trim(),
        buyerState,
        (payload.buyer_pin || '').trim(),
        (payload.buyer_gstin || '').trim().toUpperCase(),
        (payload.buyer_pan || '').trim().toUpperCase(),
        (payload.buyer_phone || '').trim(),
        (payload.order_no || '').trim(),
        (payload.order_date || '').trim(),
        (payload.delivery_challan_no || '').trim(),
        (payload.delivery_challan_date || '').trim(),
        JSON.stringify(settings),
        taxType,
        calc.total_taxable,
        calc.total_cgst,
        calc.total_sgst,
        calc.total_igst,
        calc.total_gst,
        calc.grand_total,
        calc.amount_in_words,
        calc.cgst_in_words,
        calc.sgst_in_words,
        calc.igst_in_words,
        (payload.notes || '').trim(),
        user.id,
        user.name
      );
      invoiceId = Number(res.lastInsertRowid);
    }

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (
        invoice_id, serial_no, product_id, product_name, hsn_code, gst_rate,
        quantity, rate, discount_type, discount_value, discount_per_unit,
        discounted_rate, taxable_amount, gst_amount, cgst_amount, sgst_amount,
        igst_amount, unit, final_amount, preferred_rack
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of calc.items) {
      insertItem.run(
        invoiceId,
        item.serial_no,
        item.product_id,
        item.product_name,
        item.hsn_code,
        item.gst_rate,
        item.quantity,
        item.rate,
        item.discount_type,
        item.discount_value,
        item.discount_per_unit,
        item.discounted_rate,
        item.taxable_amount,
        item.gst_amount,
        item.cgst_amount,
        item.sgst_amount,
        item.igst_amount,
        item.unit,
        item.final_amount, item.preferred_rack ?? null
      );
    }

    return invoiceId;
  });

  const savedId = tx();
  return hydrateInvoice(savedId)!;
}

/**
 * Atomically finalizes an invoice:
 * 1. Allocates permanent invoice number (transactional, unique, monotonic)
 * 2. Recomputes all GST figures server-side
 * 3. Deducts stock via FEFO (rejects insufficient or expired-only stock)
 * 4. Freezes snapshot and registers permanent number
 * 5. Generates and stores permanent PDF document in invoice_documents
 */
export async function finalizeInvoice(payload: InvoicePayload, user: UserProfile): Promise<InvoiceRecord> {
  const lockedItems = enforceProductCatalogFields(Array.isArray(payload.items) ? payload.items : []);
  validatePayload({ ...payload, items: lockedItems }, true);

  const settings = getBusinessSettings();
  const invoiceDate = (payload.invoice_date || '').trim() || getTodayIST();
  const buyerState = (payload.buyer_state || '').trim() || settings.state;
  const taxType = determineTaxType(settings.state, buyerState, payload.buyer_gstin, settings.gstin);
  const calc = calculateInvoiceTotals(lockedItems, taxType);

  const manualRequested =
    payload.invoice_number !== undefined &&
    payload.invoice_number !== null &&
    String(payload.invoice_number).trim() !== '';

  const tx = db.transaction((): number => {
    const nextAutoNum = getNextAutomaticInvoiceNumber();
    let targetInvoiceNumber = nextAutoNum;

    if (manualRequested) {
      const parsedNum = Number(payload.invoice_number);
      if (!Number.isInteger(parsedNum) || parsedNum < 1) {
        const err: any = new Error('Invoice number must be a positive whole number.');
        err.statusCode = 400;
        throw err;
      }
      if (parsedNum !== nextAutoNum && user.role !== 'ADMIN' && !user.permissions.canEditInvoiceNumber) {
        const err: any = new Error('You do not have permission to assign a manual invoice number.');
        err.statusCode = 403;
        throw err;
      }
      targetInvoiceNumber = parsedNum;
    }

    // Check the registry (issued and cancelled numbers remain reserved)
    const regExists = db
      .prepare('SELECT invoice_number, status FROM invoice_number_registry WHERE invoice_number = ?')
      .get(targetInvoiceNumber) as { invoice_number: number; status: string } | undefined;

    if (regExists) {
      const err: any = new Error(
        `Invoice number ${targetInvoiceNumber} has already been ${regExists.status.toLowerCase()} and cannot be reused.`
      );
      err.statusCode = 409;
      err.code = 'DUPLICATE_INVOICE_NUMBER';
      throw err;
    }

    let invoiceId = payload.id ?? null;

    if (invoiceId) {
      const existing = db.prepare('SELECT id, status, created_by FROM invoices WHERE id = ?').get(invoiceId) as any;
      if (!existing) {
        const err: any = new Error('Invoice not found.');
        err.statusCode = 404;
        throw err;
      }
      if (existing.status !== 'DRAFT') {
        const err: any = new Error('This invoice is already finalized or cancelled.');
        err.statusCode = 409;
        throw err;
      }
      if (user.role !== 'ADMIN' && existing.created_by !== user.id) {
        const err: any = new Error('You cannot finalize another employee’s draft invoice.');
        err.statusCode = 403;
        throw err;
      }

      db.prepare(`
        UPDATE invoices SET
          invoice_number = ?,
          invoice_date = ?,
          status = 'FINALIZED',
          customer_id = ?,
          buyer_name = ?,
          buyer_address = ?,
          buyer_city = ?,
          buyer_state = ?,
          buyer_pin = ?,
          buyer_gstin = ?,
          buyer_pan = ?,
          buyer_phone = ?,
          order_no = ?,
          order_date = ?,
          delivery_challan_no = ?,
          delivery_challan_date = ?,
          supplier_snapshot_json = ?,
          tax_type = ?,
          total_taxable = ?,
          total_cgst = ?,
          total_sgst = ?,
          total_igst = ?,
          total_gst = ?,
          grand_total = ?,
          amount_in_words = ?,
          cgst_in_words = ?,
          sgst_in_words = ?,
          igst_in_words = ?,
          notes = ?,
          finalized_at = datetime('now'),
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        targetInvoiceNumber,
        invoiceDate,
        payload.customer_id ?? null,
        payload.buyer_name.trim(),
        (payload.buyer_address || '').trim(),
        (payload.buyer_city || '').trim(),
        buyerState,
        (payload.buyer_pin || '').trim(),
        (payload.buyer_gstin || '').trim().toUpperCase(),
        (payload.buyer_pan || '').trim().toUpperCase(),
        (payload.buyer_phone || '').trim(),
        (payload.order_no || '').trim(),
        (payload.order_date || '').trim(),
        (payload.delivery_challan_no || '').trim(),
        (payload.delivery_challan_date || '').trim(),
        JSON.stringify(settings),
        taxType,
        calc.total_taxable,
        calc.total_cgst,
        calc.total_sgst,
        calc.total_igst,
        calc.total_gst,
        calc.grand_total,
        calc.amount_in_words,
        calc.cgst_in_words,
        calc.sgst_in_words,
        calc.igst_in_words,
        (payload.notes || '').trim(),
        invoiceId
      );

      db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(invoiceId);
    } else {
      const res = db.prepare(`
        INSERT INTO invoices (
          invoice_number, invoice_date, status, payment_status, amount_paid,
          customer_id, buyer_name, buyer_address, buyer_city, buyer_state, buyer_pin,
          buyer_gstin, buyer_pan, buyer_phone,
          order_no, order_date, delivery_challan_no, delivery_challan_date,
          supplier_snapshot_json, tax_type,
          total_taxable, total_cgst, total_sgst, total_igst, total_gst, grand_total,
          amount_in_words, cgst_in_words, sgst_in_words, igst_in_words,
          notes, finalized_at, created_by, created_by_name
        ) VALUES (
          ?, ?, 'FINALIZED', 'UNPAID', 0,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, datetime('now'), ?, ?
        )
      `).run(
        targetInvoiceNumber,
        invoiceDate,
        payload.customer_id ?? null,
        payload.buyer_name.trim(),
        (payload.buyer_address || '').trim(),
        (payload.buyer_city || '').trim(),
        buyerState,
        (payload.buyer_pin || '').trim(),
        (payload.buyer_gstin || '').trim().toUpperCase(),
        (payload.buyer_pan || '').trim().toUpperCase(),
        (payload.buyer_phone || '').trim(),
        (payload.order_no || '').trim(),
        (payload.order_date || '').trim(),
        (payload.delivery_challan_no || '').trim(),
        (payload.delivery_challan_date || '').trim(),
        JSON.stringify(settings),
        taxType,
        calc.total_taxable,
        calc.total_cgst,
        calc.total_sgst,
        calc.total_igst,
        calc.total_gst,
        calc.grand_total,
        calc.amount_in_words,
        calc.cgst_in_words,
        calc.sgst_in_words,
        calc.igst_in_words,
        (payload.notes || '').trim(),
        user.id,
        user.name
      );
      invoiceId = Number(res.lastInsertRowid);
    }

    // Lock the invoice number permanently in registry
    db.prepare(`
      INSERT INTO invoice_number_registry (invoice_number, invoice_id, status, issued_by)
      VALUES (?, ?, 'ISSUED', ?)
    `).run(targetInvoiceNumber, invoiceId, user.id);

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (
        invoice_id, serial_no, product_id, product_name, hsn_code, gst_rate,
        quantity, rate, discount_type, discount_value, discount_per_unit,
        discounted_rate, taxable_amount, gst_amount, cgst_amount, sgst_amount,
        igst_amount, unit, final_amount, preferred_rack
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of calc.items) {
      const itemRes = insertItem.run(
        invoiceId,
        item.serial_no,
        item.product_id,
        item.product_name,
        item.hsn_code,
        item.gst_rate,
        item.quantity,
        item.rate,
        item.discount_type,
        item.discount_value,
        item.discount_per_unit,
        item.discounted_rate,
        item.taxable_amount,
        item.gst_amount,
        item.cgst_amount,
        item.sgst_amount,
        item.igst_amount,
        item.unit,
        item.final_amount, item.preferred_rack ?? null
      );

      const invoiceItemId = Number(itemRes.lastInsertRowid);

      // Allocate stock via FEFO if linked to a product in the master
      if (item.product_id) {
        allocateStockFEFO({
          invoiceId,
          invoiceItemId,
          productId: item.product_id,
          productName: item.product_name,
          quantityNeeded: item.quantity,
          preferredRack: item.preferred_rack,
          invoiceDate,
          userId: user.id,
          userName: user.name,
        });
      }
    }

    writeAuditLog(user.id, user.name, 'INVOICE_FINALIZED', 'invoice', invoiceId, {
      invoice_number: targetInvoiceNumber,
      buyer_name: payload.buyer_name.trim(),
      grand_total: calc.grand_total,
    });

    return invoiceId;
  });

  const finalizedId = tx();
  const hydrated = hydrateInvoice(finalizedId)!;

  // The invoice and stock transaction is already committed. PDF generation is a
  // separate I/O step, so never report finalization as failed after it has committed.
  // The authenticated PDF endpoint can generate and persist the document on demand.
  try {
    const pdfBuffer = await generateInvoicePdfBuffer(hydrated);
    const filename = `Solanki_Tax_Invoice_${hydrated.invoice_number}.pdf`;
    db.prepare(`
      INSERT INTO invoice_documents (invoice_id, filename, mime_type, pdf_data, generated_at)
      VALUES (?, ?, 'application/pdf', ?, datetime('now'))
      ON CONFLICT(invoice_id) DO UPDATE SET
        filename = excluded.filename,
        pdf_data = excluded.pdf_data,
        generated_at = datetime('now')
    `).run(finalizedId, filename, pdfBuffer);
  } catch (pdfError) {
    console.error('[Invoice PDF] Finalized invoice saved; PDF will be generated on download.', pdfError);
  }

  return hydrateInvoice(finalizedId)!;
}

/**
 * Edits an already-finalized invoice without changing its invoice number.
 * Previous invoice data, batch allocations and PDF are archived before stock is
 * reversed and reallocated. All database and stock changes are one transaction.
 */
export async function editFinalizedInvoice(
  invoiceId: number,
  payload: InvoicePayload,
  reason: string,
  user: UserProfile
): Promise<InvoiceRecord> {
  if (!reason || reason.trim().length < 3) {
    const err: any = new Error('Please provide a reason for editing this invoice (at least 3 characters).');
    err.statusCode = 400;
    throw err;
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  validatePayload({ ...payload, items }, true);
  for (const item of items) {
    if (item.product_id) {
      const product = db.prepare('SELECT id FROM products WHERE id = ? AND is_active=1').get(item.product_id);
      if (!product) {
        const err: any = new Error(`Selected product for "${item.product_name}" no longer exists.`);
        err.statusCode = 400;
        throw err;
      }
    }
  }

  const initial = hydrateInvoice(invoiceId);
  if (!initial) {
    const err: any = new Error('Invoice not found.');
    err.statusCode = 404;
    throw err;
  }
  if (initial.status !== 'FINALIZED') {
    const err: any = new Error('Only finalized invoices can be edited. Cancelled invoices are locked.');
    err.statusCode = 409;
    throw err;
  }

  let supplierSnapshot = initial.supplier_snapshot;
  try {
    const raw = db.prepare('SELECT supplier_snapshot_json FROM invoices WHERE id = ?').get(invoiceId) as
      | { supplier_snapshot_json: string }
      | undefined;
    if (raw?.supplier_snapshot_json) supplierSnapshot = JSON.parse(raw.supplier_snapshot_json);
  } catch {
    // Retain the already-hydrated snapshot if legacy JSON cannot be parsed.
  }
  const invoiceDate = (payload.invoice_date || '').trim() || initial.invoice_date;
  const buyerState = (payload.buyer_state || '').trim() || supplierSnapshot.state;
  const taxType = determineTaxType(supplierSnapshot.state, buyerState, payload.buyer_gstin, supplierSnapshot.gstin);
  const calc = calculateInvoiceTotals(items, taxType);

  const tx = db.transaction(() => {
    const current = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as any;
    if (!current || current.status !== 'FINALIZED') {
      const err: any = new Error('This invoice is no longer editable. Refresh Invoice History and try again.');
      err.statusCode = 409;
      throw err;
    }

    const previousInvoice = hydrateInvoice(invoiceId)!;
    const previousAllocations = db.prepare(
      'SELECT * FROM invoice_batch_allocations WHERE invoice_id = ? ORDER BY id'
    ).all(invoiceId);
    const previousPdf = db.prepare(
      'SELECT filename, pdf_data FROM invoice_documents WHERE invoice_id = ?'
    ).get(invoiceId) as { filename: string; pdf_data: Buffer } | undefined;
    const revisionNumber = Number((db.prepare(
      'SELECT COALESCE(MAX(revision_number), 0) + 1 AS next_revision FROM invoice_revisions WHERE invoice_id = ?'
    ).get(invoiceId) as { next_revision: number }).next_revision);

    db.prepare(`
      INSERT INTO invoice_revisions (
        invoice_id, revision_number, previous_invoice_json, previous_allocations_json,
        previous_pdf_filename, previous_pdf_data, edit_reason, edited_by, edited_by_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      invoiceId,
      revisionNumber,
      JSON.stringify(previousInvoice),
      JSON.stringify(previousAllocations),
      previousPdf?.filename ?? null,
      previousPdf?.pdf_data ?? null,
      reason.trim(),
      user.id,
      user.name
    );

    reverseInvoiceStockAllocationsForEdit({
      invoiceId,
      invoiceNumber: current.invoice_number,
      reason: reason.trim(),
      userId: user.id,
      userName: user.name,
    });

    // Old allocation rows are safely archived above and old item IDs are no longer
    // current. Remove them only after their full state has been captured.
    db.prepare('DELETE FROM invoice_batch_allocations WHERE invoice_id = ?').run(invoiceId);
    db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(invoiceId);
    db.prepare('DELETE FROM invoice_documents WHERE invoice_id = ?').run(invoiceId);

    const amountPaid = Number(current.amount_paid) || 0;
    const paymentStatus =
      amountPaid <= 0 ? 'UNPAID' : amountPaid + 0.005 >= calc.grand_total ? 'PAID' : 'PARTIAL';

    db.prepare(`
      UPDATE invoices SET
        invoice_date = ?,
        customer_id = ?,
        buyer_name = ?,
        buyer_address = ?,
        buyer_city = ?,
        buyer_state = ?,
        buyer_pin = ?,
        buyer_gstin = ?,
        buyer_pan = ?,
        buyer_phone = ?,
        order_no = ?,
        order_date = ?,
        delivery_challan_no = ?,
        delivery_challan_date = ?,
        tax_type = ?,
        total_taxable = ?,
        total_cgst = ?,
        total_sgst = ?,
        total_igst = ?,
        total_gst = ?,
        grand_total = ?,
        amount_in_words = ?,
        cgst_in_words = ?,
        sgst_in_words = ?,
        igst_in_words = ?,
        notes = ?,
        payment_status = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      invoiceDate,
      payload.customer_id ?? null,
      payload.buyer_name.trim(),
      (payload.buyer_address || '').trim(),
      (payload.buyer_city || '').trim(),
      buyerState,
      (payload.buyer_pin || '').trim(),
      (payload.buyer_gstin || '').trim().toUpperCase(),
      (payload.buyer_pan || '').trim().toUpperCase(),
      (payload.buyer_phone || '').trim(),
      (payload.order_no || '').trim(),
      (payload.order_date || '').trim(),
      (payload.delivery_challan_no || '').trim(),
      (payload.delivery_challan_date || '').trim(),
      taxType,
      calc.total_taxable,
      calc.total_cgst,
      calc.total_sgst,
      calc.total_igst,
      calc.total_gst,
      calc.grand_total,
      calc.amount_in_words,
      calc.cgst_in_words,
      calc.sgst_in_words,
      calc.igst_in_words,
      (payload.notes || '').trim(),
      paymentStatus,
      invoiceId
    );

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (
        invoice_id, serial_no, product_id, product_name, hsn_code, gst_rate,
        quantity, rate, discount_type, discount_value, discount_per_unit,
        discounted_rate, taxable_amount, gst_amount, cgst_amount, sgst_amount,
        igst_amount, unit, final_amount, preferred_rack
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of calc.items) {
      const inserted = insertItem.run(
        invoiceId, item.serial_no, item.product_id, item.product_name, item.hsn_code,
        item.gst_rate, item.quantity, item.rate, item.discount_type, item.discount_value,
        item.discount_per_unit, item.discounted_rate, item.taxable_amount, item.gst_amount,
        item.cgst_amount, item.sgst_amount, item.igst_amount, item.unit, item.final_amount, item.preferred_rack ?? null
      );
      if (item.product_id) {
        allocateStockFEFO({
          invoiceId,
          invoiceItemId: Number(inserted.lastInsertRowid),
          productId: item.product_id,
          productName: item.product_name,
          quantityNeeded: item.quantity,
          preferredRack: item.preferred_rack,
          invoiceDate,
          userId: user.id,
          userName: user.name,
        });
      }
    }

    writeAuditLog(user.id, user.name, 'INVOICE_EDITED', 'invoice', invoiceId, {
      invoice_number: current.invoice_number,
      revision_number: revisionNumber,
      reason: reason.trim(),
      previous_grand_total: current.grand_total,
      new_grand_total: calc.grand_total,
      previous_item_count: previousInvoice.items.length,
      new_item_count: calc.items.length,
    });
  });

  tx();
  const updated = hydrateInvoice(invoiceId)!;
  try {
    const pdfBuffer = await generateInvoicePdfBuffer(updated);
    db.prepare(`
      INSERT INTO invoice_documents (invoice_id, filename, mime_type, pdf_data, generated_at)
      VALUES (?, ?, 'application/pdf', ?, datetime('now'))
      ON CONFLICT(invoice_id) DO UPDATE SET
        filename = excluded.filename,
        pdf_data = excluded.pdf_data,
        generated_at = datetime('now')
    `).run(invoiceId, `Solanki_Tax_Invoice_${updated.invoice_number}.pdf`, pdfBuffer);
  } catch (pdfError) {
    console.error('[Invoice PDF] Invoice edit saved; updated PDF will be generated on download.', pdfError);
  }
  return hydrateInvoice(invoiceId)!;
}

export async function cancelInvoice(
  invoiceId: number,
  reason: string,
  user: UserProfile
): Promise<InvoiceRecord> {
  if (!reason || reason.trim().length < 3) {
    const err: any = new Error('Please provide a reason for cancelling this invoice.');
    err.statusCode = 400;
    throw err;
  }

  const tx = db.transaction(() => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as any;
    if (!inv) {
      const err: any = new Error('Invoice not found.');
      err.statusCode = 404;
      throw err;
    }
    if (inv.status !== 'FINALIZED') {
      const err: any = new Error('Only finalized invoices can be cancelled.');
      err.statusCode = 400;
      throw err;
    }

    // Reverse stock allocations atomically
    reverseInvoiceStockAllocations({
      invoiceId,
      invoiceNumber: inv.invoice_number,
      reason: reason.trim(),
      userId: user.id,
      userName: user.name,
    });

    // Update invoice status & preserve number permanently in registry as CANCELLED
    db.prepare(`
      UPDATE invoices
      SET status = 'CANCELLED',
          cancel_reason = ?,
          cancelled_at = datetime('now'),
          cancelled_by = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(reason.trim(), user.id, invoiceId);

    db.prepare(`
      UPDATE invoice_number_registry
      SET status = 'CANCELLED'
      WHERE invoice_number = ?
    `).run(inv.invoice_number);

    writeAuditLog(user.id, user.name, 'INVOICE_CANCELLED', 'invoice', invoiceId, {
      invoice_number: inv.invoice_number,
      reason: reason.trim(),
    });
  });

  tx();
  const updated = hydrateInvoice(invoiceId)!;

  // Cancellation and stock reversal are already committed. A PDF rendering failure
  // must not make the user think cancellation failed; the download endpoint retries it.
  try {
    const pdfBuffer = await generateInvoicePdfBuffer(updated);
    const filename = `Solanki_Tax_Invoice_${updated.invoice_number}_CANCELLED.pdf`;
    db.prepare(`
      INSERT INTO invoice_documents (invoice_id, filename, mime_type, pdf_data, generated_at)
      VALUES (?, ?, 'application/pdf', ?, datetime('now'))
      ON CONFLICT(invoice_id) DO UPDATE SET
        filename = excluded.filename,
        pdf_data = excluded.pdf_data,
        generated_at = datetime('now')
    `).run(invoiceId, filename, pdfBuffer);
  } catch (pdfError) {
    console.error('[Invoice PDF] Cancellation saved; cancelled PDF will be generated on download.', pdfError);
  }

  return hydrateInvoice(invoiceId)!;
}

/**
 * Remove a bill created in error, but never issued, paid or reported.
 * Ordinary cancellation remains the path for issued GST invoices.
 * The administrator must re-enter their password and confirm the external facts.
 */
export function deleteUnissuedInvoice(
  invoiceId: number,
  reason: unknown,
  confirmUnissued: unknown,
  adminPassword: unknown,
  user: UserProfile
): { invoice_number: number; stock_restored: boolean } {
  const reject = (message: string, statusCode: number): never => {
    throw Object.assign(new Error(message), { statusCode });
  };
  if (user.role !== 'ADMIN') reject('Administrator privileges are required.', 403);
  if (!Number.isSafeInteger(invoiceId) || invoiceId < 1) reject('Invalid invoice ID.', 400);
  if (confirmUnissued !== true) {
    reject('Confirm that the invoice was never issued, reported or paid before releasing its number.', 400);
  }
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 1000) {
    return reject('Enter a reason (3–1000 characters) for deleting this invoice.', 400);
  }
  const cleanReason = reason.trim();

  // Password failures must persist independently of the stock/deletion transaction.
  requireAdminPassword(user, adminPassword);

  return db.transaction(() => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as any;
    if (!inv) reject('Invoice not found.', 404);
    if (!['FINALIZED', 'CANCELLED'].includes(inv.status)) {
      reject('Only finalized or cancelled invoices can be removed using this action.', 400);
    }

    // Protect invoices with a payment, even if the recorded balance was later reset.
    const paidPreviously = db.prepare(`
      SELECT 1 FROM audit_logs
      WHERE entity_type = 'invoice' AND entity_id = ? AND action = 'PAYMENT_UPDATED'
        AND json_valid(details_json) AND CAST(json_extract(details_json, '$.amount_paid') AS REAL) > 0
      LIMIT 1
    `).get(String(invoiceId));
    if (Number(inv.amount_paid) > 0 || paidPreviously) {
      reject('An invoice with a recorded payment cannot have its bill number released. Use normal cancellation instead.', 409);
    }

    const registration = db.prepare('SELECT invoice_id, status FROM invoice_number_registry WHERE invoice_number = ?')
      .get(inv.invoice_number) as { invoice_id: number | null; status: string } | undefined;
    if (!registration || registration.invoice_id !== invoiceId ||
      registration.status !== (inv.status === 'FINALIZED' ? 'ISSUED' : 'CANCELLED')) {
      reject('The invoice number registry is inconsistent. No changes were made.', 409);
    }

    const active = db.prepare('SELECT COUNT(*) AS count FROM invoice_batch_allocations WHERE invoice_id = ? AND reversed = 0')
      .get(invoiceId) as { count: number };
    if (inv.status === 'CANCELLED' && active.count > 0) {
      reject('This cancelled invoice has unreversed stock. No changes were made.', 409);
    }

    if (inv.status === 'FINALIZED') {
      reverseInvoiceStockAllocations({
        invoiceId,
        invoiceNumber: inv.invoice_number,
        reason: cleanReason,
        userId: user.id,
        userName: user.name,
      });
    }

    // Audit and inventory movements remain, with the old invoice ID, even if
    // its bill number is subsequently allocated to a different invoice.
    writeAuditLog(user.id, user.name, 'UNISSUED_INVOICE_DELETED', 'invoice', invoiceId, {
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date,
      buyer_name: inv.buyer_name,
      grand_total: inv.grand_total,
      previous_status: inv.status,
      previous_cancel_reason: inv.cancel_reason,
      reason: cleanReason,
      confirmed_never_issued_reported_or_paid: true,
      stock_allocations_reversed: active.count,
    });
    db.prepare('DELETE FROM invoice_batch_allocations WHERE invoice_id = ?').run(invoiceId);
    db.prepare('DELETE FROM invoice_revisions WHERE invoice_id = ?').run(invoiceId);
    db.prepare('DELETE FROM invoice_number_registry WHERE invoice_number = ? AND invoice_id = ?').run(inv.invoice_number, invoiceId);
    // Invoice items and stored PDF cascade on invoice deletion.
    db.prepare('DELETE FROM invoices WHERE id = ?').run(invoiceId);
    return { invoice_number: Number(inv.invoice_number), stock_restored: active.count > 0 };
  }).immediate();
}

export function updateInvoicePayment(
  invoiceId: number,
  amountPaid: number,
  user: UserProfile
): InvoiceRecord {
  const inv = db.prepare('SELECT id, status, grand_total, invoice_number FROM invoices WHERE id = ?').get(invoiceId) as any;
  if (!inv) {
    const err: any = new Error('Invoice not found.');
    err.statusCode = 404;
    throw err;
  }
  if (inv.status !== 'FINALIZED') {
    const err: any = new Error('Payments can only be recorded on finalized invoices.');
    err.statusCode = 400;
    throw err;
  }

  const cleanPaid = round2(Math.max(0, Math.min(inv.grand_total, Number(amountPaid) || 0)));
  const paymentStatus =
    cleanPaid <= 0 ? 'UNPAID' : cleanPaid + 0.005 >= inv.grand_total ? 'PAID' : 'PARTIAL';

  db.prepare(`
    UPDATE invoices
    SET amount_paid = ?, payment_status = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(cleanPaid, paymentStatus, invoiceId);

  writeAuditLog(user.id, user.name, 'PAYMENT_UPDATED', 'invoice', invoiceId, {
    invoice_number: inv.invoice_number,
    amount_paid: cleanPaid,
    payment_status: paymentStatus,
  });

  return hydrateInvoice(invoiceId)!;
}
