import React, { useEffect, useMemo, useState } from 'react';
import { Archive, RefreshCw, Search, ArrowLeft, PackagePlus, PackageMinus, ArrowRightLeft, History } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatRackPositions, compareRackNames } from '../shared/stockRegister.ts';

import { RackStockMovementModal, type RackPack, type RackMovementMode } from '../components/RackStockMovementModal.tsx';
import type { UserProfile } from '../shared/types.ts';

const matches=(p:RackPack,q:string)=>[p.rack,p.number,p.name,p.packing,p.manufacturer,p.grade,p.purity].some(v=>String(v??'').toLowerCase().includes(q));
export function RackManagementPage({user,notify}:{user:UserProfile;notify:(type:'success'|'error',message:string)=>void}) {
  const [packs,setPacks]=useState<RackPack[]>([]);
  const [knownRacks,setKnownRacks]=useState<string[]>([]);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const [search,setSearch]=useState('');
  const [selected,setSelected]=useState('');
  const [movement,setMovement]=useState<{mode:RackMovementMode; productId?:number}|null>(null);
  const canAdjust = user.role==='ADMIN'||user.permissions.canAdjustStock;
  const buttonClass='inline-flex items-center gap-1.5 border border-slate-300 bg-white px-3 py-2 rounded-md text-sm font-medium hover:bg-blue-50 disabled:opacity-50';

  const load=async()=>{setLoading(true);try{const res=await apiRequest<{packs:RackPack[];racks:string[]}>('/stock/racks');setPacks(res.packs);setKnownRacks(res.racks??[]);setRevision(n=>n+1);}catch(e:any){notify('error',e.message);}finally{setLoading(false);}};
  useEffect(()=>{void load();},[]);
  const groups=useMemo(()=>{
    const m=new Map<string,RackPack[]>(knownRacks.map(rack=>[rack,[]]));
    for(const p of packs){if(!m.has(p.rack))m.set(p.rack,[]);m.get(p.rack)!.push(p);}
    return [...m].sort(([a],[b])=>compareRackNames(a,b));
  },[packs,knownRacks]);
  const q=search.trim().toLowerCase();
  const rackPacks=groups.find(([rack])=>rack===selected)?.[1]??[];
  const selectedPacks=rackPacks.filter(p=>matches(p,q));
  const productGroups=useMemo(()=>{
    const m=new Map<number,RackPack[]>();
    for(const p of selectedPacks){if(!m.has(p.product_id))m.set(p.product_id,[]);m.get(p.product_id)!.push(p);}
    return [...m.values()].map(ps=>ps.sort((a,b)=>a.number-b.number)).sort((a,b)=>a[0].number-b[0].number||a[0].product_id-b[0].product_id);
  },[selectedPacks]);
  return <div className="space-y-4 text-black">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold">Rack Management</h1><p className="text-sm mt-1">{groups.filter(([,ps])=>ps.length>0).length} occupied racks · {packs.length.toLocaleString()} numbered packs</p></div>
      <button type="button" disabled={loading} onClick={load} className="inline-flex items-center gap-2 bg-white border border-slate-300 px-3 py-2 rounded-md text-sm font-medium"><RefreshCw className="w-4 h-4"/> Refresh</button>
    </div>
    <div className="relative"><Search className="w-4 h-4 absolute left-3 top-3"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search racks, pack numbers, products, grades or manufacturers" className="w-full border bg-white border-slate-300 rounded-md py-2.5 pl-9 pr-3 text-sm"/></div>
    {loading ? <div className="p-6 bg-white border rounded-md">Loading rack inventory…</div> : selected ? <section className="bg-white border rounded-lg p-4">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-4"><button type="button" onClick={()=>{setSelected('');setSearch('');setHistoryOpen(false);}} className="inline-flex items-center gap-2 border rounded px-3 py-2"><ArrowLeft className="w-4 h-4"/> All racks</button><h2 className="text-lg font-bold">{selected} · {rackPacks.length} packs</h2></div>
      <div className="flex flex-wrap gap-2 mb-4">
        {canAdjust&&<>
        <button type="button" onClick={()=>setMovement({mode:'in'})} className={buttonClass}><PackagePlus className="w-4 h-4"/> Stock In</button>
        <button type="button" disabled={!rackPacks.length} onClick={()=>setMovement({mode:'out'})} className={buttonClass}><PackageMinus className="w-4 h-4"/> Stock Out</button>
        <button type="button" disabled={!rackPacks.length} onClick={()=>setMovement({mode:'transfer'})} className={buttonClass}><ArrowRightLeft className="w-4 h-4"/> Transfer Stock</button>
        </>}
        <button type="button" onClick={()=>setHistoryOpen(open=>!open)} aria-expanded={historyOpen} className={buttonClass}><History className="w-4 h-4"/> {historyOpen?'Hide Movement History':'Movement History'}</button>
      </div>
      <div className="overflow-auto"><table className="w-full text-sm text-left"><thead className="bg-slate-100"><tr><th className="p-3">Product / Variant</th><th className="p-3">Rack / Pack numbers</th><th className="p-3 text-right">Available</th><th className="p-3 text-right">Expired / unavailable</th>{canAdjust&&<th className="p-3">Actions</th>}</tr></thead><tbody className="divide-y">
        {productGroups.map(ps=><tr key={ps[0].product_id}><td className="p-3"><strong>{ps[0].name}</strong><div>{[ps[0].packing,ps[0].manufacturer,ps[0].grade,ps[0].purity].filter(Boolean).join(' · ')}</div></td><td className="p-3 font-mono">{formatRackPositions(ps.filter(p=>p.available).map(p=>({rack:p.rack,number:p.number})))||'—'}{ps.some(p=>!p.available)&&<div className="text-red-800">Unavailable: {formatRackPositions(ps.filter(p=>!p.available).map(p=>({rack:p.rack,number:p.number})))}</div>}</td><td className="p-3 text-right font-semibold">{ps.filter(p=>p.available).length}</td><td className="p-3 text-right">{ps.filter(p=>!p.available).length}</td>{canAdjust&&<td className="p-3"><div className="flex flex-wrap gap-1.5">
          <button type="button" className={buttonClass} onClick={()=>setMovement({mode:'in',productId:ps[0].product_id})}>Stock In</button>
          <button type="button" className={buttonClass} onClick={()=>setMovement({mode:'out',productId:ps[0].product_id})}>Stock Out</button>
          <button type="button" className={buttonClass} onClick={()=>setMovement({mode:'transfer',productId:ps[0].product_id})}>Transfer</button>
        </div></td>}</tr>)}
        {productGroups.length===0&&<tr><td colSpan={canAdjust?5:4} className="p-6 text-center">No matching packs.</td></tr>}
      </tbody></table></div>
      {historyOpen&&<RackMovementHistory rack={selected} revision={revision}/>}
    </section> : <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
      {groups.filter(([rack,ps])=>rack.toLowerCase().includes(q)||ps.some(p=>matches(p,q))).map(([rack,ps])=><button type="button" key={rack} onClick={()=>{setSelected(rack);setSearch('');}} className="bg-white border-2 border-slate-200 rounded-lg p-4 flex flex-col items-center gap-2 hover:border-blue-700 hover:bg-blue-50"><Archive className="w-6 h-6"/><span className="text-lg font-bold">{rack}</span><span className="text-sm">{ps.length? `${ps.filter(p=>p.available).length} available · ${ps.length-ps.filter(p=>p.available).length} unavailable`:'Empty rack'}</span><span className="text-sm underline font-semibold">View stock</span></button>)}
      {groups.filter(([rack,ps])=>rack.toLowerCase().includes(q)||ps.some(p=>matches(p,q))).length===0&&<div className="col-span-full border bg-white rounded-md p-6">No racks match. Import the physical stock master or receive numbered stock.</div>}
    </div>}
    {movement&&selected&&<RackStockMovementModal rack={selected} packs={packs} mode={movement.mode} initialProductId={movement.productId} onClose={()=>setMovement(null)} onComplete={load} notify={notify}/>}
  </div>;
}

function RackMovementHistory({rack,revision}:{rack:string;revision:number}) {
  const [rows,setRows]=useState<any[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    apiRequest<{movements:any[]}>(`/stock/racks/history?rack=${encodeURIComponent(rack)}`)
      .then(result=>{if(active)setRows(result.movements);})
      .catch(err=>{if(active)setError(err.message);})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[rack,revision]);
  return <section className="mt-5 border-t border-slate-300 pt-4">
    <h3 className="font-semibold text-base mb-1">Recent rack movements</h3>
    <p className="text-sm mb-3">Last 100 pack-level entries for {rack}</p>
    {loading?<p>Loading movements…</p>:error?<p role="alert" className="text-red-800">{error}</p>:rows.length===0?<p>No stock movements recorded.</p>:
      <div className="overflow-x-auto max-h-96 overflow-y-auto border rounded-md">
        <table className="w-full text-left text-sm"><thead className="sticky top-0 bg-slate-100"><tr><th className="p-2">Date / time</th><th className="p-2">Product / variant</th><th className="p-2">Pack</th><th className="p-2">Movement</th><th className="p-2 text-right">Change</th><th className="p-2">Reason / reference</th><th className="p-2">By</th></tr></thead>
          <tbody className="divide-y">{rows.map(m=><tr key={m.id}>
            <td className="p-2 whitespace-nowrap">{new Date(String(m.created_at).replace(' ','T')+'Z').toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})}</td>
            <td className="p-2"><strong>{m.name}</strong><div>{[m.packing,m.manufacturer,m.grade].filter(Boolean).join(' · ')}</div></td>
            <td className="p-2 whitespace-nowrap">{m.rack_name} {m.pack_number}</td>
            <td className="p-2">{(String(m.reference_type).startsWith('RACK_')?m.reference_type:m.movement_type).replace(/_/g,' ')}</td>
            <td className="p-2 text-right font-semibold">{m.quantity_change>0?'+':''}{m.quantity_change}</td>
            <td className="p-2">{m.reason}</td><td className="p-2">{m.created_by_name}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
