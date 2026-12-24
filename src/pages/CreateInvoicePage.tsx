import { invoiceProductFields } from '../shared/productCart.ts';
import { formatRackPositions, selectRackPositions } from '../shared/stockRegister.ts';
import { InvoiceRackAllocations } from '../components/InvoiceRackAllocations.tsx';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Trash2,
  Eye,
  Save,
  CheckCircle2,
  Download,
  Printer,
  UserPlus,
  AlertTriangle,
  X,
  RotateCcw,
  ChevronDown,
  Check,
} from 'lucide-react';
import { apiRequest, downloadInvoicePdf } from '../lib/api.ts';
import {
  calculateInvoiceTotals,
  determineTaxType,
  formatCompactNumber,
  formatINR,
  getTodayIST,
  INDIAN_STATES,
} from '../shared/gst.ts';
import type {
  BusinessSettings,
  Customer,
  DiscountType,
  InvoiceItemInput,
  InvoiceRecord,
  Product,
  UserProfile,
} from '../shared/types.ts';
import { InvoicePrintView } from '../components/InvoicePrintView.tsx';

interface CreateInvoicePageProps {
  user: UserProfile;
  settings: BusinessSettings;
  draftToEdit?: InvoiceRecord | null;
  initialCartItems?: InvoiceItemInput[] | null;
  onCartLoaded?: () => void;
  onDraftCleared?: () => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

const emptyLine = (): InvoiceItemInput => ({
  product_id: null,
  product_name: '',
  hsn_code: '',
  gst_rate: 0,
  quantity: 1,
  rate: 0,
  discount_type: 'PERCENT',
  discount_value: 0,
  unit: 'Lit',
});

export const CreateInvoicePage: React.FC<CreateInvoicePageProps> = ({
  user,
  settings,
  draftToEdit,
  initialCartItems,
  onCartLoaded,
  onDraftCleared,
  notify,
}) => {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [nextAutoNumber, setNextAutoNumber] = useState<number>(1);

  // Invoice header state
  const [draftId, setDraftId] = useState<number | null>(null);
  const [isEditingFinalized, setIsEditingFinalized] = useState(false);
  const [editReason, setEditReason] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(getTodayIST());
  const [orderNo, setOrderNo] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [challanNo, setChallanNo] = useState('');
  const [challanDate, setChallanDate] = useState('');
  const [notes, setNotes] = useState('');

  // Buyer snapshot fields (editable for this invoice without modifying customer master)
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [buyerAddress, setBuyerAddress] = useState('');
  const [buyerCity, setBuyerCity] = useState('');
  const [buyerState, setBuyerState] = useState(settings.state || 'Maharashtra');
  const [buyerPin, setBuyerPin] = useState('');
  const [buyerGstin, setBuyerGstin] = useState('');
  const [buyerPan, setBuyerPan] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');

  // Line items + autocomplete state
  const [items, setItems] = useState<InvoiceItemInput[]>(() => !draftToEdit && initialCartItems?.length ? initialCartItems : [emptyLine()]);
  const [activeProductRow, setActiveProductRow] = useState<number | null>(null);
  const [productFilterActive, setProductFilterActive] = useState(false);
  const [highlightedProductIdx, setHighlightedProductIdx] = useState(0);

  // Quick Add Customer Modal
  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
  const [newCust, setNewCust] = useState({
    name: '',
    contact_person: '',
    billing_address: '',
    city: 'Pune',
    state: 'Maharashtra',
    pin_code: '',
    gstin: '',
    pan: '',
    mobile: '',
    email: '',
  });
  const [savingNewCustomer, setSavingNewCustomer] = useState(false);

  // Actions / Preview / Finalized modal
  const [submitting, setSubmitting] = useState<'draft' | 'finalize' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [finalizedInvoice, setFinalizedInvoice] = useState<InvoiceRecord | null>(null);

  const canEditNumber = user.role === 'ADMIN' || user.permissions.canEditInvoiceNumber;
  const customerDropdownRef = useRef<HTMLDivElement>(null);
  const productAnchorRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const productInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const productMenuRef = useRef<HTMLDivElement | null>(null);

  const loadMasterData = useCallback(async (silentRefresh = false) => {
    try {
      const [custRes, prodRes, numRes] = await Promise.all([
        apiRequest<{ customers: Customer[] }>('/customers'),
        apiRequest<{ products: Product[] }>('/products'),
        apiRequest<{ next_invoice_number: number; today_ist: string }>('/invoices/next-number'),
      ]);
      setCustomers(custRes.customers);
      setProducts(prodRes.products);
      setNextAutoNumber(numRes.next_invoice_number);
      if (!silentRefresh && !draftToEdit) {
        setInvoiceNumber(String(numRes.next_invoice_number));
        setInvoiceDate(numRes.today_ist);
      }
    } catch (err: any) {
      if (!silentRefresh) {
        notify('error', err?.message || 'Failed to load billing master data.');
      }
    }
  }, [draftToEdit, notify]);

  useEffect(() => {
    loadMasterData(false);
  }, [loadMasterData]);

  // Keep product stock and customer catalog fresh if updated in another browser tab
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        loadMasterData(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [loadMasterData]);

  // The cart was handed off to a new invoice; clear it only after the editor mounts.
  useEffect(() => {
    if (!draftToEdit && initialCartItems?.length) onCartLoaded?.();
  }, [draftToEdit, initialCartItems, onCartLoaded]);

  // Load draft into editor when navigating from Invoice History
  useEffect(() => {
    if (draftToEdit) {
      setDraftId(draftToEdit.id);
      setIsEditingFinalized(draftToEdit.status === 'FINALIZED');
      setEditReason('');
      setInvoiceNumber(draftToEdit.invoice_number != null ? String(draftToEdit.invoice_number) : '');
      setInvoiceDate(draftToEdit.invoice_date || getTodayIST());
      setOrderNo(draftToEdit.order_no || '');
      setOrderDate(draftToEdit.order_date || '');
      setChallanNo(draftToEdit.delivery_challan_no || '');
      setChallanDate(draftToEdit.delivery_challan_date || '');
      setNotes(draftToEdit.notes || '');
      setCustomerId(draftToEdit.customer_id);
      setCustomerSearch(draftToEdit.buyer_name || '');
      setBuyerName(draftToEdit.buyer_name || '');
      setBuyerAddress(draftToEdit.buyer_address || '');
      setBuyerCity(draftToEdit.buyer_city || '');
      setBuyerState(draftToEdit.buyer_state || settings.state || 'Maharashtra');
      setBuyerPin(draftToEdit.buyer_pin || '');
      setBuyerGstin(draftToEdit.buyer_gstin || '');
      setBuyerPan(draftToEdit.buyer_pan || '');
      setBuyerPhone(draftToEdit.buyer_phone || '');
      setItems(
        draftToEdit.items.length > 0
          ? draftToEdit.items.map((it) => ({
              product_id: it.product_id,
              preferred_rack: it.preferred_rack ?? null,
              product_name: it.product_name,
              hsn_code: it.hsn_code,
              gst_rate: it.gst_rate,
              quantity: it.quantity,
              rate: it.rate,
              discount_type: it.discount_type,
              discount_value: it.discount_value,
              unit: it.unit,
            }))
          : [emptyLine()]
      );
    }
  }, [draftToEdit, settings.state]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (customerDropdownRef.current && !customerDropdownRef.current.contains(target)) {
        setShowCustomerDropdown(false);
      }
      if (activeProductRow !== null) {
        const anchor = productAnchorRefs.current[activeProductRow];
        const insideAnchor = anchor ? anchor.contains(target) : false;
        const insideMenu = productMenuRef.current ? productMenuRef.current.contains(target) : false;
        if (!insideAnchor && !insideMenu) {
          setActiveProductRow(null);
          setProductFilterActive(false);
        }
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [activeProductRow]);

  const productMap = useMemo(() => {
    const m = new Map<number, Product>();
    products.forEach((p) => m.set(p.id, p));
    return m;
  }, [products]);

  const sortedProducts = useMemo(() => {
    return [...products].sort((a, b) => {
      const aInStock = a.available_stock > 0 ? 0 : 1;
      const bInStock = b.available_stock > 0 ? 0 : 1;
      if (aInStock !== bInStock) return aInStock - bInStock;
      return a.name.localeCompare(b.name);
    });
  }, [products]);

  const activeSuggestions = useMemo(() => {
    if (activeProductRow === null) return [];
    const rowItem = items[activeProductRow];
    if (!rowItem) return [];
    const q = productFilterActive ? rowItem.product_name.trim().toLowerCase() : '';
    return sortedProducts
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.hsn_code.toLowerCase().includes(q) ||
          (p.master_code || '').toLowerCase().includes(q) ||
          (p.supplier_code || '').toLowerCase().includes(q) ||
          (p.packing_code || '').toLowerCase().includes(q) ||
          (p.cas_number || '').toLowerCase().includes(q) ||
          (p.packing || '').toLowerCase().includes(q) ||
          (p.grade || '').toLowerCase().includes(q) ||
          (p.purity || '').toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q) || (p.manufacturer || '').toLowerCase().includes(q) || (p.rack_positions || '').toLowerCase().includes(q)
      )
      .slice(0, 100);
  }, [activeProductRow, items, productFilterActive, sortedProducts]);

  useEffect(() => {
    setHighlightedProductIdx(0);
  }, [activeProductRow, activeSuggestions.length]);

  useLayoutEffect(() => {
    if (activeProductRow === null) return;
    const positionMenu = () => {
      const anchor = productAnchorRefs.current[activeProductRow];
      const menu = productMenuRef.current;
      if (!anchor || !menu) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const menuWidth = Math.min(Math.max(rect.width, 340), vw - 24);
      const left = Math.min(Math.max(12, rect.left), vw - menuWidth - 12);
      // Keep the search field visible: always open the menu below it.
      const top = Math.min(vh - 120, rect.bottom + 6);
      const availableBelow = Math.max(120, vh - top - 12);
      const options = menu.querySelector<HTMLElement>('[data-product-options]');

      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(top)}px`;
      menu.style.width = `${Math.round(menuWidth)}px`;
      menu.style.maxHeight = `${Math.round(availableBelow)}px`;
      if (options) options.style.maxHeight = `${Math.max(72, Math.min(256, availableBelow - 38))}px`;
    };

    positionMenu();
    window.addEventListener('scroll', positionMenu, true);
    window.addEventListener('resize', positionMenu);
    return () => {
      window.removeEventListener('scroll', positionMenu, true);
      window.removeEventListener('resize', positionMenu);
    };
  }, [activeProductRow, activeSuggestions.length]);

  const taxType = useMemo(
    () => determineTaxType(settings.state, buyerState, buyerGstin, settings.gstin),
    [settings.state, settings.gstin, buyerState, buyerGstin]
  );

  const calc = useMemo(() => calculateInvoiceTotals(items, taxType), [items, taxType]);

  // Stock warnings across all linked products (sums duplicate product rows)
  const stockWarnings = useMemo(() => {
    const requestedByProduct = new Map<number, number>();
    for (const it of items) {
      if (it.product_id) {
        requestedByProduct.set(
          it.product_id,
          (requestedByProduct.get(it.product_id) || 0) + (Number(it.quantity) || 0)
        );
      }
    }
    const warnings: Record<number, string> = {};
    requestedByProduct.forEach((reqQty, prodId) => {
      const p = productMap.get(prodId);
      if (p && reqQty > p.available_stock + 1e-9) {
        warnings[prodId] = `Requested ${formatCompactNumber(reqQty)} ${p.unit} exceeds available non-expired stock (${formatCompactNumber(p.available_stock)} ${p.unit})${
          p.expired_stock > 0 ? `; ${formatCompactNumber(p.expired_stock)} expired excluded` : ''
        }.`;
      }
    });
    return warnings;
  }, [items, productMap]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers.slice(0, 12);
    return customers
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.gstin.toLowerCase().includes(q) ||
          c.city.toLowerCase().includes(q) ||
          c.mobile.includes(q)
      )
      .slice(0, 12);
  }, [customers, customerSearch]);

  const selectCustomer = (c: Customer) => {
    setCustomerId(c.id);
    setCustomerSearch(c.name);
    setBuyerName(c.name);
    setBuyerAddress(c.billing_address || '');
    setBuyerCity(c.city || '');
    setBuyerState(c.state || settings.state || 'Maharashtra');
    setBuyerPin(c.pin_code || '');
    setBuyerGstin(c.gstin || '');
    setBuyerPan(c.pan || '');
    setBuyerPhone(c.mobile || '');
    setShowCustomerDropdown(false);
  };

  const updateItem = (idx: number, patch: Partial<InvoiceItemInput>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const selectProductForRow = (idx: number, p: Product) => {
    updateItem(idx, { ...invoiceProductFields(p), preferred_rack: null });
    setActiveProductRow(null);
    setProductFilterActive(false);
  };

  const addRow = () => setItems((prev) => [...prev, emptyLine()]);

  const removeRow = (idx: number) => {
    setItems((prev) => (prev.length === 1 ? [emptyLine()] : prev.filter((_, i) => i !== idx)));
  };

  const resetForm = async () => {
    setDraftId(null);
    setIsEditingFinalized(false);
    setEditReason('');
    setInvoiceNumber('');
    setFinalizedInvoice(null);
    setCustomerId(null);
    setCustomerSearch('');
    setBuyerName('');
    setBuyerAddress('');
    setBuyerCity('');
    setBuyerState(settings.state || 'Maharashtra');
    setBuyerPin('');
    setBuyerGstin('');
    setBuyerPan('');
    setBuyerPhone('');
    setOrderNo('');
    setOrderDate('');
    setChallanNo('');
    setChallanDate('');
    setNotes('');
    setItems([emptyLine()]);
    onDraftCleared?.();
    await loadMasterData();
  };

  const buildPayload = () => ({
    id: draftId,
    invoice_number: invoiceNumber.trim() ? Number(invoiceNumber) : null,
    invoice_date: invoiceDate,
    customer_id: customerId,
    buyer_name: buyerName,
    buyer_address: buyerAddress,
    buyer_city: buyerCity,
    buyer_state: buyerState,
    buyer_pin: buyerPin,
    buyer_gstin: buyerGstin,
    buyer_pan: buyerPan,
    buyer_phone: buyerPhone,
    order_no: orderNo,
    order_date: orderDate,
    delivery_challan_no: challanNo,
    delivery_challan_date: challanDate,
    notes,
    items: items.filter((i) => i.product_name.trim() !== ''),
  });

  const buildPreviewInvoice = (): InvoiceRecord => ({
    id: draftId || 0,
    invoice_number: invoiceNumber.trim() ? Number(invoiceNumber) : nextAutoNumber,
    invoice_date: invoiceDate,
    status: finalizedInvoice ? finalizedInvoice.status : 'DRAFT',
    payment_status: 'UNPAID',
    amount_paid: 0,
    customer_id: customerId,
    buyer_name: buyerName || 'Customer Name',
    buyer_address: buyerAddress,
    buyer_city: buyerCity,
    buyer_state: buyerState,
    buyer_pin: buyerPin,
    buyer_gstin: buyerGstin,
    buyer_pan: buyerPan,
    buyer_phone: buyerPhone,
    order_no: orderNo,
    order_date: orderDate,
    delivery_challan_no: challanNo,
    delivery_challan_date: challanDate,
    supplier_snapshot: settings,
    tax_type: taxType,
    total_taxable: calc.total_taxable,
    total_cgst: calc.total_cgst,
    total_sgst: calc.total_sgst,
    total_igst: calc.total_igst,
    total_gst: calc.total_gst,
    grand_total: calc.grand_total,
    amount_in_words: calc.amount_in_words,
    cgst_in_words: calc.cgst_in_words,
    sgst_in_words: calc.sgst_in_words,
    igst_in_words: calc.igst_in_words,
    notes,
    cancel_reason: null,
    cancelled_at: null,
    finalized_at: null,
    created_by: user.id,
    created_by_name: user.name,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    items: calc.items.filter((i) => i.product_name.trim() !== ''),
  });

  const handleSaveDraft = async () => {
    setSubmitting('draft');
    try {
      const res = await apiRequest<{ invoice: InvoiceRecord }>('/invoices/draft', {
        method: 'POST',
        body: buildPayload(),
      });
      setDraftId(res.invoice.id);
      notify('success', 'Draft saved. Stock and invoice numbering remain unaffected.');
    } catch (err: any) {
      notify('error', err?.message || 'Could not save draft.');
    } finally {
      setSubmitting(null);
    }
  };

  const handleFinalize = async () => {
    setSubmitting('finalize');
    try {
      const res = isEditingFinalized
        ? await apiRequest<{ invoice: InvoiceRecord }>(`/invoices/${draftId}/edit`, {
            method: 'PUT',
            body: { ...buildPayload(), reason: editReason },
          })
        : await apiRequest<{ invoice: InvoiceRecord }>('/invoices/finalize', {
            method: 'POST',
            body: buildPayload(),
          });
      setFinalizedInvoice(res.invoice);
      notify(
        'success',
        isEditingFinalized
          ? `Invoice #${res.invoice.invoice_number} updated. Stock and PDF have been reconciled.`
          : `Tax Invoice #${res.invoice.invoice_number} finalized, stock deducted, and PDF saved.`
      );
      await loadMasterData();
    } catch (err: any) {
      notify('error', err?.message || (isEditingFinalized ? 'Failed to update invoice.' : 'Failed to finalize invoice.'));
    } finally {
      setSubmitting(null);
    }
  };

  const handleCreateQuickCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNewCustomer(true);
    try {
      const res = await apiRequest<{ customer: Customer }>('/customers', {
        method: 'POST',
        body: newCust,
      });
      setCustomers((prev) => [...prev, res.customer].sort((a, b) => a.name.localeCompare(b.name)));
      selectCustomer(res.customer);
      setShowNewCustomerModal(false);
      setNewCust({
        name: '',
        contact_person: '',
        billing_address: '',
        city: 'Pune',
        state: 'Maharashtra',
        pin_code: '',
        gstin: '',
        pan: '',
        mobile: '',
        email: '',
      });
      notify('success', `Customer "${res.customer.name}" added and selected.`);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to add customer.');
    } finally {
      setSavingNewCustomer(false);
    }
  };

  // Post-finalization confirmation view with immediate PDF download, Print, and New Invoice
  if (finalizedInvoice) {
    return (
      <div className="space-y-4">
        <div className="no-print bg-white border border-emerald-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <h1 className="text-base font-semibold text-slate-900">
                Tax Invoice #{finalizedInvoice.invoice_number} {isEditingFinalized ? 'Updated' : 'Finalized'}
              </h1>
              <p className="text-xs text-slate-600 mt-0.5">
                Buyer: <strong>{finalizedInvoice.buyer_name}</strong> · Grand Total:{' '}
                <strong className="font-mono">{formatINR(finalizedInvoice.grand_total)}</strong> · Stock deducted via FEFO &amp; PDF archived.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                downloadInvoicePdf(
                  finalizedInvoice.id,
                  `Solanki_Tax_Invoice_${finalizedInvoice.invoice_number}.pdf`
                ).catch((e) => notify('error', e.message))
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              Download PDF
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              Print Invoice
            </button>
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Create Next Invoice (#{nextAutoNumber})
            </button>
          </div>
        </div>

        <InvoiceRackAllocations invoice={finalizedInvoice}/>
        <div className="overflow-x-auto bg-slate-200/70 p-4 rounded-lg border border-slate-200 print:p-0 print:bg-white print:border-0">
          <InvoicePrintView invoice={finalizedInvoice} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            {isEditingFinalized ? `Edit Finalized Invoice (#${invoiceNumber})` : draftId ? `Edit Draft Invoice (#${draftId})` : 'Create GST Tax Invoice'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Next automatic bill number: <strong className="font-mono text-slate-800">#{nextAutoNumber}</strong> ·{' '}
            Tax regime:{' '}
            <strong className="text-slate-800">
              {taxType === 'INTRA_STATE' ? 'Intra-State (CGST + SGST)' : 'Inter-State (IGST)'}
            </strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={resetForm}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Clear Form
          </button>
          {!isEditingFinalized && <button
            type="button"
            onClick={handleSaveDraft}
            disabled={submitting !== null}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {submitting === 'draft' ? 'Saving...' : 'Save as Draft'}
          </button>}
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            Preview Invoice
          </button>
          <button
            type="button"
            onClick={handleFinalize}
            disabled={submitting !== null}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting === 'finalize' ? (isEditingFinalized ? 'Saving Changes...' : 'Finalizing...') : (isEditingFinalized ? 'Save Invoice Changes' : 'Finalize Invoice')}
          </button>
        </div>
      </div>

      {isEditingFinalized && (
        <div className="no-print bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-2">
          <div className="text-sm font-semibold text-amber-900">Editing finalized invoice #{invoiceNumber}</div>
          <p className="text-xs text-amber-800">The invoice number will remain unchanged. The previous invoice, PDF and stock allocations will be retained in revision history, and stock will be reconciled when you save.</p>
          <label className="block text-xs font-medium text-amber-900">Reason for editing (required)</label>
          <textarea value={editReason} onChange={(e) => setEditReason(e.target.value)} rows={2} placeholder="E.g. Customer exchanged one product for another" className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm" />
        </div>
      )}

      {/* Main Billing Form */}
      <div className="no-print space-y-5">
        {/* Section A & B: Buyer & Invoice Details */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Customer / Buyer Card */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Buyer / Customer Details</h2>
              {(user.role === 'ADMIN' || user.permissions.canManageCustomers) && (
                <button
                  type="button"
                  onClick={() => setShowNewCustomerModal(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add New Customer
                </button>
              )}
            </div>

            {/* Searchable Customer Dropdown */}
            <div ref={customerDropdownRef} className="relative">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Search Saved Customer or Enter Buyer Name <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={buyerName}
                  onFocus={() => setShowCustomerDropdown(true)}
                  onChange={(e) => {
                    const v = e.target.value;
                    setBuyerName(v);
                    setCustomerSearch(v);
                    setShowCustomerDropdown(true);
                    if (!v.trim()) setCustomerId(null);
                  }}
                  placeholder="Type customer name, GSTIN, phone, or city..."
                  className="w-full rounded-md border border-slate-300 pl-3 pr-9 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="Toggle saved customers"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setCustomerSearch('');
                    setShowCustomerDropdown((prev) => !prev);
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              </div>
              {showCustomerDropdown && filteredCustomers.length > 0 && (
                <div className="absolute z-30 mt-1 w-full bg-white border border-slate-200 rounded-md shadow-lg max-h-60 overflow-y-auto divide-y divide-slate-100">
                  {filteredCustomers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectCustomer(c);
                      }}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 truncate">{c.name}</div>
                        <div className="text-xs text-slate-500 truncate">
                          {[c.city, c.state].filter(Boolean).join(', ')}
                          {c.mobile ? ` · ${c.mobile}` : ''}
                        </div>
                      </div>
                      {c.gstin && (
                        <span className="text-xs font-mono text-slate-600 shrink-0">{c.gstin}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Billing Address (Invoice-specific edits do not alter master record)
                </label>
                <input
                  type="text"
                  value={buyerAddress}
                  onChange={(e) => setBuyerAddress(e.target.value)}
                  placeholder="Street, building, area..."
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={buyerCity}
                  onChange={(e) => setBuyerCity(e.target.value)}
                  placeholder="Pune"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  State (Determines CGST/SGST vs IGST)
                </label>
                <select
                  value={buyerState}
                  onChange={(e) => setBuyerState(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm bg-white focus:outline-none focus:border-blue-600"
                >
                  {INDIAN_STATES.map((s) => (
                    <option key={s.code} value={s.name}>
                      {s.code} - {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Customer GSTIN</label>
                <input
                  type="text"
                  value={buyerGstin}
                  onChange={(e) => setBuyerGstin(e.target.value.toUpperCase())}
                  placeholder="27AAEFO1540R1ZW"
                  maxLength={15}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono uppercase focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">PIN Code</label>
                <input
                  type="text"
                  value={buyerPin}
                  onChange={(e) => setBuyerPin(e.target.value)}
                  placeholder="411001"
                  maxLength={10}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>
          </div>

          {/* Invoice & Order Metadata Card */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Invoice &amp; Dispatch Details</h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Bill / Invoice No.
                </label>
                <input
                  type="number"
                  min={1}
                  step={1}
                  disabled={isEditingFinalized || !canEditNumber}
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono font-semibold bg-white disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:border-blue-600"
                />
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {canEditNumber ? 'Auto-filled; editable for manual numbering' : 'Auto-assigned on finalize'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Invoice Date</label>
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Your Order No.</label>
                <input
                  type="text"
                  value={orderNo}
                  onChange={(e) => setOrderNo(e.target.value)}
                  placeholder="PO number"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Order Date</label>
                <input
                  type="date"
                  value={orderDate}
                  onChange={(e) => setOrderDate(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Challan No.</label>
                <input
                  type="text"
                  value={challanNo}
                  onChange={(e) => setChallanNo(e.target.value)}
                  placeholder="DC number"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Challan Date</label>
                <input
                  type="date"
                  value={challanDate}
                  onChange={(e) => setChallanDate(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Stock Warnings Banner */}
        {Object.keys(stockWarnings).length > 0 && (
          <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-700" />
              Insufficient Available Stock Warning
            </div>
            {Object.values(stockWarnings).map((msg, i) => (
              <div key={i} className="pl-5">
                {msg}
              </div>
            ))}
          </div>
        )}

        {/* Section C: Dynamic Product Table */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-visible">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-sm font-semibold text-slate-900">Invoice Line Items</h2>
              <span className="text-xs text-slate-500">
                {products.filter((p) => p.available_stock > 0).length} in stock · {products.length} catalog{' '}
                {products.length === 1 ? 'item' : 'items'}
              </span>
            </div>
            <button
              type="button"
              onClick={addRow}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Item Row
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-2 text-center w-9">No.</th>
                  <th className="py-2.5 px-2 text-left min-w-[230px]">Name of the Item</th>
                  <th className="py-2.5 px-2 text-left w-24">HSN</th>
                  <th className="py-2.5 px-2 text-right w-18">GST %</th>
                  <th className="py-2.5 px-2 text-right w-20">Qty</th>
                  <th className="py-2.5 px-2 text-right w-24">Rate (₹)</th>
                  <th className="py-2.5 px-2 text-left w-32">Discount</th>
                  <th className="py-2.5 px-2 text-right w-22">Dis Rate</th>
                  <th className="py-2.5 px-2 text-right w-24">Amount</th>
                  <th className="py-2.5 px-2 text-right w-22">GST Amt</th>
                  <th className="py-2.5 px-2 text-left w-20">Unit</th>
                  <th className="py-2.5 px-2 text-right w-26">Final Amt</th>
                  <th className="py-2.5 px-2 w-9"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {items.map((item, idx) => {
                  const rowCalc = calc.items[idx];
                  const linkedProduct = item.product_id ? productMap.get(item.product_id) : null;
                  const hasStockIssue = Boolean(item.product_id && stockWarnings[item.product_id]);

                  return (
                    <tr key={idx} className={hasStockIssue ? 'bg-amber-50/40' : 'bg-white'}>
                      <td className="py-2 px-2 text-center font-mono text-slate-500">{idx + 1}</td>

                      {/* Searchable Product Combobox (Portal Dropdown — Never Clipped) */}
                      <td className="py-1.5 px-2">
                        <div
                          ref={(el) => {
                            productAnchorRefs.current[idx] = el;
                          }}
                          className="relative"
                        >
                          <input
                            ref={(el) => {
                              productInputRefs.current[idx] = el;
                            }}
                            type="text"
                            value={item.product_name}
                            onFocus={() => {
                              setActiveProductRow(idx);
                              setProductFilterActive(false);
                            }}
                            onClick={() => {
                              if (activeProductRow !== idx) {
                                setActiveProductRow(idx);
                                setProductFilterActive(false);
                              }
                            }}
                            onChange={(e) => {
                              updateItem(idx, {
                                product_name: e.target.value,
                                product_id: null,
                                hsn_code: '',
                                gst_rate: 0,
                                rate: 0,
                              });
                              setActiveProductRow(idx);
                              setProductFilterActive(true);
                            }}
                            onKeyDown={(e) => {
                              if (activeProductRow !== idx) return;
                              if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                setHighlightedProductIdx((cur) =>
                                  activeSuggestions.length > 0 ? (cur + 1) % activeSuggestions.length : 0
                                );
                              } else if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                setHighlightedProductIdx((cur) =>
                                  activeSuggestions.length > 0
                                    ? (cur - 1 + activeSuggestions.length) % activeSuggestions.length
                                    : 0
                                );
                              } else if (e.key === 'Enter' && activeSuggestions[highlightedProductIdx]) {
                                e.preventDefault();
                                selectProductForRow(idx, activeSuggestions[highlightedProductIdx]);
                              } else if (e.key === 'Escape') {
                                setActiveProductRow(null);
                                setProductFilterActive(false);
                              }
                            }}
                            placeholder="Select or search product..."
                            className="w-full pl-2 pr-7 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label="Open product options"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              if (activeProductRow === idx) {
                                setActiveProductRow(null);
                                setProductFilterActive(false);
                              } else {
                                setActiveProductRow(idx);
                                setProductFilterActive(false);
                                productInputRefs.current[idx]?.focus();
                              }
                            }}
                            className="absolute right-1 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                          >
                            <ChevronDown
                              className={`w-3.5 h-3.5 transition-transform ${
                                activeProductRow === idx ? 'rotate-180 text-blue-700' : ''
                              }`}
                            />
                          </button>
                        </div>
                        {linkedProduct && (
                          <div
                            className={`text-[10px] mt-0.5 font-mono ${
                              hasStockIssue ? 'text-red-700 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            Avail: {formatCompactNumber(linkedProduct.available_stock)} {linkedProduct.unit}
                            {linkedProduct.expired_stock > 0 && ` (${linkedProduct.expired_stock} exp)`}
                            <div>Ref: {linkedProduct.reference_price_is_por ? 'POR' : linkedProduct.reference_price == null ? '—' : formatINR(linkedProduct.reference_price)}</div>
                            {linkedProduct.pickable_positions && linkedProduct.pickable_positions.length > 0 && !isEditingFinalized && <>
                              <label className="block text-xs font-semibold mt-2">Preferred rack
                                <select value={item.preferred_rack || ''} onChange={e=>updateItem(idx,{preferred_rack:e.target.value || null})} className="block w-full mt-1 bg-white border border-slate-400 rounded px-2 py-1 text-black text-xs">
                                  <option value="">Automatic (FEFO)</option>
                                  {[...new Set(linkedProduct.pickable_positions.map(p=>p.rack))].map(rack=><option key={rack} value={rack}>{rack}</option>)}
                                </select>
                              </label>
                              {Number.isSafeInteger(item.quantity) && item.quantity > 0 && (() => {
                                const consumed = new Set<string>();
                                const positions = linkedProduct.pickable_positions!;
                                for(const line of items.slice(0,idx).filter(line=>line.product_id===item.product_id)) {
                                  for(const pos of selectRackPositions(positions.filter(p=>!consumed.has(JSON.stringify([p.rack,p.number]))),line.quantity,line.preferred_rack)) consumed.add(JSON.stringify([pos.rack,pos.number]));
                                }
                                const pick = selectRackPositions(positions.filter(p=>!consumed.has(JSON.stringify([p.rack,p.number]))),item.quantity,item.preferred_rack);
                                return <div className="whitespace-normal break-words mt-1 font-semibold">Stock to retrieve: {pick.length ? formatRackPositions(pick) : 'No numbered packs available'}{pick.length < item.quantity ? ' (insufficient stock)' : ''}<div>Remaining stock: {formatCompactNumber(Math.max(0,linkedProduct.available_stock-consumed.size-item.quantity))} {linkedProduct.unit}</div></div>;
                              })()}
                            </>}
                            {isEditingFinalized && linkedProduct.rack_positions && <div>Rack allocation confirmed when the invoice is saved.</div>}
                          </div>
                        )}
                      </td>

                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={item.hsn_code || '—'}
                          readOnly
                          tabIndex={-1}
                          title="Auto-filled from Products catalog (read-only)"
                          className="w-full px-2 py-1.5 border border-slate-200 bg-slate-100/80 text-slate-600 rounded text-xs font-mono cursor-not-allowed focus:outline-none"
                        />
                      </td>

                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={`${formatCompactNumber(item.gst_rate)}%`}
                          readOnly
                          tabIndex={-1}
                          title="Auto-filled from Products catalog (read-only)"
                          className="w-full px-2 py-1.5 border border-slate-200 bg-slate-100/80 text-slate-600 rounded text-xs font-mono text-right cursor-not-allowed focus:outline-none"
                        />
                      </td>

                      <td className="py-1.5 px-1.5">
                        <input
                          type="number"
                          min={0}
                          step={linkedProduct?.rack_tracked ? 1 : "any"}
                          value={item.quantity}
                          onChange={(e) => updateItem(idx, { quantity: Number(e.target.value) })}
                          className={`w-full px-2 py-1.5 border rounded text-xs font-mono text-right focus:outline-none focus:border-blue-600 ${
                            hasStockIssue ? 'border-red-400 bg-red-50/40' : 'border-slate-300'
                          }`}
                        />
                      </td>

                      <td className="py-1.5 px-1.5">
                        <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={item.rate}
                            onChange={(e) => updateItem(idx, { rate: Math.max(0, Number(e.target.value) || 0) })}
                            title="Editable invoice rate; changes apply only to this invoice"
                            className="w-full px-2 py-1.5 border border-slate-400 bg-white text-black rounded text-xs font-mono text-right focus:outline-none focus:border-blue-700"
                          />
                      </td>

                      <td className="py-1.5 px-1.5">
                        <div className="flex items-center border border-slate-300 rounded overflow-hidden">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={item.discount_value}
                            onChange={(e) => updateItem(idx, { discount_value: Number(e.target.value) })}
                            className="w-full px-1.5 py-1.5 text-xs font-mono text-right focus:outline-none min-w-[44px]"
                          />
                          <select
                            value={item.discount_type}
                            onChange={(e) =>
                              updateItem(idx, { discount_type: e.target.value as DiscountType })
                            }
                            className="bg-slate-50 border-l border-slate-300 px-1 py-1.5 text-[11px] font-medium text-slate-700 focus:outline-none"
                          >
                            <option value="PERCENT">%</option>
                            <option value="FIXED">₹</option>
                          </select>
                        </div>
                      </td>

                      <td className="py-2 px-2 text-right font-mono text-slate-700">
                        {rowCalc.discounted_rate.toFixed(2)}
                      </td>

                      <td className="py-2 px-2 text-right font-mono font-medium text-slate-900">
                        {rowCalc.taxable_amount.toFixed(2)}
                      </td>

                      <td className="py-2 px-2 text-right font-mono text-slate-700">
                        {rowCalc.gst_amount.toFixed(2)}
                      </td>

                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={item.unit}
                          onChange={(e) => updateItem(idx, { unit: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-blue-600"
                        />
                      </td>

                      <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900">
                        {rowCalc.final_amount.toFixed(2)}
                      </td>

                      <td className="py-1.5 px-1.5 text-center">
                        <button
                          type="button"
                          onClick={() => removeRow(idx)}
                          className="text-slate-400 hover:text-red-600 p-1"
                          aria-label="Remove item row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Section D & E: Totals & GST Breakdown */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amount Payable in Words
              </label>
              <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-sm font-medium text-slate-900">
                {calc.amount_in_words}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Internal Notes (Optional)</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Payment remarks, dispatch instructions..."
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-2.5 text-sm tabular-nums">
            <div className="flex justify-between text-slate-600">
              <span>Total Taxable Value</span>
              <span className="font-mono font-medium text-slate-900">{formatINR(calc.total_taxable)}</span>
            </div>

            {taxType === 'INTRA_STATE' ? (
              <>
                <div className="flex justify-between text-slate-600">
                  <span>Total CGST</span>
                  <span className="font-mono text-slate-900">{formatINR(calc.total_cgst)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Total SGST</span>
                  <span className="font-mono text-slate-900">{formatINR(calc.total_sgst)}</span>
                </div>
              </>
            ) : (
              <div className="flex justify-between text-slate-600">
                <span>Total IGST</span>
                <span className="font-mono text-slate-900">{formatINR(calc.total_igst)}</span>
              </div>
            )}

            <div className="flex justify-between text-slate-600 pt-1 border-t border-slate-100">
              <span>Total GST</span>
              <span className="font-mono font-medium text-slate-900">{formatINR(calc.total_gst)}</span>
            </div>

            <div className="flex justify-between items-baseline pt-2.5 border-t border-slate-200">
              <span className="font-semibold text-slate-900">Grand Total (Incl. GST)</span>
              <span className="text-lg font-bold font-mono text-blue-800">{formatINR(calc.grand_total)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Preview Invoice Modal */}
      {previewOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 overflow-y-auto p-4 print:p-0 print:bg-white print:static">
          <div className="no-print max-w-[220mm] mx-auto mb-3 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-sm font-semibold text-slate-900">
              Tax Invoice Preview (Matches Final A4 PDF)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
              >
                <X className="w-3.5 h-3.5" />
                Close
              </button>
            </div>
          </div>
          <InvoicePrintView invoice={buildPreviewInvoice()} />
        </div>
      )}

      {/* Quick Add Customer Modal */}
      {showNewCustomerModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Add New Customer</h3>
              <button
                type="button"
                onClick={() => setShowNewCustomerModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateQuickCustomer} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer / Business Name <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newCust.name}
                  onChange={(e) => setNewCust({ ...newCust, name: e.target.value })}
                  placeholder="e.g., Omkar Enterprises"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                  <input
                    type="text"
                    value={newCust.gstin}
                    onChange={(e) => setNewCust({ ...newCust, gstin: e.target.value.toUpperCase() })}
                    placeholder="27AAEFO1540R1ZW"
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Mobile</label>
                  <input
                    type="text"
                    value={newCust.mobile}
                    onChange={(e) => setNewCust({ ...newCust, mobile: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Billing Address</label>
                <input
                  type="text"
                  value={newCust.billing_address}
                  onChange={(e) => setNewCust({ ...newCust, billing_address: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                  <input
                    type="text"
                    value={newCust.city}
                    onChange={(e) => setNewCust({ ...newCust, city: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">State</label>
                  <select
                    value={newCust.state}
                    onChange={(e) => setNewCust({ ...newCust, state: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm bg-white"
                  >
                    {INDIAN_STATES.map((s) => (
                      <option key={s.code} value={s.name}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">PIN Code</label>
                  <input
                    type="text"
                    value={newCust.pin_code}
                    onChange={(e) => setNewCust({ ...newCust, pin_code: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowNewCustomerModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingNewCustomer}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingNewCustomer ? 'Saving...' : 'Save & Select Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Portal Product Selector Dropdown (renders above table overflow clipping) */}
      {activeProductRow !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={productMenuRef}
            className="no-print fixed z-[100] bg-white border border-slate-300 rounded-md shadow-xl overflow-hidden"
          >
            <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
              <span>Catalog Products ({activeSuggestions.length})</span>
              <span>Stock shown is available non-expired</span>
            </div>
            {activeSuggestions.length === 0 ? (
              <div className="px-3 py-3 text-xs text-slate-500">
                {products.length === 0
                  ? 'No products in catalog yet. Add products under Products or type a custom item name.'
                  : 'No matching catalog product. Keep typing to enter a custom line item.'}
              </div>
            ) : (
              <div data-product-options className="overflow-y-auto divide-y divide-slate-100">
                {activeSuggestions.map((p, sIdx) => {
                  const isSelected = items[activeProductRow]?.product_id === p.id;
                  const isHighlighted = sIdx === highlightedProductIdx;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onMouseEnter={() => setHighlightedProductIdx(sIdx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectProductForRow(activeProductRow, p);
                      }}
                      className={`w-full text-left px-3 py-2 flex items-start justify-between gap-3 transition-colors ${
                        isHighlighted ? 'bg-blue-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex items-start gap-1.5">
                        <div className="w-3.5 pt-0.5 shrink-0">
                          {isSelected && <Check className="w-3.5 h-3.5 text-blue-700" />}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 whitespace-normal break-words">{p.name} {p.packing ? `· ${p.packing}` : ''}</div>
                          <div className="text-[11px] text-slate-500 font-mono whitespace-normal break-words">
                            {[p.grade,p.manufacturer,p.purity ? `Purity: ${p.purity}` : ''].filter(Boolean).join(' · ')} · HSN {p.hsn_code || '—'} · GST {p.gst_rate}% · Ref {p.reference_price_is_por ? 'POR' : p.reference_price == null ? '—' : formatINR(p.reference_price)}
                            {p.rack_positions && <div>Rack: {p.rack_positions}</div>}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-mono shrink-0 ${
                          p.available_stock <= 0
                            ? 'text-red-700 font-semibold'
                            : p.available_stock <= p.min_stock_threshold
                            ? 'text-amber-700 font-semibold'
                            : 'text-emerald-700 font-medium'
                        }`}
                      >
                        {formatCompactNumber(p.available_stock)} {p.unit}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
