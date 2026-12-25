import React, { useEffect, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

interface Counts {
  products: number;
  occupiedPacks: number;
  invoices: number;
  purchases: number;
  customers: number;
}
interface Props {
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteAllStockDialog({onClose,onDeleted}:Props) {
  const [counts,setCounts]=useState<Counts|null>(null);
  const [loading,setLoading]=useState(true);
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [confirmTestData,setConfirmTestData]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  useEffect(()=>{
    let active=true;
    apiRequest<{counts:Counts}>('/products/test-stock-reset')
      .then(result=>{if(active)setCounts(result.counts);})
      .catch(err=>{if(active)setError(err.message||'Unable to load stock totals.');})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[]);

  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();
    if(!counts||busy||confirmation!=='DELETE ALL'||!confirmTestData||!password)return;
    setBusy(true);setError('');
    try {
      await apiRequest('/products/test-stock-reset',{
        method:'POST',body:{adminPassword:password,confirmation,confirmTestData},
      });
      onDeleted();
    }catch(err:any){setError(err?.message||'Unable to delete stock.');}
    finally{setPassword('');setBusy(false);}
  };

  return <div className="fixed inset-0 z-[70] bg-slate-900/50 flex items-center justify-center p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="delete-all-stock-title" className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-slate-200 bg-white p-6 shadow-xl text-black">
      <div className="flex justify-between items-start gap-3 mb-4">
        <h2 id="delete-all-stock-title" className="flex gap-2 items-center text-lg font-semibold"><Trash2 className="w-5 h-5 text-red-700"/>Delete All Stock?</h2>
        <button type="button" disabled={busy} onClick={onClose} aria-label="Close" className="p-1 hover:bg-slate-100 rounded"><X className="w-5 h-5"/></button>
      </div>
      <div className="rounded-md border border-red-300 bg-red-50 p-3 mb-4 text-sm">
        <p className="font-bold text-red-800">Permanent test-data deletion. No backup will be created.</p>
        <p className="mt-2">All products, stock and rack entries, test invoices and purchases will be removed, and bill numbering will reset. Existing customers, suppliers, admin account and business settings will remain.</p>
        <p className="mt-2 font-semibold">This affects the entire database, including products hidden by your search or filters.</p>
      </div>
      {loading?<p className="mb-4 text-sm">Loading current totals…</p>:counts&&<dl className="grid grid-cols-2 gap-3 rounded-md border bg-slate-50 p-3 mb-4 text-sm">
        <div><dt>Products to remove</dt><dd className="text-lg font-semibold">{counts.products.toLocaleString('en-IN')}</dd></div>
        <div><dt>Numbered packs to remove</dt><dd className="text-lg font-semibold">{counts.occupiedPacks.toLocaleString('en-IN')}</dd></div>
        <div><dt>Test invoices to remove</dt><dd className="text-lg font-semibold">{counts.invoices.toLocaleString('en-IN')}</dd></div>
        <div><dt>Test purchases to remove</dt><dd className="text-lg font-semibold">{counts.purchases.toLocaleString('en-IN')}</dd></div>
      </dl>}
      <form onSubmit={submit} className="space-y-4">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="w-4 h-4 mt-0.5 shrink-0" checked={confirmTestData} onChange={e=>setConfirmTestData(e.target.checked)} disabled={busy} required/>
          <span>I confirm all existing invoices and purchases are test data and may be deleted.</span>
        </label>
        <label className="block text-sm font-medium">Type DELETE ALL to confirm
          <input className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={busy} autoComplete="off" required/>
        </label>
        <label className="block text-sm font-medium">Administrator password
          <input type="password" autoComplete="current-password" maxLength={1024} required className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/>
        </label>
        {error&&<p role="alert" className="text-sm rounded-md border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="border border-slate-300 rounded-md px-4 py-2 text-sm font-medium">Cancel</button>
          <button type="submit" disabled={loading||!counts||busy||!confirmTestData||confirmation!=='DELETE ALL'||!password} className="rounded-md bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white font-semibold px-4 py-2 text-sm">
            {busy?'Deleting…':'Delete All Stock'}
          </button>
        </div>
      </form>
    </section>
  </div>;
}
