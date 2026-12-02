import React, { useCallback, useEffect, useState } from 'react';
import {
  Search,
  Eye,
  Download,
  Printer,
  Ban,
  Edit3,
  Trash2,
  User,
  IndianRupee,
  FileSpreadsheet,
  X,
} from 'lucide-react';
import { apiRequest, downloadInvoicePdf, exportRowsToExcel } from '../lib/api.ts';
import { formatDateIN, formatINR } from '../shared/gst.ts';
import type { InvoiceRecord, UserProfile } from '../shared/types.ts';
import { InvoicePrintView } from '../components/InvoicePrintView.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';

interface InvoiceHistoryPageProps {
  user: UserProfile;
  initialOpenInvoiceId?: number | null;
  onEditDraft: (draft: InvoiceRecord) => void;
  onViewCustomer: (customerId: number) => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

export const InvoiceHistoryPage: React.FC<InvoiceHistoryPageProps> = ({
  user,
  initialOpenInvoiceId,
  onEditDraft,
  onViewCustomer,
  notify,
}) => {
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');

  const [viewingInvoice, setViewingInvoice] = useState<InvoiceRecord | null>(null);
  const [cancellingInv, setCancellingInv] = useState<any | null>(null);
  const [cancellingBusy, setCancellingBusy] = useState(false);

  const [paymentModalInv, setPaymentModalInv] = useState<any | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  const canCancel = user.role === 'ADMIN' || user.permissions.canCancelInvoices;
  const canEditFinalized = user.role === 'ADMIN';

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (status !== 'ALL') params.set('status', status);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      if (minAmount) params.set('minAmount', minAmount);
      if (maxAmount) params.set('maxAmount', maxAmount);

      const res = await apiRequest<{ invoices: any[] }>(`/invoices?${params.toString()}`);
      setInvoices(res.invoices);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load invoice history.');
    } finally {
      setLoading(false);
    }
  }, [search, status, startDate, endDate, minAmount, maxAmount, notify]);

  useEffect(() => {
    loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    if (initialOpenInvoiceId) {
      openInvoicePreview(initialOpenInvoiceId);
    }
  }, [initialOpenInvoiceId]);

  const openInvoicePreview = async (id: number) => {
    try {
      const res = await apiRequest<{ invoice: InvoiceRecord }>(`/invoices/${id}`);
      setViewingInvoice(res.invoice);
    } catch (err: any) {
      notify('error', err?.message || 'Could not load invoice details.');
    }
  };

  const handleResumeDraft = async (id: number) => {
    try {
      const res = await apiRequest<{ invoice: InvoiceRecord }>(`/invoices/${id}`);
      onEditDraft(res.invoice);
    } catch (err: any) {
      notify('error', err?.message || 'Could not open draft.');
    }
  };

  const handleDeleteDraft = async (id: number) => {
    try {
      await apiRequest(`/invoices/${id}`, { method: 'DELETE' });
      notify('success', 'Draft deleted.');
      loadInvoices();
    } catch (err: any) {
      notify('error', err?.message || 'Could not delete draft.');
    }
  };

  const handleConfirmCancel = async (reason?: string) => {
    if (!cancellingInv || !reason) return;
    setCancellingBusy(true);
    try {
      await apiRequest(`/invoices/${cancellingInv.id}/cancel`, {
        method: 'POST',
        body: { reason },
      });
      notify(
        'success',
        `Invoice #${cancellingInv.invoice_number} cancelled. Stock has been reversed and the invoice number remains permanently reserved.`
      );
      setCancellingInv(null);
      loadInvoices();
    } catch (err: any) {
      notify('error', err?.message || 'Failed to cancel invoice.');
    } finally {
      setCancellingBusy(false);
    }
  };

  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalInv) return;
    setSavingPayment(true);
    try {
      await apiRequest(`/invoices/${paymentModalInv.id}/payment`, {
        method: 'PATCH',
        body: { amount_paid: Number(paymentAmount) },
      });
      notify('success', `Payment updated for Invoice #${paymentModalInv.invoice_number}.`);
      setPaymentModalInv(null);
      loadInvoices();
    } catch (err: any) {
      notify('error', err?.message || 'Failed to update payment.');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleExport = () => {
    const exportData = invoices.map((inv) => ({
      'Invoice No': inv.invoice_number ?? 'DRAFT',
      'Invoice Date': formatDateIN(inv.invoice_date),
      'Customer Name': inv.buyer_name,
      'Customer GSTIN': inv.buyer_gstin,
      'Tax Type': inv.tax_type,
      'Taxable Amount': inv.total_taxable,
      CGST: inv.total_cgst,
      SGST: inv.total_sgst,
      IGST: inv.total_igst,
      'Total GST': inv.total_gst,
      'Grand Total': inv.grand_total,
      'Amount Paid': inv.amount_paid,
      'Payment Status': inv.payment_status,
      Status: inv.status,
      'Created By': inv.created_by_name,
    }));
    exportRowsToExcel(exportData, 'Solanki_Invoice_History.xlsx', 'Invoices');
  };

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Invoice History</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Permanent archive of all finalized, draft, and cancelled GST tax invoices
          </p>
        </div>
        <button
          type="button"
          onClick={handleExport}
          disabled={invoices.length === 0}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
        >
          <FileSpreadsheet className="w-4 h-4" />
          Export Excel
        </button>
      </div>

      {/* Filters */}
      <div className="no-print bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="lg:col-span-2 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bill no., customer, GSTIN..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
        </div>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
        >
          <option value="ALL">All Statuses</option>
          <option value="FINALIZED">Finalized</option>
          <option value="DRAFT">Draft</option>
          <option value="CANCELLED">Cancelled</option>
        </select>

        <input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          aria-label="From date"
          className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
        />

        <input
          type="date"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          aria-label="To date"
          className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
        />

        <div className="flex items-center gap-1.5">
          <input
            type="number"
            placeholder="Min ₹"
            value={minAmount}
            onChange={(e) => setMinAmount(e.target.value)}
            className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
          />
          <input
            type="number"
            placeholder="Max ₹"
            value={maxAmount}
            onChange={(e) => setMaxAmount(e.target.value)}
            className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
          />
        </div>
      </div>

      {/* Table */}
      <div className="no-print bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-3 text-left font-medium">Bill No.</th>
                <th className="py-2.5 px-3 text-left font-medium">Date</th>
                <th className="py-2.5 px-3 text-left font-medium">Customer</th>
                <th className="py-2.5 px-3 text-left font-medium">GSTIN</th>
                <th className="py-2.5 px-3 text-right font-medium">Taxable</th>
                <th className="py-2.5 px-3 text-right font-medium">GST</th>
                <th className="py-2.5 px-3 text-right font-medium">Grand Total</th>
                <th className="py-2.5 px-3 text-left font-medium">Status</th>
                <th className="py-2.5 px-3 text-left font-medium">Created By</th>
                <th className="py-2.5 px-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 tabular-nums">
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-500">
                    Loading invoices...
                  </td>
                </tr>
              ) : invoices.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    No invoices match the current filter criteria.
                  </td>
                </tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                      {inv.invoice_number != null ? `#${inv.invoice_number}` : `DRAFT-${inv.id}`}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600">
                      {formatDateIN(inv.invoice_date)}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-900 max-w-[180px] truncate">
                      {inv.buyer_name}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600">{inv.buyer_gstin || '—'}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                      {formatINR(inv.total_taxable)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                      {formatINR(inv.total_gst)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900">
                      {formatINR(inv.grand_total)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col">
                        <span
                          className={`font-semibold ${
                            inv.status === 'FINALIZED'
                              ? 'text-emerald-700'
                              : inv.status === 'CANCELLED'
                              ? 'text-red-700'
                              : 'text-slate-600'
                          }`}
                        >
                          {inv.status}
                        </span>
                        {inv.status === 'FINALIZED' && (
                          <span className="text-[11px] text-slate-500">{inv.payment_status}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{inv.created_by_name}</td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openInvoicePreview(inv.id)}
                          className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                          title="View / Print Invoice"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadInvoicePdf(
                              inv.id,
                              `Solanki_Tax_Invoice_${inv.invoice_number ?? `DRAFT_${inv.id}`}.pdf`
                            ).catch((e) => notify('error', e.message))
                          }
                          className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                          title="Download PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        {inv.customer_id && (
                          <button
                            type="button"
                            onClick={() => onViewCustomer(inv.customer_id)}
                            className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                            title="View Customer"
                          >
                            <User className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {inv.status === 'FINALIZED' && canEditFinalized && (
                          <button
                            type="button"
                            onClick={() => handleResumeDraft(inv.id)}
                            className="p-1.5 text-slate-600 hover:text-amber-700 hover:bg-amber-50 rounded"
                            title="Edit Finalized Invoice"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {inv.status === 'FINALIZED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPaymentModalInv(inv);
                              setPaymentAmount(String(inv.amount_paid || inv.grand_total));
                            }}
                            className="p-1.5 text-slate-600 hover:text-emerald-700 hover:bg-slate-100 rounded"
                            title="Record Payment"
                          >
                            <IndianRupee className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {inv.status === 'DRAFT' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleResumeDraft(inv.id)}
                              className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                              title="Edit / Finalize Draft"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteDraft(inv.id)}
                              className="p-1.5 text-slate-600 hover:text-red-700 hover:bg-slate-100 rounded"
                              title="Delete Draft"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        {inv.status === 'FINALIZED' && canCancel && (
                          <button
                            type="button"
                            onClick={() => setCancellingInv(inv)}
                            className="p-1.5 text-slate-600 hover:text-red-700 hover:bg-slate-100 rounded"
                            title="Cancel Invoice & Reverse Stock"
                          >
                            <Ban className="w-3.5 h-3.5" />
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

      {/* Invoice View / Print Modal */}
      {viewingInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 overflow-y-auto p-4 print:p-0 print:bg-white print:static">
          <div className="no-print max-w-[220mm] mx-auto mb-3 flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-sm font-semibold text-slate-900">
              Tax Invoice #{viewingInvoice.invoice_number ?? `DRAFT-${viewingInvoice.id}`} ·{' '}
              <span className="font-normal text-slate-600">{viewingInvoice.buyer_name}</span>
              {viewingInvoice.status === 'CANCELLED' && viewingInvoice.cancel_reason && (
                <span className="ml-2 text-xs text-red-700 font-normal">
                  (Cancelled: {viewingInvoice.cancel_reason})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadInvoicePdf(
                    viewingInvoice.id,
                    `Solanki_Tax_Invoice_${viewingInvoice.invoice_number ?? `DRAFT_${viewingInvoice.id}`}.pdf`
                  ).catch((e) => notify('error', e.message))
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
              >
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </button>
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
                onClick={() => setViewingInvoice(null)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
              >
                <X className="w-3.5 h-3.5" />
                Close
              </button>
            </div>
          </div>
          <InvoicePrintView invoice={viewingInvoice} />
        </div>
      )}

      {/* Cancel Invoice Dialog */}
      <ConfirmDialog
        open={Boolean(cancellingInv)}
        title={`Cancel Tax Invoice #${cancellingInv?.invoice_number}?`}
        description="Cancelling this invoice will automatically reverse all FEFO stock batch deductions and record an auditable transaction. The invoice number will remain permanently reserved and will never be reused."
        confirmLabel="Cancel Invoice & Reverse Stock"
        danger
        requireReason
        reasonLabel="Cancellation Reason"
        reasonPlaceholder="e.g., Buyer order revised, wrong GSTIN, goods returned..."
        loading={cancellingBusy}
        onCancel={() => setCancellingInv(null)}
        onConfirm={handleConfirmCancel}
      />

      {/* Payment Update Modal */}
      {paymentModalInv && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-sm w-full p-6">
            <h3 className="text-base font-semibold text-slate-900 mb-1">
              Update Payment — Bill #{paymentModalInv.invoice_number}
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Grand Total: <strong className="font-mono text-slate-900">{formatINR(paymentModalInv.grand_total)}</strong>
            </p>
            <form onSubmit={handleSavePayment} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Total Amount Received (₹)
                </label>
                <input
                  type="number"
                  min={0}
                  max={paymentModalInv.grand_total}
                  step="0.01"
                  required
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
                <div className="flex gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(String(paymentModalInv.grand_total))}
                    className="text-xs text-blue-700 hover:underline"
                  >
                    Mark Full Paid
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    onClick={() => setPaymentAmount('0')}
                    className="text-xs text-slate-600 hover:underline"
                  >
                    Mark Unpaid
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentModalInv(null)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPayment}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingPayment ? 'Saving...' : 'Save Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
