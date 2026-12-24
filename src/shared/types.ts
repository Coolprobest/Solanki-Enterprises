export type UserRole = 'ADMIN' | 'EMPLOYEE';

export interface UserPermissions {
  canManageCustomers: boolean;
  canManageProducts: boolean;
  canRecordPurchases: boolean;
  canCancelInvoices: boolean;
  canEditInvoiceNumber: boolean;
  canAdjustStock: boolean;
  canViewReports: boolean;
}

export interface UserProfile {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  permissions: UserPermissions;
  is_active: boolean;
  created_at: string;
}

export interface BusinessSettings {
  id: number;
  business_name: string;
  subtitle: string;
  address: string;
  city: string;
  state: string;
  pin_code: string;
  phone: string;
  email: string;
  gstin: string;
  pan: string;
  bank_name: string;
  bank_branch: string;
  bank_account_no: string;
  bank_ifsc: string;
  starting_invoice_number: number;
  numbering_policy: 'CONTINUOUS' | 'FINANCIAL_YEAR';
  default_invoice_format: string;
  default_payment_terms: string;
  timezone: string;
  declaration: string;
}

export interface Customer {
  id: number;
  name: string;
  contact_person: string;
  billing_address: string;
  delivery_address: string;
  city: string;
  state: string;
  pin_code: string;
  gstin: string;
  pan: string;
  mobile: string;
  email: string;
  customer_type: string;
  notes: string;
  payment_terms: string;
  is_active: number;
  created_at: string;
  updated_at: string;
  // Computed summary fields when returned in lists
  invoice_count?: number;
  total_purchases?: number;
  last_purchase_date?: string | null;
}

export interface ProductBatch {
  id: number;
  product_id: number;
  batch_number: string;
  mfg_date: string | null;
  expiry_date: string | null;
  purchase_date: string;
  qty_received: number;
  qty_remaining: number;
  purchase_price: number;
  supplier_ref: string;
  purchase_id: number | null;
  status: 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED';
  rack_name?: string | null;
  pack_number?: number | null;
  is_expired?: boolean;
  days_to_expiry?: number | null;
}

export interface Product {
  id: number;
  name: string;
  description: string;
  category: string;
  hsn_code: string;
  gst_rate: number;
  unit: string;
  selling_price: number;
  purchase_price: number;
  min_stock_threshold: number;
  batch_tracking: number;
  expiry_tracking: number;
  is_active: number;
  created_at: string;
  updated_at: string;
  // Computed from backend inventory_batches
  available_stock: number;
  expired_stock: number;
  total_stock: number;
  nearest_expiry: string | null;
  active_batch_count: number;
  master_code?: string | null;
  supplier_code?: string | null;
  packing_code?: string | null;
  cas_number?: string | null;
  purity?: string | null;
  grade?: string | null;
  packing?: string | null;
  reference_price?: number | null;
  reference_price_is_por?: number;
  stock_provisional?: number;
  manufacturer?: string | null;
  rack_positions?: string;
  rack_tracked?: number;
  pickable_positions?: Array<{rack:string;number:number}>;
}

export type DiscountType = 'PERCENT' | 'FIXED';
export type TaxType = 'INTRA_STATE' | 'INTER_STATE';
export type InvoiceStatus = 'DRAFT' | 'FINALIZED' | 'CANCELLED';
export type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID';

export interface InvoiceItemInput {
  preferred_rack?: string | null;
  product_id: number | null;
  product_name: string;
  hsn_code: string;
  gst_rate: number;
  quantity: number;
  rate: number;
  discount_type: DiscountType;
  discount_value: number;
  unit: string;
}

export interface CalculatedInvoiceItem extends InvoiceItemInput {
  id?: number;
  serial_no: number;
  discount_per_unit: number;
  discounted_rate: number;
  taxable_amount: number;
  gst_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  final_amount: number;
}

export interface InvoiceRecord {
  id: number;
  invoice_number: number | null;
  invoice_date: string;
  status: InvoiceStatus;
  payment_status: PaymentStatus;
  amount_paid: number;
  customer_id: number | null;
  buyer_name: string;
  buyer_address: string;
  buyer_city: string;
  buyer_state: string;
  buyer_pin: string;
  buyer_gstin: string;
  buyer_pan: string;
  buyer_phone: string;
  order_no: string;
  order_date: string;
  delivery_challan_no: string;
  delivery_challan_date: string;
  supplier_snapshot: BusinessSettings;
  tax_type: TaxType;
  total_taxable: number;
  total_cgst: number;
  total_sgst: number;
  total_igst: number;
  total_gst: number;
  grand_total: number;
  amount_in_words: string;
  cgst_in_words: string;
  sgst_in_words: string;
  igst_in_words: string;
  notes: string;
  cancel_reason: string | null;
  cancelled_at: string | null;
  finalized_at: string | null;
  created_by: number | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  items: CalculatedInvoiceItem[];
  rack_allocations?: Array<{invoice_item_id:number; quantity_allocated:number; reversed:number; rack_name:string; pack_number:number}>;
  has_pdf?: boolean;
}

export interface PurchaseItemInput {
  product_id: number;
  product_name?: string;
  rack_positions?: string;
  rack_name?: string;
  rack_start?: string;
  hsn_code: string;
  quantity: number;
  purchase_rate: number;
  gst_rate: number;
  batch_number: string;
  mfg_date: string;
  expiry_date: string;
}

export interface PurchaseRecord {
  id: number;
  supplier_id: number | null;
  supplier_name: string;
  supplier_invoice_number: string;
  purchase_date: string;
  total_taxable: number;
  total_gst: number;
  total_amount: number;
  notes: string;
  created_by_name: string;
  created_at: string;
  items: Array<{
    id: number;
    product_id: number | null;
    product_name: string;
    hsn_code: string;
    quantity: number;
    purchase_rate: number;
    gst_rate: number;
    gst_amount: number;
    total_amount: number;
    batch_number: string;
    rack_positions?: string | null;
    mfg_date: string | null;
    expiry_date: string | null;
  }>;
}
