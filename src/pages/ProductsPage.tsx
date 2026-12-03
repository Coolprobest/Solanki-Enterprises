import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Plus, Edit2, Eye, Upload, Download, SlidersHorizontal, X } from 'lucide-react';
import { apiRequest, exportRowsToExcel } from '../lib/api.ts';
import { formatCompactNumber, formatDateIN, formatINR } from '../shared/gst.ts';
import type { Product, ProductBatch, UserProfile } from '../shared/types.ts';
import { ImportModal, type ImportColumnDef } from '../components/ImportModal.tsx';

interface ProductsPageProps {
  user: UserProfile;
  notify: (type: 'success' | 'error', text: string) => void;
}

const emptyProductForm = {
  name: '',
  description: '',
  category: 'Laboratory Chemicals',
  hsn_code: '',
  gst_rate: 18,
  unit: 'Lit',
  selling_price: 0,
  purchase_price: 0,
  min_stock_threshold: 5,
  batch_tracking: true,
  expiry_tracking: true,
  opening_stock: 0,
  opening_batch_number: '',
  opening_expiry_date: '',
};

const PRODUCT_IMPORT_COLUMNS: ImportColumnDef[] = [
  { key: 'name', label: 'Name', required: true, example: 'ACETONE' },
  { key: 'purity', label: 'Purity', example: '99.5%' },
  { key: 'grade', label: 'Grade', example: 'AR' },
  { key: 'cas_number', label: 'CAS No.', example: '67-64-1' },
  { key: 'supplier_code', label: 'Code', example: '00001' },
  { key: 'packing_code', label: 'Packing Code', example: '0500M' },
  { key: 'master_code', label: '10 Digit Code', required: true, example: '000010500M' },
  { key: 'packing', label: 'Packing', required: true, example: '500 ml' },
  { key: 'reference_price', label: 'Price (INR)', example: '250.00 or POR' },
  { key: 'hsn_code', label: 'HSN CODE', example: '29141100' },
  { key: 'gst_rate', label: 'GST%', required: true, example: '18' },
];

export const ProductsPage: React.FC<ProductsPageProps> = ({ user, notify }) => {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Array<{ id: number; name: string }>>([]);
  const [units, setUnits] = useState<Array<{ id: number; name: string }>>([]);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyProductForm);
  const [saving, setSaving] = useState(false);

  const [detailData, setDetailData] = useState<{
    product: Product;
    batches: ProductBatch[];
    purchaseHistory: any[];
    salesHistory: any[];
    movements: any[];
  } | null>(null);
  const [detailTab, setDetailTab] = useState<'batches' | 'sales' | 'purchases' | 'movements'>('batches');

  // Stock Adjustment state inside Product Detail
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustForm, setAdjustForm] = useState({
    batch_id: '',
    quantity_change: '',
    batch_number: '',
    expiry_date: '',
    reason: '',
  });
  const [adjusting, setAdjusting] = useState(false);

  const [importOpen, setImportOpen] = useState(false);

  const canManage = user.role === 'ADMIN' || user.permissions.canManageProducts;
  const canAdjustStock = user.role === 'ADMIN' || user.permissions.canAdjustStock;

  const loadMeta = useCallback(async () => {
    try {
      const res = await apiRequest<{
        categories: Array<{ id: number; name: string }>;
        units: Array<{ id: number; name: string }>;
      }>('/products/meta');
      setCategories(res.categories);
      setUnits(res.units);
    } catch {
      // ignore
    }
  }, []);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (categoryFilter !== 'ALL') params.set('category', categoryFilter);
      const res = await apiRequest<{ products: Product[] }>(`/products?${params.toString()}`);
      setProducts(res.products);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  }, [search, categoryFilter, notify]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const openDetail = async (id: number) => {
    try {
      const res = await apiRequest(`/products/${id}`);
      setDetailData(res);
      setDetailTab('batches');
      setAdjustOpen(false);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load product details.');
    }
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyProductForm);
    setFormOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditingId(p.id);
    setForm({
      name: p.name,
      description: p.description,
      category: p.category,
      hsn_code: p.hsn_code,
      gst_rate: p.gst_rate,
      unit: p.unit,
      selling_price: p.selling_price,
      purchase_price: p.purchase_price,
      min_stock_threshold: p.min_stock_threshold,
      batch_tracking: Boolean(p.batch_tracking),
      expiry_tracking: Boolean(p.expiry_tracking),
      opening_stock: 0,
      opening_batch_number: '',
      opening_expiry_date: '',
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingId) {
        await apiRequest(`/products/${editingId}`, { method: 'PUT', body: form });
        notify('success', 'Product updated. Existing invoice snapshots remain preserved.');
      } else {
        await apiRequest('/products', { method: 'POST', body: form });
        notify('success', 'Product added to master catalog.');
      }
      setFormOpen(false);
      loadMeta();
      loadProducts();
      if (detailData?.product?.id === editingId && editingId) {
        openDetail(editingId);
      }
    } catch (err: any) {
      notify('error', err?.message || 'Failed to save product.');
    } finally {
      setSaving(false);
    }
  };

  const handleStockAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailData) return;
    setAdjusting(true);
    try {
      await apiRequest(`/products/${detailData.product.id}/adjust-stock`, {
        method: 'POST',
        body: {
          batch_id: adjustForm.batch_id ? Number(adjustForm.batch_id) : null,
          quantity_change: Number(adjustForm.quantity_change),
          batch_number: adjustForm.batch_number,
          expiry_date: adjustForm.expiry_date || null,
          reason: adjustForm.reason,
        },
      });
      notify('success', 'Stock adjusted and logged in audit trail.');
      setAdjustForm({ batch_id: '', quantity_change: '', batch_number: '', expiry_date: '', reason: '' });
      setAdjustOpen(false);
      loadProducts();
      openDetail(detailData.product.id);
    } catch (err: any) {
      notify('error', err?.message || 'Stock adjustment failed.');
    } finally {
      setAdjusting(false);
    }
  };

  const existingMasterCodes = useMemo(
    () => new Set(products.map((p) => String(p.master_code || '').trim()).filter(Boolean)),
    [products]
  );

  const totalPages = Math.max(1, Math.ceil(products.length / pageSize));
  const visibleProducts = useMemo(
    () => products.slice((page - 1) * pageSize, page * pageSize),
    [products, page]
  );

  useEffect(() => { setPage(1); }, [search, categoryFilter]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const handleExport = () => {
    const rows = products.map((p) => ({
      'Product Name': p.name,
      Purity: p.purity || '',
      Grade: p.grade || '',
      'CAS No.': p.cas_number || '',
      '10 Digit Code': p.master_code || '',
      'Supplier Code': p.supplier_code || '',
      'Packing Code': p.packing_code || '',
      Packing: p.packing || '',
      Category: p.category,
      'HSN Code': p.hsn_code,
      'GST %': p.gst_rate,
      'Reference Price': p.reference_price_is_por ? 'POR' : p.reference_price ?? '',
      Unit: p.unit,
      'Selling Price (INR)': p.selling_price,
      'Purchase Price (INR)': p.purchase_price,
      'Available Stock': p.available_stock,
      'Expired Stock': p.expired_stock,
      'Min Stock Threshold': p.min_stock_threshold,
      'Nearest Expiry': p.nearest_expiry ? formatDateIN(p.nearest_expiry) : '',
    }));
    exportRowsToExcel(rows, 'Solanki_Products_Stock.xlsx', 'Products');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Products &amp; Stock</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Product master, HSN/GST defaults, live available stock, and internal FEFO batch records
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
              Import LOBA Master List
            </button>
          )}
          <button
            type="button"
            onClick={handleExport}
            disabled={products.length === 0}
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
              Add Product
            </button>
          )}
        </div>
      </div>

      {/* Search & Category Filter */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, 10-digit code, supplier code, CAS, grade or packing..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
        >
          <option value="ALL">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Product Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Product / Variant</th>
                <th className="py-2.5 px-3 text-left font-medium">Category</th>
                <th className="py-2.5 px-3 text-left font-medium">HSN</th>
                <th className="py-2.5 px-3 text-right font-medium">GST %</th>
                <th className="py-2.5 px-3 text-right font-medium">Reference Price</th>
                <th className="py-2.5 px-3 text-right font-medium">Default Rate</th>
                <th className="py-2.5 px-3 text-right font-medium">Available Stock</th>
                <th className="py-2.5 px-3 text-left font-medium">Nearest Expiry</th>
                <th className="py-2.5 px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 tabular-nums">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    Loading products...
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500">
                    No products found. Add chemicals/glassware or import from Excel/CSV.
                  </td>
                </tr>
              ) : (
                visibleProducts.map((p) => {
                  const isLow = p.available_stock <= p.min_stock_threshold;
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">{p.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {p.packing || '—'} · {p.purity || ''} {p.grade || ''}
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono">
                          Code {p.master_code || p.supplier_code || '—'} · CAS {p.cas_number || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{p.category}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-700">{p.hsn_code || '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{p.gst_rate}%</td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                        {p.reference_price_is_por ? 'POR' : p.reference_price == null ? '—' : formatINR(p.reference_price)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-medium text-slate-900">
                        {formatINR(p.selling_price)}/{p.unit}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono">
                        <span
                          className={`font-semibold ${
                            p.available_stock <= 0
                              ? 'text-red-700'
                              : isLow
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }`}
                        >
                          {formatCompactNumber(p.available_stock)} {p.unit}
                        </span>
                        {p.stock_provisional === 1 && (
                          <div className="text-[10px] font-medium text-amber-700">Provisional · April count pending</div>
                        )}
                        {p.expired_stock > 0 && (
                          <div className="text-[10px] text-red-600">
                            +{formatCompactNumber(p.expired_stock)} expired
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600">
                        {p.nearest_expiry ? formatDateIN(p.nearest_expiry) : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openDetail(p.id)}
                            className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                            title="View Stock Batches & History"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => openEdit(p)}
                              className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                              title="Edit Product"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 text-xs text-slate-600">
          <span>Showing {products.length === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, products.length)} of {products.length.toLocaleString()} products · 50 per page</span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage(1)} className="px-2.5 py-1.5 border border-slate-300 rounded disabled:opacity-40">First</button>
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="px-2.5 py-1.5 border border-slate-300 rounded disabled:opacity-40">Previous</button>
            <span className="font-mono">Page {page} / {totalPages}</span>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="px-2.5 py-1.5 border border-slate-300 rounded disabled:opacity-40">Next</button>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage(totalPages)} className="px-2.5 py-1.5 border border-slate-300 rounded disabled:opacity-40">Last</button>
          </div>
        </div>
      </div>

      {/* Add / Edit Product Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 my-8">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingId ? 'Edit Product Master' : 'Add New Product'}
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
                  Product Name <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g., Benzene AR Grade 500ml"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Description / Grade</label>
                <input
                  type="text"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Purity grade, CAS number, pack spec..."
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <input
                  list="product-categories-list"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
                <datalist id="product-categories-list">
                  {categories.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">HSN Code</label>
                <input
                  type="text"
                  value={form.hsn_code}
                  onChange={(e) => setForm({ ...form, hsn_code: e.target.value })}
                  placeholder="29022000"
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Default GST %</label>
                <select
                  value={form.gst_rate}
                  onChange={(e) => setForm({ ...form, gst_rate: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm bg-white font-mono"
                >
                  {[0, 5, 12, 18, 28].map((r) => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Unit of Measurement (Customizable)
                </label>
                <input
                  list="product-units-list"
                  value={form.unit}
                  onChange={(e) => setForm({ ...form, unit: e.target.value })}
                  placeholder="Lit, Kg, Gm, ml, Bottles..."
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
                <datalist id="product-units-list">
                  {units.map((u) => (
                    <option key={u.id} value={u.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Default Selling Price (₹)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={form.selling_price}
                  onChange={(e) => setForm({ ...form, selling_price: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Purchase Price (₹)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.purchase_price}
                  onChange={(e) => setForm({ ...form, purchase_price: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Minimum Stock Threshold
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={form.min_stock_threshold}
                  onChange={(e) => setForm({ ...form, min_stock_threshold: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div className="flex items-center gap-5 pt-4">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.batch_tracking}
                    onChange={(e) => setForm({ ...form, batch_tracking: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  Batch Tracked
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.expiry_tracking}
                    onChange={(e) => setForm({ ...form, expiry_tracking: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  Expiry Tracked
                </label>
              </div>

              {!editingId && (
                <div className="sm:col-span-2 pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Opening Stock (Optional)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={form.opening_stock}
                      onChange={(e) => setForm({ ...form, opening_stock: Number(e.target.value) })}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Opening Batch No.
                    </label>
                    <input
                      type="text"
                      value={form.opening_batch_number}
                      onChange={(e) => setForm({ ...form, opening_batch_number: e.target.value })}
                      placeholder="OPENING"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Opening Expiry Date
                    </label>
                    <input
                      type="date"
                      value={form.opening_expiry_date}
                      onChange={(e) => setForm({ ...form, opening_expiry_date: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="sm:col-span-2 flex justify-end gap-2 pt-3">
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
                  {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Product Detail Drawer (Stock, Internal Batches & Expiry, History, Adjustment) */}
      {detailData && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/50">
          <div className="bg-white w-full max-w-3xl h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between sticky top-0 bg-white z-10">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{detailData.product.name}</h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {detailData.product.category} · HSN {detailData.product.hsn_code || '—'} · GST{' '}
                  {detailData.product.gst_rate}% · Unit: {detailData.product.unit}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {canAdjustStock && (
                  <button
                    type="button"
                    onClick={() => setAdjustOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Adjust Stock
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

            <div className="p-6 space-y-5">
              {/* Stock & Pricing Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Available Stock</div>
                  <div className="text-base font-semibold font-mono text-emerald-700 mt-0.5">
                    {formatCompactNumber(detailData.product.available_stock)} {detailData.product.unit}
                  </div>
                  {detailData.product.stock_provisional === 1 && (
                    <div className="text-[10px] text-amber-700 mt-1">Provisional · April physical count pending</div>
                  )}
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Expired Stock</div>
                  <div className="text-base font-semibold font-mono text-red-700 mt-0.5">
                    {formatCompactNumber(detailData.product.expired_stock)} {detailData.product.unit}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Selling Rate</div>
                  <div className="text-base font-semibold font-mono text-slate-900 mt-0.5">
                    {formatINR(detailData.product.selling_price)}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-[11px] text-slate-500">Purchase Cost</div>
                  <div className="text-base font-semibold font-mono text-slate-900 mt-0.5">
                    {formatINR(detailData.product.purchase_price)}
                  </div>
                </div>
              </div>

              {/* Authorized Stock Adjustment Inline Form */}
              {adjustOpen && canAdjustStock && (
                <form
                  onSubmit={handleStockAdjustment}
                  className="p-4 bg-slate-50 border border-slate-300 rounded-lg space-y-3"
                >
                  <div className="text-xs font-semibold text-slate-900">
                    Record Audited Stock Adjustment
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Quantity Change (+ or -) <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="number"
                        step="any"
                        required
                        value={adjustForm.quantity_change}
                        onChange={(e) => setAdjustForm({ ...adjustForm, quantity_change: e.target.value })}
                        placeholder="e.g., 10 or -2"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Specific Batch (Optional)
                      </label>
                      <select
                        value={adjustForm.batch_id}
                        onChange={(e) => setAdjustForm({ ...adjustForm, batch_id: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      >
                        <option value="">New Batch (+) / Auto FEFO (-)</option>
                        {detailData.batches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.batch_number} (Rem: {b.qty_remaining})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Expiry Date (for new batch)
                      </label>
                      <input
                        type="date"
                        disabled={Boolean(adjustForm.batch_id)}
                        value={adjustForm.expiry_date}
                        onChange={(e) => setAdjustForm({ ...adjustForm, expiry_date: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white disabled:bg-slate-100"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Reason for Adjustment <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={adjustForm.reason}
                      onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
                      placeholder="e.g., Physical stock count reconciliation, damaged bottle written off"
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAdjustOpen(false)}
                      className="px-3 py-1.5 text-xs text-slate-600 bg-white border border-slate-300 rounded"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={adjusting}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded hover:bg-blue-800 disabled:opacity-50"
                    >
                      {adjusting ? 'Applying...' : 'Apply Adjustment'}
                    </button>
                  </div>
                </form>
              )}

              {/* Sub-tabs */}
              <div className="flex items-center gap-1 border-b border-slate-200">
                {[
                  { key: 'batches', label: `Batches & Expiry (${detailData.batches.length})` },
                  { key: 'purchases', label: `Purchase History (${detailData.purchaseHistory.length})` },
                  { key: 'sales', label: `Sales History (${detailData.salesHistory.length})` },
                  { key: 'movements', label: `Stock Ledger (${detailData.movements.length})` },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setDetailTab(t.key as any)}
                    className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                      detailTab === t.key
                        ? 'border-blue-700 text-blue-700'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {detailTab === 'batches' && (
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Batch No.</th>
                        <th className="py-2 px-3 text-left">Purchase Date</th>
                        <th className="py-2 px-3 text-left">Expiry Date</th>
                        <th className="py-2 px-3 text-right">Received</th>
                        <th className="py-2 px-3 text-right">Remaining</th>
                        <th className="py-2 px-3 text-left">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detailData.batches.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No stock batches recorded yet. Record stock via Purchase / Stock In.
                          </td>
                        </tr>
                      ) : (
                        detailData.batches.map((b) => (
                          <tr key={b.id}>
                            <td className="py-2 px-3 font-mono font-medium text-slate-900">
                              {b.batch_number}
                              <div className="text-[10px] font-sans text-slate-500">{b.supplier_ref}</div>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600">
                              {formatDateIN(b.purchase_date)}
                            </td>
                            <td className="py-2 px-3 font-mono">
                              {b.expiry_date ? formatDateIN(b.expiry_date) : 'No Expiry'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono">{formatCompactNumber(b.qty_received)}</td>
                            <td className="py-2 px-3 text-right font-mono font-semibold">
                              {formatCompactNumber(b.qty_remaining)}
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={`font-semibold ${
                                  b.status === 'ACTIVE'
                                    ? 'text-emerald-700'
                                    : b.status === 'EXPIRED'
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                                }`}
                              >
                                {b.status}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {detailTab === 'purchases' && (
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Date</th>
                        <th className="py-2 px-3 text-left">Supplier / Inv #</th>
                        <th className="py-2 px-3 text-left">Batch</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                        <th className="py-2 px-3 text-right">Rate</th>
                        <th className="py-2 px-3 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detailData.purchaseHistory.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No purchase entries for this product yet.
                          </td>
                        </tr>
                      ) : (
                        detailData.purchaseHistory.map((h: any) => (
                          <tr key={h.id}>
                            <td className="py-2 px-3 font-mono">{formatDateIN(h.purchase_date)}</td>
                            <td className="py-2 px-3">
                              <div className="font-medium text-slate-900">{h.supplier_name}</div>
                              <div className="text-[11px] font-mono text-slate-500">{h.supplier_invoice_number}</div>
                            </td>
                            <td className="py-2 px-3 font-mono">{h.batch_number}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatCompactNumber(h.quantity)}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(h.purchase_rate)}</td>
                            <td className="py-2 px-3 text-right font-mono font-medium">
                              {formatINR(h.total_amount)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {detailTab === 'sales' && (
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Bill No.</th>
                        <th className="py-2 px-3 text-left">Date</th>
                        <th className="py-2 px-3 text-left">Customer</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                        <th className="py-2 px-3 text-right">Net Rate</th>
                        <th className="py-2 px-3 text-right">Final Amt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detailData.salesHistory.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No finalized sales for this product yet.
                          </td>
                        </tr>
                      ) : (
                        detailData.salesHistory.map((s: any) => (
                          <tr key={s.id}>
                            <td className="py-2 px-3 font-mono font-semibold">#{s.invoice_number}</td>
                            <td className="py-2 px-3 font-mono">{formatDateIN(s.invoice_date)}</td>
                            <td className="py-2 px-3 font-medium text-slate-900">{s.buyer_name}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatCompactNumber(s.quantity)}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(s.discounted_rate)}</td>
                            <td className="py-2 px-3 text-right font-mono font-medium">
                              {formatINR(s.final_amount)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {detailTab === 'movements' && (
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Type</th>
                        <th className="py-2 px-3 text-left">Batch</th>
                        <th className="py-2 px-3 text-right">Change</th>
                        <th className="py-2 px-3 text-left">Reason / Reference</th>
                        <th className="py-2 px-3 text-left">By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detailData.movements.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            No stock movements recorded yet.
                          </td>
                        </tr>
                      ) : (
                        detailData.movements.map((m: any) => (
                          <tr key={m.id}>
                            <td className="py-2 px-3 font-medium">{m.movement_type.replace(/_/g, ' ')}</td>
                            <td className="py-2 px-3 font-mono text-slate-600">{m.batch_number || '—'}</td>
                            <td
                              className={`py-2 px-3 text-right font-mono font-semibold ${
                                m.quantity_change >= 0 ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {m.quantity_change >= 0 ? '+' : ''}
                              {formatCompactNumber(m.quantity_change)}
                            </td>
                            <td className="py-2 px-3 text-slate-600">{m.reason}</td>
                            <td className="py-2 px-3 text-slate-500">{m.created_by_name}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Import Products Modal */}
      <ImportModal
        open={importOpen}
        title="Import LOBA Master Product List"
        description="Upload the original LOBA workbook. All 8,562 product/packing variants are imported; each new variant receives 500 provisional packs pending April physical inventory. Reference prices remain separate from editable invoice rates."
        columns={PRODUCT_IMPORT_COLUMNS}
        existingKeys={existingMasterCodes}
        uniqueFieldKey="master_code"
        templateFilename="Solanki_LOBA_Master_Template.xlsx"
        headerRow={1}
        previewLimit={30}
        validateRow={(row, existing, seen) => {
          const errs: string[] = [];
          const name = String(row.name || '').trim();
          const code = String(row.master_code || '').trim();
          const gst = Number(row.gst_rate);
          const priceText = String(row.reference_price ?? '').trim();
          const isPor = priceText.toUpperCase() === 'POR' || priceText === '';
          const price = Number(priceText.replace(/,/g, ''));
          if (!name) errs.push('Product name required.');
          if (!code) errs.push('10 Digit Code required.');
          else if (existing.has(code)) errs.push('This master code is already imported.');
          else if (seen.has(code)) errs.push('Duplicate 10 Digit Code in file.');
          if (!String(row.packing || '').trim()) errs.push('Packing is required.');
          if (!Number.isFinite(gst) || gst < 0 || gst > 28) errs.push('Invalid GST %.');
          if (!isPor && (!Number.isFinite(price) || price < 0)) errs.push('Invalid reference price or POR.');
          return errs;
        }}
        onCommit={async (rows) => {
          const res = await apiRequest<{ imported: number; skipped: number }>('/products/import-master', {
            method: 'POST',
            body: { rows },
          });
          notify('success', `Imported ${res.imported.toLocaleString()} variants; ${res.skipped.toLocaleString()} existing master codes left unchanged.`);
          loadMeta();
          loadProducts();
        }}
        onClose={() => setImportOpen(false)}
      />
    </div>
  );
};
