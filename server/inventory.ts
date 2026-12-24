import { parseRackPositions, formatRackPositions, preferRack, type RackPosition } from '../src/shared/stockRegister.ts';
import { db, writeAuditLog } from './db.ts';
import { getTodayIST, round2, roundQuantity } from '../src/shared/gst.ts';
import type { ProductBatch } from '../src/shared/types.ts';

export interface ProductStockSummary {
  available_stock: number;
  expired_stock: number;
  total_stock: number;
  nearest_expiry: string | null;
  active_batch_count: number;
}

export function getProductStockSummary(productId: number, todayIST = getTodayIST()): ProductStockSummary {
  const rows = db.prepare(`
    SELECT id, qty_remaining, expiry_date, status
    FROM inventory_batches
    WHERE product_id = ? AND qty_remaining > 0
    ORDER BY
      CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END ASC,
      expiry_date ASC,
      purchase_date ASC,
      id ASC
  `).all(productId) as Array<{
    id: number;
    qty_remaining: number;
    expiry_date: string | null;
    status: string;
  }>;

  let available = 0;
  let expired = 0;
  let nearestExpiry: string | null = null;
  let activeCount = 0;

  for (const b of rows) {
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
    available_stock: roundQuantity(available),
    expired_stock: roundQuantity(expired),
    total_stock: roundQuantity(available + expired),
    nearest_expiry: nearestExpiry,
    active_batch_count: activeCount,
  };
}

export function getProductBatches(productId: number, todayIST = getTodayIST()): ProductBatch[] {
  const rows = db.prepare(`
    SELECT * FROM inventory_batches
    WHERE product_id = ?
    ORDER BY
      CASE WHEN qty_remaining > 0 THEN 0 ELSE 1 END ASC,
      CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END ASC,
      expiry_date ASC,
      purchase_date ASC,
      id ASC
  `).all(productId) as any[];

  const todayMs = new Date(`${todayIST}T00:00:00Z`).getTime();

  return rows.map((b) => {
    const hasExpiry = Boolean(b.expiry_date && b.expiry_date.trim() !== '');
    const isExpired = hasExpiry && b.expiry_date < todayIST;
    let daysToExpiry: number | null = null;
    if (hasExpiry) {
      const expMs = new Date(`${b.expiry_date}T00:00:00Z`).getTime();
      daysToExpiry = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));
    }
    const effectiveStatus = b.qty_remaining <= 0 ? 'EXHAUSTED' : isExpired ? 'EXPIRED' : 'ACTIVE';
    return {
      ...b,
      status: effectiveStatus,
      is_expired: isExpired,
      days_to_expiry: daysToExpiry,
    };
  });
}

export function getPickableRackPositions(productId: number): RackPosition[] {
  return db.prepare(`SELECT rack_name AS rack, pack_number AS number FROM inventory_batches
    WHERE product_id = ? AND qty_remaining > 0 AND rack_name IS NOT NULL AND status = 'ACTIVE'
      AND (expiry_date IS NULL OR expiry_date = '' OR expiry_date >= ?)
    ORDER BY CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END,
      expiry_date, purchase_date, id`).all(productId,getTodayIST()) as RackPosition[];
}
export function getRackPositions(productId: number): string {
  const positions = db.prepare('SELECT rack_name AS rack, pack_number AS number FROM inventory_batches WHERE product_id = ? AND qty_remaining > 0 AND rack_name IS NOT NULL ORDER BY rack_name, pack_number').all(productId) as RackPosition[];
  return formatRackPositions(positions);
}

function rackError(message: string): never {
  throw Object.assign(new Error(message), {statusCode: 400});
}

export function createNumberedStock(params: Parameters<typeof createBatchFromPurchase>[0], locations: unknown): void {
  let positions: RackPosition[];
  try { positions = parseRackPositions(locations, params.quantity); }
  catch (err: any) { rackError(err.message); }
  const occupied = db.prepare('SELECT id FROM inventory_batches WHERE rack_name = ? COLLATE NOCASE AND pack_number = ? AND qty_remaining > 0');
  for (const pos of positions) {
    if (occupied.get(pos.rack, pos.number)) rackError(`Rack position ${pos.rack} ${pos.number} is already occupied.`);
    createBatchFromPurchase({...params, quantity:1, rackName:pos.rack, packNumber:pos.number});
  }
  db.prepare('UPDATE products SET rack_tracked=1 WHERE id=?').run(params.productId);
}

function assertRestorableRack(batchId: number): void {
  const b = db.prepare('SELECT b.rack_name, b.pack_number, p.is_active FROM inventory_batches b JOIN products p ON p.id=b.product_id WHERE b.id = ?').get(batchId) as any;
  if (b && !b.is_active) rackError('This invoice belongs to an archived stock master. Its stock cannot be restored into the current master.');
  if (b?.rack_name && db.prepare('SELECT id FROM inventory_batches WHERE rack_name = ? COLLATE NOCASE AND pack_number = ? AND qty_remaining > 0 AND id != ?').get(b.rack_name, b.pack_number, batchId)) {
    rackError(`Cannot restore ${b.rack_name} ${b.pack_number}: another pack now occupies this position. Resolve the rack conflict first.`);
  }
}

export function createBatchFromPurchase(params: {
  productId: number;
  batchNumber: string;
  mfgDate?: string | null;
  expiryDate?: string | null;
  purchaseDate: string;
  quantity: number;
  purchasePrice: number;
  supplierRef: string;
  purchaseId?: number | null;
  movementType: 'PURCHASE' | 'OPENING_STOCK';
  userId: number | null;
  userName: string;
  reason?: string;
  rackName?: string;
  packNumber?: number;
}): number {
  const todayIST = getTodayIST();
  const cleanExpiry = params.expiryDate && params.expiryDate.trim() ? params.expiryDate.trim() : null;
  const cleanMfg = params.mfgDate && params.mfgDate.trim() ? params.mfgDate.trim() : null;
  const status = cleanExpiry && cleanExpiry < todayIST ? 'EXPIRED' : 'ACTIVE';

  const res = db.prepare(`
    INSERT INTO inventory_batches (
      product_id, batch_number, mfg_date, expiry_date, purchase_date,
      qty_received, qty_remaining, purchase_price, supplier_ref, purchase_id, status, rack_name, pack_number
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.productId,
    (params.batchNumber || '').trim() || `BATCH-${params.purchaseDate.replace(/-/g, '')}`,
    cleanMfg,
    cleanExpiry,
    params.purchaseDate,
    roundQuantity(params.quantity),
    roundQuantity(params.quantity),
    round2(params.purchasePrice),
    params.supplierRef,
    params.purchaseId ?? null,
    status, params.rackName ?? null, params.packNumber ?? null
  );

  const batchId = Number(res.lastInsertRowid);

  db.prepare(`
    INSERT INTO stock_movements (
      product_id, batch_id, movement_type, quantity_change,
      reference_type, reference_id, reason, created_by, created_by_name
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.productId,
    batchId,
    params.movementType,
    roundQuantity(params.quantity),
    params.purchaseId ? 'PURCHASE' : 'OPENING_STOCK',
    params.purchaseId ?? batchId,
    params.reason || `Stock received (${params.supplierRef})`,
    params.userId,
    params.userName
  );

  return batchId;
}

/**
 * Allocates stock for an invoice item strictly using FEFO (First Expiry, First Out).
 * Excludes expired batches by default and strictly prevents negative stock.
 * Must be called inside a DB transaction.
 */
export function allocateStockFEFO(params: {
  invoiceId: number;
  invoiceItemId: number;
  productId: number;
  productName: string;
  quantityNeeded: number;
  preferredRack?: string | null;
  invoiceDate: string;
  userId: number | null;
  userName: string;
}): Array<{ batchId: number; batchNumber: string; allocated: number }> {
  const todayIST = getTodayIST();
  // Use the later of invoiceDate or todayIST? Actually prevent allocating any batch already expired today (or by invoice date)
  const expiryCutoff = todayIST;

  const activeBatches = db.prepare(`
    SELECT id, batch_number, qty_remaining, expiry_date, rack_name, pack_number
    FROM inventory_batches
    WHERE product_id = ?
      AND qty_remaining > 0
      AND status = 'ACTIVE'
      AND (expiry_date IS NULL OR expiry_date = '' OR expiry_date >= ?)
    ORDER BY
      CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END ASC,
      expiry_date ASC,
      purchase_date ASC,
      id ASC
  `).all(params.productId, expiryCutoff) as Array<{
    id: number;
    batch_number: string;
    qty_remaining: number;
    expiry_date: string | null;
    rack_name: string | null;
    pack_number: number | null;
  }>;

  const totalAvailable = roundQuantity(activeBatches.reduce((sum, b) => sum + b.qty_remaining, 0));
  const needed = roundQuantity(params.quantityNeeded);

  if (totalAvailable + 1e-9 < needed) {
    const expiredRow = db.prepare(`
      SELECT COALESCE(SUM(qty_remaining), 0) as expired_qty
      FROM inventory_batches
      WHERE product_id = ? AND qty_remaining > 0
        AND expiry_date IS NOT NULL AND expiry_date != '' AND expiry_date < ?
    `).get(params.productId, expiryCutoff) as { expired_qty: number };

    const expiredNote =
      expiredRow.expired_qty > 0
        ? ` (${roundQuantity(expiredRow.expired_qty)} unit(s) exist in expired batches and cannot be allocated)`
        : '';

    const err: any = new Error(
      `Insufficient non-expired stock for "${params.productName}". Requested: ${needed}, Available: ${totalAvailable}${expiredNote}.`
    );
    err.statusCode = 400;
    err.code = 'INSUFFICIENT_STOCK';
    throw err;
  }

  const product = db.prepare('SELECT is_active, rack_tracked FROM products WHERE id = ?').get(params.productId) as any;
  if (!product?.is_active) rackError('This archived product cannot be used for new stock deductions.');
  if ((product.rack_tracked || activeBatches.some(b => b.rack_name)) && !Number.isSafeInteger(params.quantityNeeded)) rackError('Numbered stock must be sold in whole packs.');
  let remainingToAllocate = needed;
  const allocations: Array<{ batchId: number; batchNumber: string; allocated: number }> = [];

  for (const batch of preferRack(activeBatches, params.preferredRack, b => b.rack_name)) {
    if (remainingToAllocate <= 1e-9) break;
    const take = roundQuantity(Math.min(batch.qty_remaining, remainingToAllocate));
    if(batch.rack_name && take !== 1) rackError('Numbered packs cannot be partially allocated.');
    const newRemaining = roundQuantity(Math.max(0, batch.qty_remaining - take));
    const newStatus = newRemaining <= 1e-9 ? 'EXHAUSTED' : 'ACTIVE';

    db.prepare(`
      UPDATE inventory_batches
      SET qty_remaining = ?, status = ?
      WHERE id = ?
    `).run(newRemaining, newStatus, batch.id);

    db.prepare(`
      INSERT INTO invoice_batch_allocations (
        invoice_id, invoice_item_id, product_id, batch_id, batch_number, quantity_allocated, reversed
      ) VALUES (?, ?, ?, ?, ?, ?, 0)
    `).run(
      params.invoiceId,
      params.invoiceItemId,
      params.productId,
      batch.id,
      batch.rack_name ? `${batch.rack_name} ${batch.pack_number}` : batch.batch_number,
      take
    );

    db.prepare(`
      INSERT INTO stock_movements (
        product_id, batch_id, movement_type, quantity_change,
        reference_type, reference_id, reason, created_by, created_by_name
      ) VALUES (?, ?, 'INVOICE_DEDUCTION', ?, 'INVOICE', ?, ?, ?, ?)
    `).run(
      params.productId,
      batch.id,
      -take,
      params.invoiceId,
      `Allocated from ${batch.rack_name ? `${batch.rack_name} ${batch.pack_number}` : batch.batch_number} for invoice`,
      params.userId,
      params.userName
    );

    allocations.push({
      batchId: batch.id,
      batchNumber: batch.batch_number,
      allocated: take,
    });

    remainingToAllocate = roundQuantity(remainingToAllocate - take);
  }

  return allocations;
}

/**
 * Reverses all batch allocations when a finalized invoice is cancelled.
 * Must be called inside a DB transaction.
 */
export function reverseInvoiceStockAllocations(params: {
  invoiceId: number;
  invoiceNumber: number;
  reason: string;
  userId: number | null;
  userName: string;
}): void {
  const todayIST = getTodayIST();
  const allocations = db.prepare(`
    SELECT a.*, b.expiry_date, b.qty_remaining
    FROM invoice_batch_allocations a
    JOIN inventory_batches b ON b.id = a.batch_id
    WHERE a.invoice_id = ? AND a.reversed = 0
  `).all(params.invoiceId) as Array<{
    id: number;
    product_id: number;
    batch_id: number;
    batch_number: string;
    quantity_allocated: number;
    expiry_date: string | null;
    qty_remaining: number;
  }>;

  for (const alloc of allocations) {
    assertRestorableRack(alloc.batch_id);
    const newQty = roundQuantity(alloc.qty_remaining + alloc.quantity_allocated);
    const isExpired = Boolean(alloc.expiry_date && alloc.expiry_date < todayIST);
    const newStatus = isExpired ? 'EXPIRED' : 'ACTIVE';

    db.prepare(`
      UPDATE inventory_batches
      SET qty_remaining = ?, status = ?
      WHERE id = ?
    `).run(newQty, newStatus, alloc.batch_id);

    db.prepare(`
      UPDATE invoice_batch_allocations
      SET reversed = 1
      WHERE id = ?
    `).run(alloc.id);

    db.prepare(`
      INSERT INTO stock_movements (
        product_id, batch_id, movement_type, quantity_change,
        reference_type, reference_id, reason, created_by, created_by_name
      ) VALUES (?, ?, 'INVOICE_REVERSAL', ?, 'INVOICE_CANCEL', ?, ?, ?, ?)
    `).run(
      alloc.product_id,
      alloc.batch_id,
      alloc.quantity_allocated,
      params.invoiceId,
      `Stock reversed from cancelled Invoice #${params.invoiceNumber}: ${params.reason}`,
      params.userId,
      params.userName
    );
  }
}

/**
 * Reverses active allocations before an already-finalized invoice is edited.
 * The caller must preserve allocation rows in the revision snapshot before invoking.
 * Must be called inside the invoice edit transaction.
 */
export function reverseInvoiceStockAllocationsForEdit(params: {
  invoiceId: number;
  invoiceNumber: number;
  reason: string;
  userId: number | null;
  userName: string;
}): void {
  const todayIST = getTodayIST();
  const allocations = db.prepare(`
    SELECT a.*, b.expiry_date, b.qty_remaining
    FROM invoice_batch_allocations a
    JOIN inventory_batches b ON b.id = a.batch_id
    WHERE a.invoice_id = ? AND a.reversed = 0
  `).all(params.invoiceId) as Array<{
    id: number;
    product_id: number;
    batch_id: number;
    batch_number: string;
    quantity_allocated: number;
    expiry_date: string | null;
    qty_remaining: number;
  }>;

  for (const alloc of allocations) {
    assertRestorableRack(alloc.batch_id);
    const nextQty = roundQuantity(alloc.qty_remaining + alloc.quantity_allocated);
    const expired = Boolean(alloc.expiry_date && alloc.expiry_date < todayIST);
    db.prepare('UPDATE inventory_batches SET qty_remaining = ?, status = ? WHERE id = ?').run(
      nextQty,
      expired ? 'EXPIRED' : nextQty <= 0 ? 'EXHAUSTED' : 'ACTIVE',
      alloc.batch_id
    );
    db.prepare('UPDATE invoice_batch_allocations SET reversed = 1 WHERE id = ?').run(alloc.id);
    db.prepare(`
      INSERT INTO stock_movements (
        product_id, batch_id, movement_type, quantity_change,
        reference_type, reference_id, reason, created_by, created_by_name
      ) VALUES (?, ?, 'INVOICE_REVERSAL', ?, 'INVOICE_EDIT', ?, ?, ?, ?)
    `).run(
      alloc.product_id,
      alloc.batch_id,
      alloc.quantity_allocated,
      params.invoiceId,
      `Stock returned while editing Invoice #${params.invoiceNumber}: ${params.reason}`,
      params.userId,
      params.userName
    );
  }
}

export function adjustProductStock(params: {
  productId: number;
  batchId?: number | null;
  quantityChange: number;
  batchNumber?: string;
  rackPositions?: string;
  expiryDate?: string | null;
  purchasePrice?: number;
  reason: string;
  userId: number;
  userName: string;
}): void {
  const change = roundQuantity(params.quantityChange);
  if (!Number.isFinite(change)) {
    const err: any = new Error('Adjustment quantity must be a finite number.');
    err.statusCode = 400;
    throw err;
  }
  if (change === 0) {
    const err: any = new Error('Adjustment quantity cannot be zero.');
    err.statusCode = 400;
    throw err;
  }
  if (!params.reason || params.reason.trim().length < 3) {
    const err: any = new Error('Please provide a clear reason for this stock adjustment.');
    err.statusCode = 400;
    throw err;
  }

  const tx = db.transaction(() => {
    const product = db.prepare('SELECT id, name, purchase_price, rack_tracked, is_active FROM products WHERE id = ?').get(params.productId) as any;
    if (!product) {
      const err: any = new Error('Product not found.');
      err.statusCode = 404;
      throw err;
    }

    if (!product.is_active) rackError('Archived product cannot be adjusted.');
    if (product.rack_tracked && !Number.isSafeInteger(params.quantityChange)) rackError('Numbered stock requires whole packs.');
    const todayIST = getTodayIST();

    if (params.batchId) {
      const batch = db.prepare('SELECT * FROM inventory_batches WHERE id = ? AND product_id = ?').get(
        params.batchId,
        params.productId
      ) as any;
      if (!batch) {
        const err: any = new Error('Selected batch not found for this product.');
        err.statusCode = 404;
        throw err;
      }
      if (batch.rack_name && (change !== -1 || batch.qty_remaining !== 1)) rackError('Select one occupied numbered pack to remove. To add stock, enter new rack numbers.');
      if (product.rack_tracked && change > 0) rackError('To add stock, select New Batch and enter rack numbers.');
      const nextQty = roundQuantity(batch.qty_remaining + change);
      if (nextQty < 0) {
        const err: any = new Error(`Adjustment would make batch ${batch.batch_number} stock negative (current: ${batch.qty_remaining}).`);
        err.statusCode = 400;
        throw err;
      }
      const isExpired = Boolean(batch.expiry_date && batch.expiry_date < todayIST);
      const nextStatus = nextQty <= 0 ? 'EXHAUSTED' : isExpired ? 'EXPIRED' : 'ACTIVE';
      db.prepare('UPDATE inventory_batches SET qty_remaining = ?, status = ? WHERE id = ?').run(
        nextQty,
        nextStatus,
        batch.id
      );
      db.prepare(`
        INSERT INTO stock_movements (
          product_id, batch_id, movement_type, quantity_change,
          reference_type, reference_id, reason, created_by, created_by_name
        ) VALUES (?, ?, 'ADJUSTMENT', ?, 'MANUAL_ADJUSTMENT', ?, ?, ?, ?)
      `).run(params.productId, batch.id, change, batch.id, params.reason.trim(), params.userId, params.userName);
    } else if (change > 0) {
      createNumberedStock({
        productId: params.productId,
        batchNumber: (params.batchNumber || '').trim() || `ADJ-${todayIST.replace(/-/g, '')}`,
        expiryDate: params.expiryDate || null,
        purchaseDate: todayIST,
        quantity: change,
        purchasePrice: params.purchasePrice ?? product.purchase_price ?? 0,
        supplierRef: 'Stock Adjustment',
        movementType: 'OPENING_STOCK',
        userId: params.userId,
        userName: params.userName,
        reason: params.reason.trim(),
      }, params.rackPositions);
    } else {
      // Negative adjustment without specifying a batch: deduct using FEFO from active batches
      const needed = Math.abs(change);
      const summary = getProductStockSummary(params.productId, todayIST);
      if (summary.available_stock + 1e-9 < needed) {
        const err: any = new Error(
          `Cannot deduct ${needed}; only ${summary.available_stock} non-expired units available.`
        );
        err.statusCode = 400;
        throw err;
      }
      const batches = db.prepare(`
        SELECT id, batch_number, qty_remaining, rack_name, pack_number
        FROM inventory_batches
        WHERE product_id = ? AND qty_remaining > 0 AND status = 'ACTIVE'
          AND (expiry_date IS NULL OR expiry_date = '' OR expiry_date >= ?)
        ORDER BY
          CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END ASC,
          expiry_date ASC, id ASC
      `).all(params.productId, todayIST) as any[];

      let rem = needed;
      for (const b of batches) {
        if (rem <= 1e-9) break;
        const take = roundQuantity(Math.min(b.qty_remaining, rem));
        if (b.rack_name && take !== 1) rackError('Numbered stock must be removed in whole packs.');
        const nextQty = roundQuantity(b.qty_remaining - take);
        db.prepare('UPDATE inventory_batches SET qty_remaining = ?, status = ? WHERE id = ?').run(
          nextQty,
          nextQty <= 0 ? 'EXHAUSTED' : 'ACTIVE',
          b.id
        );
        db.prepare(`
          INSERT INTO stock_movements (
            product_id, batch_id, movement_type, quantity_change,
            reference_type, reference_id, reason, created_by, created_by_name
          ) VALUES (?, ?, 'ADJUSTMENT', ?, 'MANUAL_ADJUSTMENT', ?, ?, ?, ?)
        `).run(params.productId, b.id, -take, b.id, params.reason.trim(), params.userId, params.userName);
        rem = roundQuantity(rem - take);
      }
    }

    writeAuditLog(params.userId, params.userName, 'STOCK_ADJUSTMENT', 'product', params.productId, {
      batchId: params.batchId ?? null,
      quantityChange: change,
      reason: params.reason.trim(),
    });
  });

  tx();
}
