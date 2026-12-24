import React from 'react';
import { Printer } from 'lucide-react';
import type { InvoiceRecord } from '../shared/types.ts';
import { formatRackPositions } from '../shared/stockRegister.ts';

export function pickingSlipRows(invoice:InvoiceRecord) {
  const cancelled=invoice.status==='CANCELLED';
  return invoice.items.flatMap(item=>{
    const allocations=(invoice.rack_allocations??[]).filter(a=>a.invoice_item_id===item.id && (cancelled?a.reversed===1:a.reversed===0));
    return allocations.length ? [{id:item.id,name:item.product_name,racks:formatRackPositions(allocations.map(r=>({rack:r.rack_name,number:r.pack_number}))),quantity:allocations.reduce((n,r)=>n+r.quantity_allocated,0)}] : [];
  });
}

function printPickingSlip(invoice:InvoiceRecord) {
  const rows=pickingSlipRows(invoice);
  const win=window.open('', '_blank', 'width=850,height=900');
  if (!win) { window.alert('Allow pop-ups to print the internal picking slip.'); return; }
  const doc=win.document;
  doc.title='Solanki Enterprises - Internal Stock Picking Slip';
  const style=doc.createElement('style');
  style.textContent='body{font:14px Arial,sans-serif;color:#000;margin:24px}h1,h2{text-align:center;margin:8px 0}h1{font-size:21px}h2{font-size:16px}table{border-collapse:collapse;width:100%;margin:22px 0}th,td{border-bottom:1px solid #888;padding:10px;text-align:left;vertical-align:top}th:last-child,td:last-child{text-align:right}p{margin:12px 0}footer{margin-top:30px}tr{break-inside:avoid}@page{size:A4 portrait;margin:12mm}@media print{body{margin:0}}';
  doc.head.appendChild(style);
  const append=(tag:string,value:string,parent:HTMLElement=doc.body)=>{
    const element=doc.createElement(tag);element.textContent=value;parent.appendChild(element);return element;
  };
  append('h1',invoice.supplier_snapshot.business_name||'SOLANKI ENTERPRISES');
  append('h2',invoice.status==='CANCELLED'?'INTERNAL STOCK RETURN SLIP':'INTERNAL STOCK PICKING SLIP');
  append('p',`Invoice No.: ${invoice.invoice_number??'—'}   |   Date: ${invoice.invoice_date}`);
  append('p',`Customer: ${invoice.buyer_name}`);
  const table=doc.createElement('table');doc.body.appendChild(table);
  const header=doc.createElement('tr');table.appendChild(header);
  ['Chemical / Product','Rack / Number','Qty'].forEach(t=>append('th',t,header));
  rows.forEach(row=>{const tr=doc.createElement('tr');table.appendChild(tr);[row.name,row.racks,String(row.quantity)].forEach(t=>append('td',t,tr));});
  append('p',`Total packs: ${rows.reduce((n,r)=>n+r.quantity,0)}`);
  const foot=doc.createElement('footer');doc.body.appendChild(foot);
  append('p',invoice.status==='CANCELLED'?'Returned by: _____________________':'Picked by: _____________________',foot);
  append('p','Verified by: _____________________',foot);
  win.focus();
  win.setTimeout(()=>win.print(),100);
}

export function InvoiceRackAllocations({invoice}:{invoice:InvoiceRecord}) {
  const rows=pickingSlipRows(invoice);
  if (!rows.length) return null;
  return <section className="no-print bg-white p-5 border border-slate-300 rounded-lg text-black">
    <div className="flex flex-wrap justify-between items-center gap-3 border-b pb-3">
      <div>
        <h2 className="font-semibold text-base">{invoice.status==='CANCELLED'?'Internal Stock Return Slip':'Internal Stock Picking Slip'}</h2>
        <p className="text-sm mt-1">Invoice No.: {invoice.invoice_number} · {invoice.supplier_snapshot.business_name}</p>
      </div>
      <button type="button" onClick={()=>printPickingSlip(invoice)} className="inline-flex items-center gap-2 bg-blue-700 text-white font-semibold rounded-md px-4 py-2 text-sm hover:bg-blue-800"><Printer className="w-4 h-4"/> Print Picking Slip</button>
    </div>
    <table className="w-full text-sm mt-3 text-left">
      <thead><tr className="border-b"><th className="p-2">Product</th><th className="p-2">Rack / Number</th><th className="p-2 text-right">Packs</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.id} className="border-b"><td className="p-2">{row.name}</td><td className="p-2 font-mono">{row.racks}</td><td className="p-2 text-right">{row.quantity}</td></tr>)}</tbody>
    </table>
    <p className="font-semibold mt-3">Total packs: {rows.reduce((n,r)=>n+r.quantity,0)}</p>
    <p className="text-sm mt-2">{invoice.status==='CANCELLED'?'Returned':'Picked'} by: ____________________</p>
    <p className="text-sm mt-2">Verified by: ____________________</p>
  </section>;
}
