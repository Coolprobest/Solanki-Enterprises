import React from 'react';
import type { InvoiceRecord } from '../shared/types.ts';
import { formatRackPositions } from '../shared/stockRegister.ts';
export function InvoiceRackAllocations({invoice}:{invoice:InvoiceRecord}) {
  const allocations = invoice.rack_allocations ?? [];
  if (!allocations.length) return null;
  return <section className="no-print bg-white p-4 border border-slate-300 rounded-lg">
    <h2 className="font-semibold text-sm">{invoice.status==='CANCELLED'?'Returned rack numbers':'Internal stock picking list'}</h2>
    <p className="text-xs mt-1">Physical pack locations — not included on the customer invoice.</p>
    <table className="w-full text-sm mt-3 text-left">
      <thead><tr className="border-b"><th className="p-2">Product</th><th className="p-2">Rack / pack numbers</th><th className="p-2 text-right">Packs</th></tr></thead>
      <tbody>{invoice.items.map(item=>{
        const rows = allocations.filter(a=>a.invoice_item_id===item.id && (invoice.status==='CANCELLED'?a.reversed===1:a.reversed===0));
        if(!rows.length) return null;
        return <tr key={item.id} className="border-b"><td className="p-2">{item.product_name}</td><td className="p-2 font-mono">{formatRackPositions(rows.map(r=>({rack:r.rack_name,number:r.pack_number})))}</td><td className="p-2 text-right">{rows.reduce((n,r)=>n+r.quantity_allocated,0)}</td></tr>;
      })}</tbody>
    </table>
  </section>;
}
