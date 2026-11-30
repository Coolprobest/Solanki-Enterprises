import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { AlertTriangle, Clock, FilePlus2, ArrowRight } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatCompactNumber, formatDateIN, formatINR, getTodayIST } from '../shared/gst.ts';

interface DashboardPageProps {
  onNavigate: (page: string, payload?: any) => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

type PeriodKey = 'today' | 'week' | 'month' | 'fy' | 'custom';

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate, notify }) => {
  const [period, setPeriod] = useState<PeriodKey>('month');
  const [startDate, setStartDate] = useState(() => `${getTodayIST().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(() => getTodayIST());
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ period });
      if (period === 'custom') {
        params.set('startDate', startDate);
        params.set('endDate', endDate);
      }
      const res = await apiRequest(`/dashboard?${params.toString()}`);
      setData(res);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [period, startDate, endDate, notify]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const periods: Array<{ key: PeriodKey; label: string }> = [
    { key: 'today', label: 'Today' },
    { key: 'week', label: 'This Week' },
    { key: 'month', label: 'This Month' },
    { key: 'fy', label: 'Financial Year' },
    { key: 'custom', label: 'Custom' },
  ];

  const kpis = data?.kpis;

  return (
    <div className="space-y-6">
      {/* Header & Date Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Business Dashboard</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Live financial and stock summary · {data?.range?.fyLabel || 'Current Financial Year'} (IST)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md border border-slate-200">
            {periods.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriod(p.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  period === p.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {period === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-mono"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-mono"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => onNavigate('create-invoice')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap"
          >
            <FilePlus2 className="w-4 h-4" />
            Create GST Invoice
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {[
          {
            label: 'Total Invoices',
            value: loading ? '—' : formatCompactNumber(kpis?.totalInvoices ?? 0),
            sub: loading ? '' : `${kpis?.periodInvoices ?? 0} in selected range`,
          },
          {
            label: 'Current Month Sales',
            value: loading ? '—' : formatINR(kpis?.currentMonthSales ?? 0),
            sub: 'Finalized GST invoices',
          },
          {
            label: data?.range?.fyLabel ? `${data.range.fyLabel} Sales` : 'Financial Year Sales',
            value: loading ? '—' : formatINR(kpis?.financialYearSales ?? 0),
            sub: 'Apr – Mar cumulative',
          },
          {
            label: 'Outstanding Payments',
            value: loading ? '—' : formatINR(kpis?.outstandingPayments ?? 0),
            sub: 'Unpaid / partial balance',
            emphasis: (kpis?.outstandingPayments ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900',
          },
          {
            label: 'Active Customers',
            value: loading ? '—' : formatCompactNumber(kpis?.activeCustomers ?? 0),
            sub: 'Registered buyers',
          },
          {
            label: 'Active Products',
            value: loading ? '—' : formatCompactNumber(kpis?.activeProducts ?? 0),
            sub: `${data?.lowStockAlerts?.length ?? 0} low stock`,
          },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-medium text-slate-500">{kpi.label}</div>
            <div className={`text-lg font-semibold font-mono tabular-nums mt-1.5 ${kpi.emphasis || 'text-slate-900'}`}>
              {kpi.value}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">{kpi.sub}</div>
          </div>
        ))}
      </div>

      {/* Sales Trend Chart + Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Sales Trend */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Sales Trend</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {data?.range ? `${formatDateIN(data.range.startDate)} to ${formatDateIN(data.range.endDate)}` : ''} ·{' '}
                Period total: <strong className="font-mono text-slate-800">{formatINR(kpis?.periodSales ?? 0)}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              Full Reports
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-64 w-full">
            {!loading && data?.salesTrend?.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.salesTrend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={{ stroke: '#CBD5E1' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}`}
                  />
                  <Tooltip
                    formatter={(value: any) => [formatINR(Number(value)), 'Sales']}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#CBD5E1',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="sales" fill="#1D4ED8" radius={[3, 3, 0, 0]} maxBarSize={42} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-md bg-slate-50/60 p-6">
                <p className="text-sm font-medium text-slate-700">No finalized sales in this period</p>
                <p className="text-xs text-slate-500 mt-1">
                  Finalize your first GST invoice to see revenue trends here.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Low Stock & Approaching Expiry */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200 flex flex-col">
          <div className="p-4 flex-1">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                Low-Stock Alerts
              </div>
              <button
                type="button"
                onClick={() => onNavigate('products')}
                className="text-xs text-blue-700 hover:underline font-medium"
              >
                View Products
              </button>
            </div>
            {data?.lowStockAlerts?.length > 0 ? (
              <div className="divide-y divide-slate-100 max-h-36 overflow-y-auto">
                {data.lowStockAlerts.map((item: any) => (
                  <div key={item.id} className="py-2 flex items-center justify-between text-xs">
                    <div className="min-w-0 pr-2">
                      <div className="font-medium text-slate-900 truncate">{item.name}</div>
                      <div className="text-slate-500">{item.category}</div>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <span className={item.available_stock <= 0 ? 'text-red-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {formatCompactNumber(item.available_stock)} {item.unit}
                      </span>
                      <div className="text-[11px] text-slate-400">Min: {item.min_stock_threshold}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-3">All active products are above their minimum stock threshold.</p>
            )}
          </div>

          <div className="p-4 flex-1">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Clock className="w-4 h-4 text-red-600" />
                Approaching Expiry (Next 60 Days)
              </div>
              <button
                type="button"
                onClick={() => onNavigate('products')}
                className="text-xs text-blue-700 hover:underline font-medium"
              >
                Inspect Batches
              </button>
            </div>
            {data?.expiryAlerts?.length > 0 ? (
              <div className="divide-y divide-slate-100 max-h-36 overflow-y-auto">
                {data.expiryAlerts.map((b: any) => (
                  <div key={b.id} className="py-2 flex items-center justify-between text-xs">
                    <div className="min-w-0 pr-2">
                      <div className="font-medium text-slate-900 truncate">{b.product_name}</div>
                      <div className="text-slate-500 font-mono">
                        Batch {b.batch_number} · {formatCompactNumber(b.qty_remaining)} {b.unit}
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-mono">
                      <div className={b.is_expired ? 'text-red-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {formatDateIN(b.expiry_date)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {b.is_expired ? 'Expired' : `${b.days_left}d left`}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-3">No active batches expiring within the next 60 days.</p>
            )}
          </div>
        </div>
      </div>

      {/* Recent Invoices & Recent Stock Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent Invoices</h2>
            <button
              type="button"
              onClick={() => onNavigate('invoice-history')}
              className="text-xs text-blue-700 hover:underline font-medium"
            >
              View All
            </button>
          </div>
          {data?.recentInvoices?.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4 text-left font-medium">Bill No.</th>
                    <th className="py-2.5 px-4 text-left font-medium">Date</th>
                    <th className="py-2.5 px-4 text-left font-medium">Customer</th>
                    <th className="py-2.5 px-4 text-left font-medium">Status</th>
                    <th className="py-2.5 px-4 text-right font-medium">Grand Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                  {data.recentInvoices.map((inv: any) => (
                    <tr
                      key={inv.id}
                      onClick={() => onNavigate('invoice-history', { openInvoiceId: inv.id })}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                        {inv.invoice_number != null ? `#${inv.invoice_number}` : 'DRAFT'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{formatDateIN(inv.invoice_date)}</td>
                      <td className="py-2.5 px-4 font-medium text-slate-900 truncate max-w-[200px]">
                        {inv.buyer_name}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-medium ${
                            inv.status === 'FINALIZED'
                              ? 'text-emerald-700'
                              : inv.status === 'CANCELLED'
                              ? 'text-red-700'
                              : 'text-slate-600'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-medium text-slate-900">
                        {formatINR(inv.grand_total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-6 text-center text-xs text-slate-500">
              No invoices created yet. Click <strong>Create GST Invoice</strong> to issue Invoice #1.
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent Stock Transactions</h2>
            <button
              type="button"
              onClick={() => onNavigate('purchases')}
              className="text-xs text-blue-700 hover:underline font-medium"
            >
              Stock In
            </button>
          </div>
          {data?.recentTransactions?.length > 0 ? (
            <div className="divide-y divide-slate-200 max-h-80 overflow-y-auto">
              {data.recentTransactions.map((tx: any) => (
                <div key={tx.id} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{tx.product_name}</div>
                    <div className="text-slate-500 truncate">{tx.reason || tx.movement_type}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {tx.created_by_name} · {tx.movement_type.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div
                    className={`font-mono font-semibold shrink-0 tabular-nums ${
                      tx.quantity_change >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {tx.quantity_change >= 0 ? '+' : ''}
                    {formatCompactNumber(tx.quantity_change)} {tx.unit}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-6 text-center text-xs text-slate-500">
              No stock movements recorded yet. Record a purchase or opening stock to track inventory automatically.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
