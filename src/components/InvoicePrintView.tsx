import React from 'react';
import type { InvoiceRecord } from '../shared/types.ts';
import { formatCompactNumber, formatDateIN, round2 } from '../shared/gst.ts';

interface Props {
  invoice: InvoiceRecord;
}

function fmtMoney(n: number): string {
  const val = round2(Number(n) || 0);
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

function fmtDiscount(type: 'PERCENT' | 'FIXED', val: number): string {
  const v = round2(Number(val) || 0);
  if (v === 0) return '0';
  return type === 'PERCENT' ? `${v}%` : `${v}`;
}

export const InvoicePrintView: React.FC<Props> = ({ invoice }) => {
  const sup = invoice.supplier_snapshot;
  const items = invoice.items || [];
  const targetMinRows = 16;
  const fillerCount = Math.max(0, targetMinRows - items.length);
  const bankHeader = sup.bank_branch?.toLowerCase().includes(sup.bank_name.toLowerCase())
    ? sup.bank_branch
    : `${sup.bank_name} ${sup.bank_branch}`.trim();

  const cityStatePin = [invoice.buyer_city, invoice.buyer_state, invoice.buyer_pin]
    .filter((s) => s && s.trim())
    .join(', ');

  const gstSummaryRows = Array.from(items.reduce((groups, item) => {
    const key = `${item.hsn_code || 'N.A.'}|${Number(item.gst_rate) || 0}`;
    const group = groups.get(key) || {
      hsn: item.hsn_code || 'N.A.',
      rate: Number(item.gst_rate) || 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      totalTax: 0,
    };
    group.taxable += Number(item.taxable_amount) || 0;
    group.cgst += Number(item.cgst_amount) || 0;
    group.sgst += Number(item.sgst_amount) || 0;
    group.igst += Number(item.igst_amount) || 0;
    group.totalTax += Number(item.gst_amount) || 0;
    groups.set(key, group);
    return groups;
  }, new Map<string, { hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number; totalTax: number }>()).values());

  return (
    <div className="print-only-container bg-white text-black mx-auto relative select-text" style={{ width: '210mm', minHeight: '280mm', padding: '10mm 10mm', fontFamily: 'Arial, Helvetica, sans-serif' }}>
      {(invoice.status === 'CANCELLED' || invoice.status === 'DRAFT') && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
          aria-hidden="true"
        >
          <span
            className={`text-7xl font-bold tracking-widest uppercase -rotate-35 opacity-15 ${
              invoice.status === 'CANCELLED' ? 'text-red-600' : 'text-slate-500'
            }`}
          >
            {invoice.status}
          </span>
        </div>
      )}

      {/* Supplier Header (centered above outer border, matching Solanki Enterprises printed bill) */}
      <div className="text-center leading-snug mb-2">
        <div className="text-[15px] font-bold tracking-wide uppercase">{sup.business_name}</div>
        <div className="text-[11.5px]">{sup.subtitle || 'Suppliers: All types of Laboratory Chemicals, Glasswares'}</div>
        <div className="text-[11px]">{sup.address}</div>
        <div className="text-[11px]">
          Phone: {sup.phone}, Email: {sup.email}
        </div>
      </div>

      {/* Main Bordered Tax Invoice Frame */}
      <div className="border border-black">
        {/* TAX INVOICE Title */}
        <div className="border-b border-black py-1 text-center">
          <span className="text-[17px] font-bold underline tracking-wider">TAX INVOICE</span>
        </div>

        {/* Upper Two-Column Section: Buyer (Left) & Order/Challan/Bill/Bank (Right) */}
        <div className="grid grid-cols-12 border-b border-black text-[11px]">
          {/* Left Column (Buyer + Buyer GSTIN) */}
          <div className="col-span-5 border-r border-black flex flex-col justify-between">
            <div className="p-1.5 leading-snug min-h-[100px]">
              <div className="font-bold">Buyer</div>
              <div>To,</div>
              <div className="font-bold text-[12px] mt-0.5">{invoice.buyer_name || '-'}</div>
              {invoice.buyer_address && <div className="whitespace-pre-line">{invoice.buyer_address}</div>}
              {cityStatePin && <div>{cityStatePin}</div>}
            </div>
            <div className="border-t border-black py-1 px-1.5 text-center font-bold text-[11px] font-mono">
              {invoice.buyer_gstin ? invoice.buyer_gstin : 'Unregistered / N.A.'}
            </div>
          </div>

          {/* Right Column (Order, Challan, Bill No, Bank Details) */}
          <div className="col-span-7 flex flex-col">
            {/* Row 1: Your Order No | Date */}
            <div className="grid grid-cols-12 border-b border-black min-h-[21px]">
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black">Your Order No</div>
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black font-medium truncate">
                {invoice.order_no || ''}
              </div>
              <div className="col-span-1 px-1 py-0.5 border-r border-black">Date:</div>
              <div className="col-span-3 px-1 py-0.5 text-center font-mono text-[10.5px]">
                {formatDateIN(invoice.order_date)}
              </div>
            </div>

            {/* Row 2: Delivery Challan | Date */}
            <div className="grid grid-cols-12 border-b border-black min-h-[21px]">
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black">Delivery Challan:</div>
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black font-medium truncate">
                {invoice.delivery_challan_no || ''}
              </div>
              <div className="col-span-1 px-1 py-0.5 border-r border-black">Date:</div>
              <div className="col-span-3 px-1 py-0.5 text-center font-mono text-[10.5px]">
                {formatDateIN(invoice.delivery_challan_date)}
              </div>
            </div>

            {/* Row 3: Bill No. | Date */}
            <div className="grid grid-cols-12 border-b border-black min-h-[22px]">
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black">Bill No.:</div>
              <div className="col-span-4 px-1.5 py-0.5 border-r border-black text-center font-bold font-mono text-[12px]">
                {invoice.invoice_number != null ? invoice.invoice_number : 'DRAFT'}
              </div>
              <div className="col-span-1 px-1 py-0.5 border-r border-black font-bold text-center">Date</div>
              <div className="col-span-3 px-1 py-0.5 text-center font-bold font-mono text-[11px]">
                {formatDateIN(invoice.invoice_date)}
              </div>
            </div>

            {/* Row 4: Bank Details */}
            <div className="border-b border-black px-1.5 py-0.5 text-center min-h-[20px]">
              Bank Details: {bankHeader}
            </div>

            {/* Row 5: Current A/c No */}
            <div className="border-b border-black px-1.5 py-0.5 min-h-[20px]">
              Current A/c No. <span className="font-mono">{sup.bank_account_no}</span>
            </div>

            {/* Row 6: IFSC Code */}
            <div className="px-1.5 py-0.5 font-bold min-h-[20px]">
              IFSC Code: <span className="font-mono">{sup.bank_ifsc}</span>
            </div>
          </div>
        </div>

        {/* 12-Column Product Table */}
        <table className="w-full border-collapse text-[10.5px] tabular-nums">
          <thead>
            <tr className="border-b border-black font-bold text-center">
              <th className="border-r border-black py-1 px-1 w-[4%]">No.</th>
              <th className="border-r border-black py-1 px-1.5 text-left w-[24%]">Name of the Item</th>
              <th className="border-r border-black py-1 px-1 w-[9%]">HSN</th>
              <th className="border-r border-black py-1 px-1 w-[5%]">GST</th>
              <th className="border-r border-black py-1 px-1 w-[5%]">Qty</th>
              <th className="border-r border-black py-1 px-1 w-[7.5%]">Rate</th>
              <th className="border-r border-black py-1 px-1 w-[5.5%]">Dis</th>
              <th className="border-r border-black py-1 px-1 w-[7.5%]">Dis Rate</th>
              <th className="border-r border-black py-1 px-1 w-[8.5%]">Amount</th>
              <th className="border-r border-black py-1 px-1 w-[8%]">GST Amount</th>
              <th className="border-r border-black py-1 px-1 w-[6%]">Unit</th>
              <th className="py-1 px-1 w-[10%]">Final Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, idx) => (
              <tr key={idx} className="border-b border-black h-[22px]">
                <td className="border-r border-black px-1 text-center font-bold">{item.serial_no}</td>
                <td className="border-r border-black px-1.5 text-left font-bold">{item.product_name}</td>
                <td className="border-r border-black px-1 text-center font-mono">{item.hsn_code}</td>
                <td className="border-r border-black px-1 text-center">{formatCompactNumber(item.gst_rate)}%</td>
                <td className="border-r border-black px-1 text-right">{formatCompactNumber(item.quantity)}</td>
                <td className="border-r border-black px-1 text-right">{fmtMoney(item.rate)}</td>
                <td className="border-r border-black px-1 text-right">
                  {fmtDiscount(item.discount_type, item.discount_value)}
                </td>
                <td className="border-r border-black px-1 text-right">{fmtMoney(item.discounted_rate)}</td>
                <td className="border-r border-black px-1 text-right font-bold">{fmtMoney(item.taxable_amount)}</td>
                <td className="border-r border-black px-1 text-right font-bold">{fmtMoney(item.gst_amount)}</td>
                <td className="border-r border-black px-1 text-center">{item.unit}</td>
                <td className="px-1 text-right font-bold">{fmtMoney(item.final_amount)}</td>
              </tr>
            ))}

            {/* Empty filler rows replicating the Solanki Enterprises printed invoice grid */}
            {Array.from({ length: fillerCount }).map((_, idx) => (
              <tr key={`empty-${idx}`} className="border-b border-black h-[21px]">
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td className="border-r border-black">&nbsp;</td>
                <td>&nbsp;</td>
              </tr>
            ))}

            {/* Subtotal Row */}
            <tr className="border-b border-black h-[23px] font-bold">
              <td className="border-r border-black" colSpan={8}></td>
              <td className="border-r border-black px-1 text-right">{fmtMoney(invoice.total_taxable)}</td>
              <td className="border-r border-black px-1 text-right">{fmtMoney(invoice.total_gst)}</td>
              <td className="border-r border-black"></td>
              <td className="px-1 text-right">{fmtMoney(invoice.grand_total)}</td>
            </tr>
          </tbody>
        </table>

        {/* Totals & Amount in Words Rows */}
        <div className="text-[11px] font-bold tabular-nums">
          <div className="grid grid-cols-12 border-b border-black">
            <div className="col-span-10 border-r border-black px-1.5 py-1">
              Total Amount With GST: {invoice.amount_in_words}
            </div>
            <div className="col-span-2 px-1.5 py-1 text-right font-mono">{fmtMoney(invoice.grand_total)}</div>
          </div>

          {invoice.tax_type === 'INTRA_STATE' ? (
            <>
              <div className="grid grid-cols-12 border-b border-black">
                <div className="col-span-10 border-r border-black px-1.5 py-1">
                  Total Amount of CGST: {invoice.cgst_in_words}
                </div>
                <div className="col-span-2 px-1.5 py-1 text-right font-mono">{fmtMoney(invoice.total_cgst)}</div>
              </div>
              <div className="grid grid-cols-12 border-b border-black">
                <div className="col-span-10 border-r border-black px-1.5 py-1">
                  Total Amount of SGST: {invoice.sgst_in_words}
                </div>
                <div className="col-span-2 px-1.5 py-1 text-right font-mono">{fmtMoney(invoice.total_sgst)}</div>
              </div>
            </>
          ) : (
            <div className="grid grid-cols-12 border-b border-black">
              <div className="col-span-10 border-r border-black px-1.5 py-1">
                Total Amount of IGST: {invoice.igst_in_words}
              </div>
              <div className="col-span-2 px-1.5 py-1 text-right font-mono">{fmtMoney(invoice.total_igst)}</div>
            </div>
          )}
        </div>

        {/* HSN/SAC-wise GST Summary */}
        <div className="border-b border-black">
          <div className="px-2 py-1 text-[10px] font-bold">HSN/SAC-wise GST Summary</div>
          {invoice.tax_type === 'INTRA_STATE' ? (
            <table className="w-full border-collapse text-[9px] tabular-nums">
              <thead><tr className="border-y border-black font-bold">
                <th className="px-1 py-1 text-left">HSN/SAC</th>
                <th className="px-1 py-1 text-right">Taxable Value</th>
                <th className="px-1 py-1 text-right">CGST Rate</th>
                <th className="px-1 py-1 text-right">CGST Amount</th>
                <th className="px-1 py-1 text-right">SGST Rate</th>
                <th className="px-1 py-1 text-right">SGST Amount</th>
                <th className="px-1 py-1 text-right">Total Tax</th>
              </tr></thead>
              <tbody>
                {gstSummaryRows.map((row, index) => <tr key={index} className="border-b border-black">
                  <td className="px-1 py-1">{row.hsn}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.taxable))}</td>
                  <td className="px-1 py-1 text-right">{formatCompactNumber(row.rate / 2)}%</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.cgst))}</td>
                  <td className="px-1 py-1 text-right">{formatCompactNumber(row.rate / 2)}%</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.sgst))}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.totalTax))}</td>
                </tr>)}
                <tr className="font-bold">
                  <td className="px-1 py-1">Total</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(invoice.total_taxable)}</td>
                  <td></td><td className="px-1 py-1 text-right">{fmtMoney(invoice.total_cgst)}</td>
                  <td></td><td className="px-1 py-1 text-right">{fmtMoney(invoice.total_sgst)}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(invoice.total_gst)}</td>
                </tr>
              </tbody>
            </table>
          ) : (
            <table className="w-full border-collapse text-[9px] tabular-nums">
              <thead><tr className="border-y border-black font-bold">
                <th className="px-1 py-1 text-left">HSN/SAC</th>
                <th className="px-1 py-1 text-right">Taxable Value</th>
                <th className="px-1 py-1 text-right">IGST Rate</th>
                <th className="px-1 py-1 text-right">IGST Amount</th>
                <th className="px-1 py-1 text-right">Total Tax Amount</th>
              </tr></thead>
              <tbody>
                {gstSummaryRows.map((row, index) => <tr key={index} className="border-b border-black">
                  <td className="px-1 py-1">{row.hsn}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.taxable))}</td>
                  <td className="px-1 py-1 text-right">{formatCompactNumber(row.rate)}%</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.igst))}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(round2(row.totalTax))}</td>
                </tr>)}
                <tr className="font-bold">
                  <td className="px-1 py-1">Total</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(invoice.total_taxable)}</td>
                  <td></td>
                  <td className="px-1 py-1 text-right">{fmtMoney(invoice.total_igst)}</td>
                  <td className="px-1 py-1 text-right">{fmtMoney(invoice.total_gst)}</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        {/* Supplier GSTIN & PAN */}
        <div className="border-b border-black px-2 py-1 text-[11.5px] font-bold font-mono flex flex-wrap gap-8">
          <span>GSTIN No.: {sup.gstin}</span>
          <span>Company&apos;s PAN No.: {sup.pan}</span>
        </div>

        {/* Declaration & Authorized Signatory Footer */}
        <div className="grid grid-cols-12 min-h-[72px]">
          <div className="col-span-7 border-r border-black p-1.5 text-[10px] leading-snug">
            <span className="font-bold">Declaration: </span>
            {sup.declaration ||
              'We hereby declare that this invoice shows the actual price of the goods described and all particulars are true and correct.'}
          </div>
          <div className="col-span-5 p-2 flex flex-col justify-end items-center">
            <div className="text-[12px] font-bold tracking-wide">
              For {sup.business_name.toUpperCase()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
