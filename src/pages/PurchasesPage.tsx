import { rackRange } from '../shared/stockRegister.ts';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Search, PackagePlus } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatCompactNumber, formatDateIN, formatINR, getTodayIST, round2 } from '../shared/gst.ts';
import type { Product, PurchaseItemInput, PurchaseRecord, UserProfile } from '../shared/types.ts';

interface PurchasesPageProps {
  user: UserProfile;
  notify: (type: 'success' | 'error', text: string) => void;
}

const emptyItem = (): PurchaseItemInput => ({
  product_id: 0,
  product_name: '',
  hsn_code: '',
  quantity: 1,
  rack_positions: '', rack_name: '', rack_start: '',
  purchase_rate: 0,
  gst_rate: 18,
  batch_number: '',
  mfg_date: '',
  expiry_date: '',
});

export const PurchasesPage: React.FC<PurchasesPageProps> = ({ user, notify }) => {
  const [products, setProducts] = useState<Product[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [suppliers, setSuppliers] = useState<Array<{ id: number; name: string }>>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [supplierName, setSupplierName] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(getTodayIST());
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<PurchaseItemInput[]>([emptyItem()]);
  const [saving, setSaving] = useState(false);

  const canRecord = user.role === 'ADMIN' || user.permissions.canRecordPurchases;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const [prodRes, purRes] = await Promise.all([
        apiRequest<{ products: Product[] }>('/products'),
        apiRequest<{ purchases: PurchaseRecord[]; suppliers: Array<{ id: number; name: string }> }>(
          `/purchases${q}`
        ),
      ]);
      setProducts(prodRes.products);
      setPurchases(purRes.purchases);
      setSuppliers(purRes.suppliers);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load purchases.');
    } finally {
      setLoading(false);
    }
  }, [search, notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const totals = useMemo(() => {
    let taxable = 0;
    let gst = 0;
    for (const it of items) {
      if (!it.product_id) continue;
      const t = round2((Number(it.quantity) || 0) * (Number(it.purchase_rate) || 0));
      const g = round2((t * (Number(it.gst_rate) || 0)) / 100);
      taxable = round2(taxable + t);
      gst = round2(gst + g);
    }
    return { taxable, gst, total: round2(taxable + gst) };
  }, [items]);

  const updateItem = (idx: number, patch: Partial<PurchaseItemInput>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const handleProductChange = (idx: number, productId: number) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) {
      updateItem(idx, { product_id: 0, product_name: '' });
      return;
    }
    updateItem(idx, {
      product_id: prod.id,
      product_name: prod.name,
      hsn_code: prod.hsn_code,
      gst_rate: prod.gst_rate,
      purchase_rate: prod.purchase_price || 0,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = items.filter((it) => it.product_id > 0);
    if (validItems.length === 0) {
      notify('error', 'Select at least one product to record stock-in.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/purchases', {
        method: 'POST',
        body: {
          supplier_name: supplierName,
          supplier_invoice_number: supplierInvoiceNo,
          purchase_date: purchaseDate,
          notes,
          items: validItems,
        },
      });
      notify('success', 'Purchase recorded, stock batches created, and product stock updated.');
      setSupplierName('');
      setSupplierInvoiceNo('');
      setNotes('');
      setItems([emptyItem()]);
      loadData();
    } catch (err: any) {
      notify('error', err?.message || 'Failed to save purchase.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Purchase / Stock In</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Record supplier purchases to automatically update available stock, internal FEFO batches, and purchase cost
        </p>
      </div>

      {/* Stock-In Recording Form */}
      {canRecord ? (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <PackagePlus className="w-4 h-4 text-blue-700" />
              Record New Purchase / Stock Receipt
            </h2>
            <button
              type="button"
              onClick={() => setItems((prev) => [...prev, emptyItem()])}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Product Line
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Supplier Name <span className="text-red-600">*</span>
              </label>
              <input
                list="suppliers-list"
                required
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="e.g., Merck India / Loba Chemie"
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              />
              <datalist id="suppliers-list">
                {suppliers.map((s) => (
                  <option key={s.id} value={s.name} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Supplier Invoice No. <span className="text-red-600">*</span>
              </label>
              <input
                type="text"
                required
                value={supplierInvoiceNo}
                onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                placeholder="Unique per supplier"
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Purchase Date</label>
              <input
                type="date"
                required
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional remarks"
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
          </div>

          {/* Line items */}
          <div className="border border-slate-200 rounded-md overflow-x-auto">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-2 text-left min-w-[200px]">Product *</th>
                  <th className="py-2 px-2 text-left w-24">HSN</th>
                  <th className="py-2 px-2 text-right w-20">Qty *</th>
                  <th className="py-2 px-2 text-right w-24">Rate (₹) *</th>
                  <th className="py-2 px-2 text-right w-18">GST %</th>
                  <th className="py-2 px-2 text-left min-w-[180px]">Rack / Pack Numbers *</th>
                  <th className="py-2 px-2 text-left w-28">Batch No.</th>
                  <th className="py-2 px-2 text-left w-32">Expiry Date</th>
                  <th className="py-2 px-2 text-right w-26">Line Total</th>
                  <th className="py-2 px-2 w-8"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((it, idx) => {
                  const lineTaxable = round2((Number(it.quantity) || 0) * (Number(it.purchase_rate) || 0));
                  const lineTotal = round2(lineTaxable + round2((lineTaxable * (Number(it.gst_rate) || 0)) / 100));
                  return (
                    <tr key={idx}>
                      <td className="py-1.5 px-2">
                        <select
                          value={it.product_id}
                          onChange={(e) => handleProductChange(idx, Number(e.target.value))}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white text-xs"
                        >
                          <option value={0}>Select product...</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {[p.name,p.packing,p.grade,p.manufacturer].filter(Boolean).join(' · ')}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={it.hsn_code}
                          onChange={(e) => updateItem(idx, { hsn_code: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={it.quantity}
                          onChange={(e) => {const quantity=Number(e.target.value);updateItem(idx,{quantity,...(it.rack_name && it.rack_start ? {rack_positions:rackRange(it.rack_name,Number(it.rack_start),quantity)} : {})});}}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-right text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={it.purchase_rate}
                          onChange={(e) => updateItem(idx, { purchase_rate: Number(e.target.value) })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-right text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="number"
                          min={0}
                          max={28}
                          value={it.gst_rate}
                          onChange={(e) => updateItem(idx, { gst_rate: Number(e.target.value) })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-right text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <div className="flex gap-1 mb-1">
                          <input aria-label="Rack" placeholder="Rack (C-1)" value={it.rack_name||''} onChange={e=>updateItem(idx,{rack_name:e.target.value,rack_positions:rackRange(e.target.value,Number(it.rack_start),it.quantity)})} className="w-1/2 border rounded px-1 py-1 text-xs"/>
                          <input aria-label="Starting pack number" type="number" min={1} step={1} placeholder="Start no." value={it.rack_start||''} onChange={e=>updateItem(idx,{rack_start:e.target.value,rack_positions:rackRange(it.rack_name||'',Number(e.target.value),it.quantity)})} className="w-1/2 border rounded px-1 py-1 text-xs"/>
                        </div>
                        <input type="text" required={it.product_id>0} value={it.rack_positions || ''} onChange={e=>updateItem(idx,{rack_positions:e.target.value,rack_name:'',rack_start:''})} placeholder="C-1 10 to 14" className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs"/>
                        <div className="mt-1 text-[11px]">Automatic range, or type multiple racks separated by ;</div>
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={it.batch_number}
                          onChange={(e) => updateItem(idx, { batch_number: e.target.value })}
                          placeholder="Batch ID"
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="date"
                          value={it.expiry_date}
                          onChange={(e) => updateItem(idx, { expiry_date: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono font-semibold">
                        {formatINR(lineTotal)}
                      </td>
                      <td className="py-1.5 px-1.5 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            setItems((prev) =>
                              prev.length === 1 ? [emptyItem()] : prev.filter((_, i) => i !== idx)
                            )
                          }
                          className="text-slate-400 hover:text-red-600 p-1"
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

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-4 tabular-nums">
              <span>
                Taxable: <strong className="font-mono text-slate-900">{formatINR(totals.taxable)}</strong>
              </span>
              <span>
                GST: <strong className="font-mono text-slate-900">{formatINR(totals.gst)}</strong>
              </span>
              <span>
                Total Purchase Amount:{' '}
                <strong className="font-mono text-sm text-blue-800">{formatINR(totals.total)}</strong>
              </span>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
            >
              {saving ? 'Recording Stock-In...' : 'Save Purchase & Update Stock'}
            </button>
          </div>
        </form>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg p-5 text-sm text-slate-600">
          You have view-only access to Purchase History. Contact an administrator to grant Stock-In permission.
        </div>
      )}

      {/* Purchase History */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">Purchase &amp; Stock-In History</h2>
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search supplier or invoice #..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse tabular-nums">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Date</th>
                <th className="py-2.5 px-4 text-left font-medium">Supplier</th>
                <th className="py-2.5 px-4 text-left font-medium">Supplier Inv #</th>
                <th className="py-2.5 px-4 text-left font-medium">Items &amp; Batches</th>
                <th className="py-2.5 px-4 text-right font-medium">Total Amount</th>
                <th className="py-2.5 px-4 text-left font-medium">Recorded By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    Loading purchases...
                  </td>
                </tr>
              ) : purchases.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    No purchases recorded yet. Add your first stock-in entry above.
                  </td>
                </tr>
              ) : (
                purchases.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50 align-top">
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {formatDateIN(p.purchase_date)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{p.supplier_name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{p.supplier_invoice_number}</td>
                    <td className="py-2.5 px-4">
                      <div className="space-y-1">
                        {p.items.map((it) => (
                          <div key={it.id} className="text-slate-700">
                            <span className="font-medium text-slate-900">{it.product_name}</span>{' '}
                            <span className="font-mono text-slate-600">
                              × {formatCompactNumber(it.quantity)} @ {formatINR(it.purchase_rate)}
                            </span>{' '}
                            <span className="text-slate-500 font-mono">
                              (Rack: {it.rack_positions || '—'} · Batch: {it.batch_number}
                              {it.expiry_date ? `, Exp: ${formatDateIN(it.expiry_date)}` : ''})
                            </span>
                          </div>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {formatINR(p.total_amount)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{p.created_by_name}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
