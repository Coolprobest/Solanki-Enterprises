import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, PackageMinus, PackagePlus, Search, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { compareRackNames, formatRackPositions, parseRackPositions, rackRange } from '../shared/stockRegister.ts';
import type { Product } from '../shared/types.ts';

export interface RackPack {
  batch_id: number;
  rack: string;
  number: number;
  product_id: number;
  qty_remaining: number;
  name: string;
  packing: string | null;
  manufacturer: string | null;
  grade: string | null;
  purity: string | null;
  available: number;
}

export type RackMovementMode = 'in' | 'out' | 'transfer';
interface Variant {
  id: number;
  name: string;
  packing?: string | null;
  grade?: string | null;
  manufacturer?: string | null;
  purity?: string | null;
}
interface Props {
  rack: string;
  packs: RackPack[];
  mode: RackMovementMode;
  initialProductId?: number;
  onClose: () => void;
  onComplete: () => void;
  notify: (type: 'success' | 'error', message: string) => void;
}

const variant = (p: Variant) => [p.packing, p.manufacturer, p.grade, p.purity].filter(Boolean).join(' · ');
const field = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-black';
const modes = {in:'Stock In',out:'Stock Out',transfer:'Transfer Stock'};

export function RackStockMovementModal({rack,packs,mode,initialProductId,onClose,onComplete,notify}:Props) {
  const rackPacks = useMemo(() => packs.filter(p => p.rack === rack).sort((a,b) => a.number-b.number), [packs,rack]);
  const rackVariants = useMemo(() => {
    const byId = new Map<number,Variant>();
    for (const p of rackPacks) if (!byId.has(p.product_id)) byId.set(p.product_id,{...p,id:p.product_id});
    return [...byId.values()];
  },[rackPacks]);
  const nextNumber = (r:string) => Math.max(0,...packs.filter(p=>p.rack.toUpperCase()===r.trim().toUpperCase()).map(p=>p.number))+1;
  const [products,setProducts] = useState<Variant[]>(mode==='in'?[]:rackVariants);
  const [loading,setLoading] = useState(mode==='in');
  const [search,setSearch] = useState('');
  const [productId,setProductId] = useState(initialProductId || 0);
  const [selected,setSelected] = useState<number[]>([]);
  const [quantity,setQuantity] = useState('1');
  const [destination,setDestination] = useState('');
  const [start,setStart] = useState(String(mode==='in'?nextNumber(rack):1));
  const [batch,setBatch] = useState('');
  const [expiry,setExpiry] = useState('');
  const [reason,setReason] = useState(mode==='in'?'Stock received':mode==='transfer'?'Rack relocation':'');
  const [saving,setSaving] = useState(false);
  const [serverError,setServerError] = useState('');
  useEffect(()=>{
    if(mode!=='in') return;
    let active=true;
    apiRequest<{products:Product[]}>('/products').then(r=>{if(active)setProducts(r.products);})
      .catch(e=>{if(active)setServerError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[mode]);
  const p=products.find(p=>p.id===productId);
  const filtered=products.filter(p=>[p.name,variant(p)].some(v=>v.toLowerCase().includes(search.trim().toLowerCase()))).slice(0,60);
  const productPacks=rackPacks.filter(pack=>pack.product_id===productId);
  const chosen=productPacks.filter(pack=>selected.includes(pack.batch_id));
  const qty=mode==='in'?Number(quantity):chosen.length;
  const targetRack=mode==='in'?rack:destination.trim().toUpperCase();
  const source=formatRackPositions(chosen.map(p=>({rack:p.rack,number:p.number})));
  const target=mode==='out'?'':rackRange(targetRack,Number(start),qty);
  const rackNames=[...new Set(packs.map(p=>p.rack))].filter(r=>r!==rack).sort(compareRackNames);
  let error='';
  if(p){
    if(mode!=='in' && !chosen.length) error='Select the pack numbers to '+(mode==='out'?'remove.':'transfer.');
    else if(mode!=='out'){
      try{
        const positions=parseRackPositions(target,qty);
        if(mode==='transfer' && positions.some(pos=>pos.rack===rack.toUpperCase())) throw new Error('Choose a different destination rack.');
        const occupied=new Set(packs.map(p=>JSON.stringify([p.rack.toUpperCase(),p.number])));
        const conflict=positions.find(pos=>occupied.has(JSON.stringify([pos.rack,pos.number])));
        if(conflict)throw new Error(`Rack position ${conflict.rack} ${conflict.number} is already occupied.`);
      }catch(e:any){error=e.message;}
    }
    if(!error && reason.trim().length<3)error='Enter a reason for the stock movement.';
  }
  const toggle=(id:number)=>setSelected(prev=>prev.includes(id)?prev.filter(v=>v!==id):[...prev,id]);
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();
    if(!p||error||saving||loading)return;
    setSaving(true);setServerError('');
    try{
      if(mode==='in'){
        await apiRequest(`/products/${p.id}/adjust-stock`,{method:'POST',body:{quantity_change:qty,rack_positions:target,batch_number:batch,expiry_date:expiry||null,reason}});
        notify('success',`Received ${qty} pack(s) at ${target}.`);
      }else{
        const result=await apiRequest<{quantity:number;source:string;destination:string|null}>('/stock/racks/move',{
          method:'POST',body:{mode,product_id:p.id,rack,batch_ids:chosen.map(p=>p.batch_id),destination_rack:targetRack,starting_number:Number(start),reason}});
        notify('success',mode==='out'?`Removed ${result.quantity} pack(s) from ${result.source}.`:`Transferred ${result.quantity} pack(s): ${result.source} → ${result.destination}.`);
      }
      onClose();onComplete();
    }catch(e:any){setServerError(e.message||'Stock movement failed.');}
    finally{setSaving(false);}
  };
  const Icon=mode==='in'?PackagePlus:mode==='out'?PackageMinus:ArrowRightLeft;
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="rack-movement-title" className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white rounded-lg shadow-xl p-5 text-black">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 id="rack-movement-title" className="text-xl font-semibold flex items-center gap-2"><Icon className="w-5 h-5"/>{modes[mode]} — {rack}</h2>
        <button type="button" disabled={saving} onClick={onClose} aria-label="Close" className="p-1 rounded hover:bg-slate-100"><X className="w-5 h-5"/></button>
      </div>
      <form className="space-y-4" onSubmit={submit}>
        {!p?<div className="space-y-2">
          <label htmlFor="rack-movement-search" className="block font-medium">Product / variant</label>
          <div className="relative"><Search className="absolute left-3 top-3 w-4 h-4"/><input id="rack-movement-search" type="search" className={field+' pl-9'} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search products, packing, grade or manufacturer"/></div>
          <div className="max-h-48 overflow-y-auto border rounded-md divide-y">
            {loading?<div className="p-3">Loading products…</div>:filtered.length?filtered.map(item=>
              <button type="button" key={item.id} className="w-full p-3 text-left hover:bg-blue-50" onClick={()=>{setProductId(item.id);setSelected([]);}}>
                <strong>{item.name}</strong><div className="text-sm">{variant(item)}</div>
              </button>):<div className="p-3">No matching products.</div>}
          </div>
        </div>:<div className="rounded-md border p-3 flex justify-between gap-3 items-start">
          <div><strong>{p.name}</strong><p className="text-sm">{variant(p)}</p><p className="text-sm mt-1">{productPacks.length} pack(s) on {rack}</p></div>
          <button type="button" disabled={saving} onClick={()=>{setProductId(0);setSelected([]);setSearch('');}} className="text-sm underline whitespace-nowrap">Change product</button>
        </div>}
        {p&&mode!=='in'&&<div className="space-y-2">
          <div className="flex flex-wrap justify-between gap-2 items-center"><label className="font-semibold">Select pack numbers</label><div className="flex gap-3 text-sm"><button type="button" disabled={saving} className="underline" onClick={()=>setSelected(productPacks.map(p=>p.batch_id))}>Select all</button><button type="button" disabled={saving} className="underline" onClick={()=>setSelected([])}>Clear</button></div></div>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 rounded-md border p-3 max-h-48 overflow-y-auto">
            {productPacks.map(pack=><label key={pack.batch_id} className={`flex items-center gap-1.5 rounded border px-2 py-2 text-sm ${selected.includes(pack.batch_id)?'bg-blue-50 border-blue-700':'border-slate-200'}`}>
              <input type="checkbox" disabled={saving} checked={selected.includes(pack.batch_id)} onChange={()=>toggle(pack.batch_id)}/><span>{pack.number}{!pack.available&&<span title="Expired / unavailable" className="text-red-800 font-bold"> *</span>}</span>
            </label>)}
          </div>
          {productPacks.some(pack=>!pack.available)&&<p className="text-sm">* Expired / unavailable packs may be removed or relocated but remain unavailable for sale.</p>}
        </div>}
        {p&&mode!=='out'&&<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {mode==='in'?<label className="text-sm font-medium">Rack location<input className={field+' bg-slate-100'} readOnly value={rack}/></label>:<label className="text-sm font-medium">Destination rack<input className={field} required list="rack-destinations" disabled={saving} placeholder="e.g. C-2" value={destination} onChange={e=>{setDestination(e.target.value.toUpperCase());setStart(String(nextNumber(e.target.value)));}}/><datalist id="rack-destinations">{rackNames.map(r=><option key={r} value={r}/>)}</datalist></label>}
          <label className="text-sm font-medium">Quantity (packs)<input className={field+(mode==='transfer'?' bg-slate-100':'')} readOnly={mode==='transfer'} disabled={saving} type="number" min={1} step={1} required value={mode==='in'?quantity:qty} onChange={e=>setQuantity(e.target.value)}/></label>
          <label className="text-sm font-medium">Starting number<input className={field} disabled={saving} type="number" min={1} step={1} required value={start} onChange={e=>setStart(e.target.value)}/></label>
          <label className="text-sm font-medium">Ending number (automatic)<input className={field+' bg-slate-100'} readOnly value={target?Number(start)+qty-1:''}/></label>
          {mode==='in'&&<><label className="text-sm font-medium">Batch number (optional)<input className={field} disabled={saving} value={batch} onChange={e=>setBatch(e.target.value)}/></label><label className="text-sm font-medium">Expiry date (optional)<input className={field} disabled={saving} type="date" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label></>}
        </div>}
        {p&&<><label className="block text-sm font-medium">Reason<input className={field} required minLength={3} maxLength={1000} disabled={saving} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reason for stock adjustment"/></label>
          <div className="rounded-md bg-slate-50 border p-3 space-y-2">
            {mode!=='in'&&<div><p className="text-sm">From</p><strong>{source||'Select packs'}</strong></div>}
            {mode!=='out'&&<div><p className="text-sm">{mode==='transfer'?'To':'Generated stock location'}</p><strong>{target||'Enter destination and pack numbers'}</strong></div>}
            <div className="flex justify-between"><span>Pack count</span><strong>{Number.isSafeInteger(qty)&&qty>0?qty:0}</strong></div>
            <p className="text-sm">{mode==='transfer'?'Total stock remains unchanged. The source and destination are recorded.':mode==='out'?'This removes stock immediately without creating an invoice.':'This is a direct stock receipt, not a supplier invoice.'}</p>
          </div>
        </>}
        {p&&error&&<p role="alert" className="text-red-800 text-sm">{error}</p>}
        {serverError&&<p role="alert" className="text-red-800 text-sm">{serverError}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} className="border border-slate-300 rounded-md px-4 py-2" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={!p||!!error||saving||loading} className="bg-blue-700 rounded-md px-4 py-2 text-white font-semibold disabled:opacity-50">{saving?'Saving…':mode==='in'?'Receive Stock':mode==='out'?'Remove Selected Packs':'Transfer Selected Packs'}</button>
        </div>
      </form>
    </section>
  </div>;
}
