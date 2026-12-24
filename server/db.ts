import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const defaultDbDir = path.resolve(process.cwd(), 'data');
export const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(defaultDbDir, 'solanki_billing.db');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = FULL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('ADMIN', 'EMPLOYEE')) DEFAULT 'EMPLOYEE',
      permissions_json TEXT NOT NULL DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,
      reset_token_hash TEXT,
      reset_token_expires TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS login_attempts (
      email TEXT NOT NULL COLLATE NOCASE,
      ip_address TEXT NOT NULL,
      failure_count INTEGER NOT NULL DEFAULT 0,
      window_started_at TEXT NOT NULL,
      locked_until TEXT,
      PRIMARY KEY (email, ip_address)
    );

    CREATE TABLE IF NOT EXISTS business_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      business_name TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      pin_code TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      gstin TEXT NOT NULL,
      pan TEXT NOT NULL,
      bank_name TEXT NOT NULL,
      bank_branch TEXT NOT NULL,
      bank_account_no TEXT NOT NULL,
      bank_ifsc TEXT NOT NULL,
      starting_invoice_number INTEGER NOT NULL DEFAULT 1,
      numbering_policy TEXT NOT NULL DEFAULT 'CONTINUOUS',
      default_invoice_format TEXT NOT NULL DEFAULT 'SOLANKI_A4',
      default_payment_terms TEXT NOT NULL DEFAULT 'Immediate',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      declaration TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL DEFAULT '',
      billing_address TEXT NOT NULL DEFAULT '',
      delivery_address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'Maharashtra',
      pin_code TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      pan TEXT NOT NULL DEFAULT '',
      mobile TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      customer_type TEXT NOT NULL DEFAULT 'Regular',
      notes TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Immediate',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_gstin ON customers(gstin);
    CREATE INDEX IF NOT EXISTS idx_customers_city ON customers(city);

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Laboratory Chemicals',
      hsn_code TEXT NOT NULL DEFAULT '',
      gst_rate REAL NOT NULL DEFAULT 18,
      unit TEXT NOT NULL DEFAULT 'Lit',
      selling_price REAL NOT NULL DEFAULT 0,
      purchase_price REAL NOT NULL DEFAULT 0,
      min_stock_threshold REAL NOT NULL DEFAULT 5,
      batch_tracking INTEGER NOT NULL DEFAULT 1,
      expiry_tracking INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
    CREATE INDEX IF NOT EXISTS idx_products_hsn ON products(hsn_code);
    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      contact_person TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER REFERENCES suppliers(id),
      supplier_name TEXT NOT NULL,
      supplier_invoice_number TEXT NOT NULL,
      purchase_date TEXT NOT NULL,
      total_taxable REAL NOT NULL DEFAULT 0,
      total_gst REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(supplier_name COLLATE NOCASE, supplier_invoice_number COLLATE NOCASE)
    );
    CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(purchase_date);

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      hsn_code TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL,
      purchase_rate REAL NOT NULL,
      gst_rate REAL NOT NULL DEFAULT 18,
      gst_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      batch_number TEXT NOT NULL DEFAULT '',
      mfg_date TEXT,
      expiry_date TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id);
    CREATE INDEX IF NOT EXISTS idx_purchase_items_product ON purchase_items(product_id);

    CREATE TABLE IF NOT EXISTS inventory_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_number TEXT NOT NULL DEFAULT 'DEFAULT',
      mfg_date TEXT,
      expiry_date TEXT,
      purchase_date TEXT NOT NULL,
      qty_received REAL NOT NULL,
      qty_remaining REAL NOT NULL,
      purchase_price REAL NOT NULL DEFAULT 0,
      supplier_ref TEXT NOT NULL DEFAULT '',
      purchase_id INTEGER REFERENCES purchases(id),
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'EXHAUSTED', 'EXPIRED')) DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_batches_product ON inventory_batches(product_id, status, expiry_date);

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_id INTEGER REFERENCES inventory_batches(id),
      movement_type TEXT NOT NULL CHECK(movement_type IN ('PURCHASE', 'INVOICE_DEDUCTION', 'INVOICE_REVERSAL', 'ADJUSTMENT', 'OPENING_STOCK')),
      quantity_change REAL NOT NULL,
      reference_type TEXT NOT NULL DEFAULT '',
      reference_id INTEGER,
      reason TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(product_id, created_at);

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number INTEGER UNIQUE,
      invoice_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('DRAFT', 'FINALIZED', 'CANCELLED')) DEFAULT 'DRAFT',
      payment_status TEXT NOT NULL CHECK(payment_status IN ('UNPAID', 'PARTIAL', 'PAID')) DEFAULT 'UNPAID',
      amount_paid REAL NOT NULL DEFAULT 0,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      buyer_name TEXT NOT NULL,
      buyer_address TEXT NOT NULL DEFAULT '',
      buyer_city TEXT NOT NULL DEFAULT '',
      buyer_state TEXT NOT NULL DEFAULT 'Maharashtra',
      buyer_pin TEXT NOT NULL DEFAULT '',
      buyer_gstin TEXT NOT NULL DEFAULT '',
      buyer_pan TEXT NOT NULL DEFAULT '',
      buyer_phone TEXT NOT NULL DEFAULT '',
      order_no TEXT NOT NULL DEFAULT '',
      order_date TEXT NOT NULL DEFAULT '',
      delivery_challan_no TEXT NOT NULL DEFAULT '',
      delivery_challan_date TEXT NOT NULL DEFAULT '',
      supplier_snapshot_json TEXT NOT NULL,
      tax_type TEXT NOT NULL CHECK(tax_type IN ('INTRA_STATE', 'INTER_STATE')) DEFAULT 'INTRA_STATE',
      total_taxable REAL NOT NULL DEFAULT 0,
      total_cgst REAL NOT NULL DEFAULT 0,
      total_sgst REAL NOT NULL DEFAULT 0,
      total_igst REAL NOT NULL DEFAULT 0,
      total_gst REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      amount_in_words TEXT NOT NULL DEFAULT '',
      cgst_in_words TEXT NOT NULL DEFAULT '',
      sgst_in_words TEXT NOT NULL DEFAULT '',
      igst_in_words TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      cancel_reason TEXT,
      cancelled_at TEXT,
      cancelled_by INTEGER REFERENCES users(id),
      finalized_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date);
    CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      serial_no INTEGER NOT NULL,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      hsn_code TEXT NOT NULL DEFAULT '',
      gst_rate REAL NOT NULL DEFAULT 0,
      quantity REAL NOT NULL,
      rate REAL NOT NULL,
      discount_type TEXT NOT NULL CHECK(discount_type IN ('PERCENT', 'FIXED')) DEFAULT 'PERCENT',
      discount_value REAL NOT NULL DEFAULT 0,
      discount_per_unit REAL NOT NULL DEFAULT 0,
      discounted_rate REAL NOT NULL,
      taxable_amount REAL NOT NULL,
      gst_amount REAL NOT NULL,
      cgst_amount REAL NOT NULL DEFAULT 0,
      sgst_amount REAL NOT NULL DEFAULT 0,
      igst_amount REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Lit',
      final_amount REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_invoice_items_product ON invoice_items(product_id);

    CREATE TABLE IF NOT EXISTS invoice_number_registry (
      invoice_number INTEGER PRIMARY KEY,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      status TEXT NOT NULL CHECK(status IN ('ISSUED', 'CANCELLED')) DEFAULT 'ISSUED',
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      issued_by INTEGER REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS invoice_batch_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id),
      invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_id INTEGER NOT NULL REFERENCES inventory_batches(id),
      batch_number TEXT NOT NULL DEFAULT '',
      quantity_allocated REAL NOT NULL,
      reversed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_allocations_invoice ON invoice_batch_allocations(invoice_id);

    CREATE TABLE IF NOT EXISTS invoice_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/pdf',
      pdf_data BLOB NOT NULL,
      generated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invoice_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id),
      revision_number INTEGER NOT NULL,
      previous_invoice_json TEXT NOT NULL,
      previous_allocations_json TEXT NOT NULL DEFAULT '[]',
      previous_pdf_filename TEXT,
      previous_pdf_data BLOB,
      edit_reason TEXT NOT NULL,
      edited_by INTEGER REFERENCES users(id),
      edited_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(invoice_id, revision_number)
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_revisions_invoice ON invoice_revisions(invoice_id, revision_number);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      user_name TEXT NOT NULL DEFAULT 'System',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
  `);

  // Phase 6 product master fields: preserve supplier identity, pack variants and reference pricing.
  const productColumns = new Set(
    (db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>).map((column) => column.name)
  );
  const productMigrations: Array<[string, string]> = [
    ['master_code', 'TEXT'],
    ['supplier_code', 'TEXT'],
    ['packing_code', 'TEXT'],
    ['cas_number', 'TEXT'],
    ['purity', 'TEXT'],
    ['grade', 'TEXT'],
    ['packing', 'TEXT'],
    ['reference_price', 'REAL'],
    ['reference_price_is_por', 'INTEGER NOT NULL DEFAULT 0'],
    ['stock_provisional', 'INTEGER NOT NULL DEFAULT 0'],
    ['manufacturer', 'TEXT'],
    ['physical_stock_key', 'TEXT'],
    ['rack_tracked', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [column, definition] of productMigrations) {
    if (!productColumns.has(column)) {
      db.exec(`ALTER TABLE products ADD COLUMN ${column} ${definition}`);
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_master_code
    ON products(master_code) WHERE master_code IS NOT NULL AND master_code != '';
    CREATE INDEX IF NOT EXISTS idx_products_supplier_code ON products(supplier_code);
    CREATE INDEX IF NOT EXISTS idx_products_cas_number ON products(cas_number);
    CREATE INDEX IF NOT EXISTS idx_products_packing_code ON products(packing_code);
  `);

  // Phase 7: numbered physical packs. A numbered batch represents one pack.
  const addColumn = (table: string, col: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>;
    if (!columns.some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${definition}`);
  };
  addColumn('inventory_batches', 'rack_name', 'TEXT');
  addColumn('inventory_batches', 'pack_number', 'INTEGER');
  addColumn('purchase_items', 'rack_positions', 'TEXT');
  addColumn('invoice_items', 'preferred_rack', 'TEXT');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_occupied_rack_pack
      ON inventory_batches(rack_name COLLATE NOCASE, pack_number)
      WHERE rack_name IS NOT NULL AND pack_number IS NOT NULL AND qty_remaining > 0;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_physical_stock_key
      ON products(physical_stock_key) WHERE physical_stock_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS historical_stock_register (
      identity TEXT PRIMARY KEY, row_json TEXT NOT NULL, imported_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Seed default Solanki Enterprises business settings if absent
  const existingSettings = db.prepare('SELECT id FROM business_settings WHERE id = 1').get();
  if (!existingSettings) {
    db.prepare(`
      INSERT INTO business_settings (
        id, business_name, subtitle, address, city, state, pin_code,
        phone, email, gstin, pan,
        bank_name, bank_branch, bank_account_no, bank_ifsc,
        starting_invoice_number, numbering_policy, default_invoice_format,
        default_payment_terms, timezone, declaration
      ) VALUES (
        1,
        'SOLANKI ENTERPRISES',
        'Suppliers: All types of Laboratory Chemicals, Glasswares',
        '5, Deccan Tower, 14 Sholapur Road, Opp. Pulgate Post Office, Pulgate Pune 411 001',
        'Pune',
        'Maharashtra',
        '411001',
        '9823091030, 020-26362716',
        'solanki.eprs@gmail.com',
        '27ACQPS5411H1ZA',
        'ACQPS5411H',
        'HDFC Bank',
        'HDFC Bank Camp Branch',
        '08378020000096',
        'HDFC0000837',
        1,
        'CONTINUOUS',
        'SOLANKI_A4',
        'Immediate',
        'Asia/Kolkata',
        'We hereby declare that this invoice shows the actual price of the goods described and all particulars are true and correct.'
      )
    `).run();
  }

  // Seed default categories and trading units
  const defaultCategories = [
    'Laboratory Chemicals',
    'Solvents',
    'Acids & Bases',
    'Glassware',
    'Lab Consumables',
    'Indicators & Stains',
    'Salts & Reagents',
  ];
  const insertCat = db.prepare('INSERT OR IGNORE INTO product_categories (name) VALUES (?)');
  for (const cat of defaultCategories) insertCat.run(cat);

  const defaultUnits = ['Kg', 'Gm', 'Litre', 'Lit', 'ml', 'Pieces', 'Bottles', 'Packs', 'Pack', 'Boxes', 'Drum'];
  const insertUnit = db.prepare('INSERT OR IGNORE INTO product_units (name) VALUES (?)');
  for (const unit of defaultUnits) insertUnit.run(unit);
}

export function writeAuditLog(
  userId: number | null,
  userName: string,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown> = {}
): void {
  db.prepare(`
    INSERT INTO audit_logs (user_id, user_name, action, entity_type, entity_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, userName || 'System', action, entityType, String(entityId), JSON.stringify(details));
}
