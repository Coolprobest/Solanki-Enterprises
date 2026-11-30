import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import { apiRequest, exportRowsToCsv, exportRowsToExcel } from '../lib/api.ts';
import { formatCompactNumber, formatDateIN, formatINR, getFinancialYearRange, getTodayIST } from '../shared/gst.ts';

interface ReportsPageProps {
  notify: (type: 'success' | 'error', text: string) => void;
}

type ReportTab = 'sales' | 'gst' | 'customers' | 'products' | 'stock';

export const ReportsPage: React.FC<ReportsPageProps> = ({ notify }) => {
  const today = getTodayIST();
  const fy = getFinancialYearRange(today);

  const [startDate, setStartDate] = useState(fy.start);
  const [endDate, setEndDate] = useState(today);
  const [tab, setTab] = useState<ReportTab>('sales');
  const [salesGranularity, setSalesGranularity] = useState<'daily' | 'monthly' | 'annual'>('monthly');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ startDate, endDate });
      const res = await apiRequest(`/reports?${params.toString()}`);
      setData(res);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load reports.');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, notify]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const setPreset = (preset: 'month' | 'fy' | 'today') => {
    if (preset === 'today') {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === 'month') {
      setStartDate(`${today.slice(0, 7)}-01`);
      setEndDate(today);
    } else {
      setStartDate(fy.start);
      setEndDate(today);
    }
  };

  const getActiveExportPayload = (): { rows: Record<string, any>[]; filename: string } => {
    if (!data) return { rows: [], filename: 'Solanki_Report' };
    if (tab === 'sales') {
      const src =
        salesGranularity === 'daily'
          ? data.dailySales
          : salesGranularity === 'monthly'
          ? data.monthlySales
          : data.annualSales;
      return { rows: src || [], filename: `Solanki_Sales_${salesGranularity}` };
    }
    if (tab === 'gst') {
      return { rows: data.gstByRate || [], filename: 'Solanki_GST_Summary' };
    }
    if (tab === 'customers') {
      return { rows: data.customerSales || [], filename: 'Solanki_Customer_Sales_Report' };
    }
    if (tab === 'products') {
      return { rows: data.productSales || [], filename: 'Solanki_Product_Sales_Report' };
    }
    return { rows: data.stockSummary || [], filename: 'Solanki_Stock_Summary' };
  };

  const handleExportExcel = () => {
    const { rows, filename } = getActiveExportPayload();
    if (rows.length === 0) return;
    exportRowsToExcel(rows, `${filename}.xlsx`, tab);
  };

  const handleExportCsv = () => {
    const { rows, filename } = getActiveExportPayload();
    if (rows.length === 0) return;
    exportRowsToCsv(rows, `${filename}.csv`);
  };

  const summary = data?.summary;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Business &amp; GST Reports</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Generated directly from finalized GST tax invoices and live batch inventory
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setPreset('today')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white rounded"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setPreset('month')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white rounded"
            >
              This Month
            </button>
            <button
              type="button"
              onClick={() => setPreset('fy')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white rounded"
            >
              {fy.label}
            </button>
          </div>

          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
          />

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Period Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Finalized Bills', val: summary ? formatCompactNumber(summary.total_invoices) : '—' },
          { label: 'Taxable Turnover', val: summary ? formatINR(summary.total_taxable) : '—' },
          { label: 'CGST Collected', val: summary ? formatINR(summary.total_cgst) : '—' },
          { label: 'SGST Collected', val: summary ? formatINR(summary.total_sgst) : '—' },
          { label: 'IGST Collected', val: summary ? formatINR(summary.total_igst) : '—' },
          { label: 'Gross Sales (Incl. GST)', val: summary ? formatINR(summary.grand_total) : '—' },
        ].map((item) => (
          <div key={item.label} className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="text-[11px] text-slate-500">{item.label}</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {item.val}
            </div>
          </div>
        ))}
      </div>

      {/* Report Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 border-b border-slate-200 flex items-center gap-2 overflow-x-auto">
          {[
            { key: 'sales', label: 'Sales Reports' },
            { key: 'gst', label: 'GST Tax Summary' },
            { key: 'customers', label: 'Customer-Wise Sales' },
            { key: 'products', label: 'Product Sales & Cost' },
            { key: 'stock', label: 'Low Stock & Expiry' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key as ReportTab)}
              className={`px-3.5 py-3 text-xs font-medium border-b-2 whitespace-nowrap transition-colors ${
                tab === t.key
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500">Generating report...</div>
          ) : tab === 'sales' ? (
            <div className="space-y-4">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
                {(['daily', 'monthly', 'annual'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setSalesGranularity(g)}
                    className={`px-3 py-1 text-xs font-medium rounded capitalize ${
                      salesGranularity === g ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3 text-left">Period</th>
                      <th className="py-2.5 px-3 text-right">Invoices</th>
                      <th className="py-2.5 px-3 text-right">Taxable Value</th>
                      {salesGranularity !== 'annual' && (
                        <>
                          <th className="py-2.5 px-3 text-right">CGST</th>
                          <th className="py-2.5 px-3 text-right">SGST</th>
                          <th className="py-2.5 px-3 text-right">IGST</th>
                        </>
                      )}
                      <th className="py-2.5 px-3 text-right">Total GST</th>
                      <th className="py-2.5 px-3 text-right">Grand Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {(salesGranularity === 'daily'
                      ? data.dailySales
                      : salesGranularity === 'monthly'
                      ? data.monthlySales
                      : data.annualSales
                    ).map((r: any, i: number) => (
                      <tr key={i} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono font-medium">
                          {salesGranularity === 'daily' ? formatDateIN(r.date) : r.month || r.year}
                        </td>
                        <td className="py-2 px-3 text-right font-mono">{r.invoice_count}</td>
                        <td className="py-2 px-3 text-right font-mono">{formatINR(r.taxable)}</td>
                        {salesGranularity !== 'annual' && (
                          <>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(r.cgst)}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(r.sgst)}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(r.igst)}</td>
                          </>
                        )}
                        <td className="py-2 px-3 text-right font-mono">{formatINR(r.total_gst)}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold">
                          {formatINR(r.grand_total)}
                        </td>
                      </tr>
                    ))}
                    {(salesGranularity === 'daily'
                      ? data.dailySales
                      : salesGranularity === 'monthly'
                      ? data.monthlySales
                      : data.annualSales
                    ).length === 0 && (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-slate-500">
                          No finalized sales in the selected date range.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : tab === 'gst' ? (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 text-left">GST Slab</th>
                    <th className="py-2.5 px-3 text-right">Taxable Value</th>
                    <th className="py-2.5 px-3 text-right">CGST</th>
                    <th className="py-2.5 px-3 text-right">SGST</th>
                    <th className="py-2.5 px-3 text-right">IGST</th>
                    <th className="py-2.5 px-3 text-right">Total GST</th>
                    <th className="py-2.5 px-3 text-right">Gross Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {data.gstByRate.map((r: any) => (
                    <tr key={r.gst_rate}>
                      <td className="py-2.5 px-3 font-mono font-semibold">{r.gst_rate}% GST</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(r.taxable)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(r.cgst)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(r.sgst)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(r.igst)}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-medium">
                        {formatINR(r.total_gst)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold">
                        {formatINR(r.total_value)}
                      </td>
                    </tr>
                  ))}
                  {data.gstByRate.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        No GST data for the selected date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : tab === 'customers' ? (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 text-left">Customer</th>
                    <th className="py-2.5 px-3 text-left">GSTIN</th>
                    <th className="py-2.5 px-3 text-left">State</th>
                    <th className="py-2.5 px-3 text-right">Bills</th>
                    <th className="py-2.5 px-3 text-right">Taxable</th>
                    <th className="py-2.5 px-3 text-right">GST</th>
                    <th className="py-2.5 px-3 text-right">Total Sales</th>
                    <th className="py-2.5 px-3 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {data.customerSales.map((c: any, idx: number) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3 font-medium text-slate-900">{c.customer_name}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-600">{c.gstin || '—'}</td>
                      <td className="py-2.5 px-3 text-slate-600">{c.state}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{c.invoice_count}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(c.taxable)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(c.gst)}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold">
                        {formatINR(c.total_sales)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-amber-700">
                        {formatINR(c.outstanding)}
                      </td>
                    </tr>
                  ))}
                  {data.customerSales.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        No customer sales in this date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : tab === 'products' ? (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 text-left">Product</th>
                    <th className="py-2.5 px-3 text-left">HSN</th>
                    <th className="py-2.5 px-3 text-right">Qty Sold</th>
                    <th className="py-2.5 px-3 text-right">Taxable Sales</th>
                    <th className="py-2.5 px-3 text-right">GST Collected</th>
                    <th className="py-2.5 px-3 text-right">Total Sales Value</th>
                    <th className="py-2.5 px-3 text-right">Est. Purchase Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {data.productSales.map((p: any, idx: number) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3 font-medium text-slate-900">{p.product_name}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-600">{p.hsn_code || '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono">
                        {formatCompactNumber(p.qty_sold)} {p.unit}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(p.taxable_value)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatINR(p.gst_collected)}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold">
                        {formatINR(p.sales_value)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                        {formatINR(p.est_purchase_cost)}
                      </td>
                    </tr>
                  ))}
                  {data.productSales.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        No product sales in this date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-6">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 mb-2">
                  Stock Summary &amp; Low-Stock Valuation
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Product</th>
                        <th className="py-2 px-3 text-left">Category</th>
                        <th className="py-2 px-3 text-right">Available</th>
                        <th className="py-2 px-3 text-right">Min Threshold</th>
                        <th className="py-2 px-3 text-right">Expired</th>
                        <th className="py-2 px-3 text-right">Stock Value (Cost)</th>
                        <th className="py-2 px-3 text-left">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.stockSummary.map((s: any) => (
                        <tr key={s.id}>
                          <td className="py-2 px-3 font-medium text-slate-900">{s.name}</td>
                          <td className="py-2 px-3 text-slate-600">{s.category}</td>
                          <td className="py-2 px-3 text-right font-mono font-semibold">
                            {formatCompactNumber(s.available_stock)} {s.unit}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-600">
                            {formatCompactNumber(s.min_stock_threshold)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-red-700">
                            {formatCompactNumber(s.expired_stock)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono">{formatINR(s.stock_value)}</td>
                          <td className="py-2 px-3">
                            <span
                              className={`font-semibold ${
                                s.available_stock <= 0
                                  ? 'text-red-700'
                                  : s.is_low_stock
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                              }`}
                            >
                              {s.available_stock <= 0
                                ? 'Out of Stock'
                                : s.is_low_stock
                                ? 'Low Stock'
                                : 'Healthy'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-900 mb-2">
                  Batches Expiring Within 90 Days / Expired
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 text-left">Product</th>
                        <th className="py-2 px-3 text-left">Batch No.</th>
                        <th className="py-2 px-3 text-left">Expiry Date</th>
                        <th className="py-2 px-3 text-right">Remaining Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.expiringProducts.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-6 text-center text-slate-500">
                            No batches expiring within the next 90 days.
                          </td>
                        </tr>
                      ) : (
                        data.expiringProducts.map((b: any) => (
                          <tr key={b.id}>
                            <td className="py-2 px-3 font-medium text-slate-900">{b.product_name}</td>
                            <td className="py-2 px-3 font-mono">{b.batch_number}</td>
                            <td
                              className={`py-2 px-3 font-mono font-semibold ${
                                b.expiry_date < today ? 'text-red-700' : 'text-amber-700'
                              }`}
                            >
                              {formatDateIN(b.expiry_date)} {b.expiry_date < today ? '(Expired)' : ''}
                            </td>
                            <td className="py-2 px-3 text-right font-mono">
                              {formatCompactNumber(b.qty_remaining)} {b.unit}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
