import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Plus, Edit2, Eye, Upload, Download, X } from 'lucide-react';
import { apiRequest, exportRowsToExcel } from '../lib/api.ts';
import { formatCompactNumber, formatDateIN, formatINR, INDIAN_STATES } from '../shared/gst.ts';
import type { Customer, UserProfile } from '../shared/types.ts';
import { ImportModal, type ImportColumnDef } from '../components/ImportModal.tsx';

interface CustomersPageProps {
  user: UserProfile;
  initialCustomerId?: number | null;
  onViewInvoice: (invoiceId: number) => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

const emptyForm = {
  name: '',
  contact_person: '',
  billing_address: '',
  delivery_address: '',
  city: 'Pune',
  state: 'Maharashtra',
  pin_code: '',
  gstin: '',
  pan: '',
  mobile: '',
  email: '',
  customer_type: 'Regular',
  payment_terms: 'Immediate',
  notes: '',
};

const CUSTOMER_IMPORT_COLUMNS: ImportColumnDef[] = [
  { key: 'name', label: 'Customer Name', required: true, example: 'Omkar Enterprises' },
  { key: 'contact_person', label: 'Contact Person', example: 'Rajesh Deshmukh' },
  { key: 'billing_address', label: 'Billing Address', example: 'Plot 12, MIDC Bhosari' },
  { key: 'city', label: 'City', example: 'Pune' },
  { key: 'state', label: 'State', example: 'Maharashtra' },
  { key: 'pin_code', label: 'PIN Code', example: '411026' },
  { key: 'gstin', label: 'GSTIN', example: '27AAEFO1540R1ZW' },
  { key: 'pan', label: 'PAN', example: 'AAEFO1540R' },
  { key: 'mobile', label: 'Mobile', example: '9823000001' },
  { key: 'email', label: 'Email', example: 'purchase@omkarenterprises.in' },
  { key: 'payment_terms', label: 'Payment Terms', example: '30 Days' },
];

export const CustomersPage: React.FC<CustomersPageProps> = ({
  user,
  initialCustomerId,
  onViewInvoice,
  notify,
}) => {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);

  const [detailData, setDetailData] = useState<any | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const canManage = user.role === 'ADMIN' || user.permissions.canManageCustomers;

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await apiRequest<{ customers: Customer[] }>(`/customers${q}`);
      setCustomers(res.customers);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load customers.');
    } finally {
      setLoading(false);
    }
  }, [search, notify]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  const openDetail = useCallback(
    async (id: number) => {
      try {
        const res = await apiRequest(`/customers/${id}`);
        setDetailData(res);
      } catch (err: any) {
        notify('error', err?.message || 'Failed to load customer details.');
      }
    },
    [notify]
  );

  useEffect(() => {
    if (initialCustomerId) {
      openDetail(initialCustomerId);
    }
  }, [initialCustomerId, openDetail]);

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setFormOpen(true);
  };

  const openEdit = (c: Customer) => {
    setEditingId(c.id);
    setForm({
      name: c.name,
      contact_person: c.contact_person,
      billing_address: c.billing_address,
      delivery_address: c.delivery_address,
      city: c.city,
      state: c.state || 'Maharashtra',
      pin_code: c.pin_code,
      gstin: c.gstin,
      pan: c.pan,
      mobile: c.mobile,
      email: c.email,
      customer_type: c.customer_type || 'Regular',
      payment_terms: c.payment_terms || 'Immediate',
      notes: c.notes,
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingId) {
        await apiRequest(`/customers/${editingId}`, { method: 'PUT', body: form });
        notify('success', 'Customer updated. Historical invoices remain unchanged.');
      } else {
        await apiRequest('/customers', { method: 'POST', body: form });
        notify('success', 'Customer added successfully.');
      }
      setFormOpen(false);
      loadCustomers();
      if (detailData?.customer?.id === editingId && editingId) {
        openDetail(editingId);
      }
    } catch (err: any) {
      notify('error', err?.message || 'Failed to save customer.');
    } finally {
      setSaving(false);
    }
  };

  const existingCustomerNames = useMemo(
    () => new Set(customers.map((c) => c.name.trim().toLowerCase())),
    [customers]
  );

  const handleExport = () => {
    const rows = customers.map((c) => ({
      'Customer Name': c.name,
      'Contact Person': c.contact_person,
      'Billing Address': c.billing_address,
      'Delivery Address': c.delivery_address,
      City: c.city,
      State: c.state,
      'PIN Code': c.pin_code,
      GSTIN: c.gstin,
      PAN: c.pan,
      Mobile: c.mobile,
      Email: c.email,
      Type: c.customer_type,
      'Payment Terms': c.payment_terms,
      'Total Purchases (INR)': c.total_purchases ?? 0,
      'Invoice Count': c.invoice_count ?? 0,
    }));
    exportRowsToExcel(rows, 'Solanki_Customers.xlsx', 'Customers');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Customers</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Customer master directory linked to GST invoices and purchase history
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Excel/CSV
            </button>
          )}
          <button
            type="button"
            onClick={handleExport}
            disabled={customers.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
          </button>
          {canManage && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
            >
              <Plus className="w-4 h-4" />
              Add Customer
            </button>
          )}
        </div>
      </div>

      {/* Search */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by customer name, GSTIN, mobile, or city..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
        </div>
      </div>

      {/* Customers Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Customer / Business</th>
                <th className="py-2.5 px-4 text-left font-medium">GSTIN</th>
                <th className="py-2.5 px-4 text-left font-medium">City / State</th>
                <th className="py-2.5 px-4 text-left font-medium">Contact</th>
                <th className="py-2.5 px-4 text-right font-medium">Invoices</th>
                <th className="py-2.5 px-4 text-right font-medium">Total Purchases</th>
                <th className="py-2.5 px-4 text-left font-medium">Last Purchase</th>
                <th className="py-2.5 px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 tabular-nums">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    Loading customers...
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No customers found. Add your first customer or import via Excel/CSV.
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{c.name}</div>
                      {c.contact_person && (
                        <div className="text-[11px] text-slate-500">{c.contact_person}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{c.gstin || '—'}</td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {[c.city, c.state].filter(Boolean).join(', ')}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      <div>{c.mobile || '—'}</div>
                      {c.email && <div className="text-[11px] text-slate-400">{c.email}</div>}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono">{c.invoice_count ?? 0}</td>
                    <td className="py-2.5 px-4 text-right font-mono font-medium text-slate-900">
                      {formatINR(c.total_purchases ?? 0)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {c.last_purchase_date ? formatDateIN(c.last_purchase_date) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDetail(c.id)}
                          className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                          title="View Customer Profile & History"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => openEdit(c)}
                            className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                            title="Edit Customer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Customer Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 my-8">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingId ? 'Edit Customer' : 'Add New Customer'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer / Business Name <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Contact Person</label>
                <input
                  type="text"
                  value={form.contact_person}
                  onChange={(e) => setForm({ ...form, contact_person: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Customer Type</label>
                <select
                  value={form.customer_type}
                  onChange={(e) => setForm({ ...form, customer_type: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm bg-white"
                >
                  <option value="Regular">Regular / B2B</option>
                  <option value="Laboratory">Laboratory / R&amp;D</option>
                  <option value="Institution">Educational Institution</option>
                  <option value="Distributor">Distributor / Trader</option>
                  <option value="Industrial">Industrial Buyer</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                <input
                  type="text"
                  value={form.gstin}
                  onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                  maxLength={15}
                  placeholder="27AAEFO1540R1ZW"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">PAN</label>
                <input
                  type="text"
                  value={form.pan}
                  onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })}
                  maxLength={10}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mobile Number</label>
                <input
                  type="text"
                  value={form.mobile}
                  onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Billing Address</label>
                <textarea
                  rows={2}
                  value={form.billing_address}
                  onChange={(e) => setForm({ ...form, billing_address: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Address</label>
                <textarea
                  rows={2}
                  value={form.delivery_address}
                  onChange={(e) => setForm({ ...form, delivery_address: e.target.value })}
                  placeholder="Leave blank if same as billing address"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State</label>
                <select
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm bg-white"
                >
                  {INDIAN_STATES.map((s) => (
                    <option key={s.code} value={s.name}>
                      {s.code} - {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">PIN Code</label>
                <input
                  type="text"
                  value={form.pin_code}
                  onChange={(e) => setForm({ ...form, pin_code: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payment Terms</label>
                <input
                  type="text"
                  value={form.payment_terms}
                  onChange={(e) => setForm({ ...form, payment_terms: e.target.value })}
                  placeholder="Immediate / 15 Days / 30 Days"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Customer Detail Drawer / Modal */}
      {detailData && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/50">
          <div className="bg-white w-full max-w-3xl h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between sticky top-0 bg-white z-10">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{detailData.customer.name}</h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  GSTIN: {detailData.customer.gstin || 'N/A'} · {[detailData.customer.city, detailData.customer.state].filter(Boolean).join(', ')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {canManage && (
                  <button
                    type="button"
                    onClick={() => openEdit(detailData.customer)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Edit
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailData(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Total Purchases</div>
                  <div className="text-base font-semibold font-mono text-slate-900 mt-0.5">
                    {formatINR(detailData.summary.total_purchases)}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Finalized Invoices</div>
                  <div className="text-base font-semibold font-mono text-slate-900 mt-0.5">
                    {detailData.summary.total_invoices}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Outstanding</div>
                  <div className="text-base font-semibold font-mono text-amber-700 mt-0.5">
                    {formatINR(detailData.summary.outstanding)}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Last Purchase</div>
                  <div className="text-sm font-semibold font-mono text-slate-900 mt-1">
                    {detailData.summary.last_purchase_date
                      ? formatDateIN(detailData.summary.last_purchase_date)
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Contact & Addresses */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs border-b border-slate-200 pb-5">
                <div>
                  <div className="font-semibold text-slate-900 mb-1">Billing Address</div>
                  <div className="text-slate-600 whitespace-pre-line">
                    {detailData.customer.billing_address || '—'}
                  </div>
                  <div className="text-slate-600 mt-0.5">
                    {[detailData.customer.city, detailData.customer.state, detailData.customer.pin_code]
                      .filter(Boolean)
                      .join(', ')}
                  </div>
                </div>
                <div className="space-y-1">
                  <div>
                    <span className="text-slate-500">Contact:</span>{' '}
                    <span className="text-slate-900">{detailData.customer.contact_person || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Mobile:</span>{' '}
                    <span className="font-mono text-slate-900">{detailData.customer.mobile || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Email:</span>{' '}
                    <span className="text-slate-900">{detailData.customer.email || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">PAN / Terms:</span>{' '}
                    <span className="font-mono text-slate-900">{detailData.customer.pan || '—'}</span> ·{' '}
                    <span>{detailData.customer.payment_terms || 'Immediate'}</span>
                  </div>
                </div>
              </div>

              {/* Products Previously Purchased */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2.5">Products Previously Purchased</h3>
                {detailData.purchasedProducts.length > 0 ? (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3 text-left">Product</th>
                          <th className="py-2 px-3 text-left">HSN</th>
                          <th className="py-2 px-3 text-right">Total Qty</th>
                          <th className="py-2 px-3 text-right">Total Value</th>
                          <th className="py-2 px-3 text-left">Last Bought</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {detailData.purchasedProducts.map((p: any, idx: number) => (
                          <tr key={idx}>
                            <td className="py-2 px-3 font-medium text-slate-900">{p.product_name}</td>
                            <td className="py-2 px-3 font-mono text-slate-600">{p.hsn_code || '—'}</td>
                            <td className="py-2 px-3 text-right font-mono">
                              {formatCompactNumber(p.total_qty)} {p.unit}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-medium">
                              {formatINR(p.total_value)}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600">
                              {formatDateIN(p.last_bought_date)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">No finalized purchases recorded yet.</p>
                )}
              </div>

              {/* Customer Invoice History */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2.5">Invoices Generated</h3>
                {detailData.invoices.length > 0 ? (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3 text-left">Bill No.</th>
                          <th className="py-2 px-3 text-left">Date</th>
                          <th className="py-2 px-3 text-left">Status</th>
                          <th className="py-2 px-3 text-right">Grand Total</th>
                          <th className="py-2 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {detailData.invoices.map((inv: any) => (
                          <tr key={inv.id}>
                            <td className="py-2 px-3 font-mono font-semibold">
                              {inv.invoice_number != null ? `#${inv.invoice_number}` : `DRAFT-${inv.id}`}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600">
                              {formatDateIN(inv.invoice_date)}
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={
                                  inv.status === 'FINALIZED'
                                    ? 'text-emerald-700 font-medium'
                                    : inv.status === 'CANCELLED'
                                    ? 'text-red-700 font-medium'
                                    : 'text-slate-600'
                                }
                              >
                                {inv.status}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-medium">
                              {formatINR(inv.grand_total)}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailData(null);
                                  onViewInvoice(inv.id);
                                }}
                                className="text-blue-700 hover:underline font-medium"
                              >
                                View Bill
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">No invoices generated for this customer yet.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Import Customers Modal */}
      <ImportModal
        open={importOpen}
        title="Import Customers from Excel / CSV"
        description="Upload an .xlsx or .csv file. Mandatory fields and duplicates are validated before saving."
        columns={CUSTOMER_IMPORT_COLUMNS}
        existingKeys={existingCustomerNames}
        uniqueFieldKey="name"
        templateFilename="Solanki_Customers_Template.xlsx"
        validateRow={(row, existing, seen) => {
          const errs: string[] = [];
          const name = String(row.name || '').trim();
          if (!name) errs.push('Name is required.');
          else if (existing.has(name.toLowerCase())) errs.push('Already exists in database.');
          else if (seen.has(name.toLowerCase())) errs.push('Duplicate in uploaded file.');
          return errs;
        }}
        onCommit={async (rows) => {
          const res = await apiRequest<{ imported: number }>('/customers/import', {
            method: 'POST',
            body: { rows },
          });
          notify('success', `Successfully imported ${res.imported} customer(s).`);
          loadCustomers();
        }}
        onClose={() => setImportOpen(false)}
      />
    </div>
  );
};
