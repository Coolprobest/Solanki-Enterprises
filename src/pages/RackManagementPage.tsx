import React, { useEffect, useMemo, useState } from 'react';
import { Archive, RefreshCw, Search, ArrowLeft } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatRackPositions, compareRackNames } from '../shared/stockRegister.ts';

interface RackPack {
  rack:string; number:number; product_id:number; qty_remaining:number;
  name:string; packing:string|null; manufacturer:string|null; grade:string|null; purity:string|null; available:number;
}
const matches=(p:RackPack,q:string)=>[p.rack,p.number,p.name,p.packing,p.manufacturer,p.grade,p.purity].some(v=>String(v??'').toLowerCase().includes(q));
export function RackManagementPage({notify}:{notify:(type:'success'|'error',message:string)=>void}) {
  const [packs,setPacks]=useState<RackPack[]>([]);
  const [loading,setLoading]=useState(true);
  const [search,setSearch]=useState('');
  const [selected,setSelected]=useState('');
  const load=async()=>{setLoading(true);try{const res=await apiRequest<{packs:RackPack[]}>('/stock/racks');setPacks(res.packs);}catch(e:any){notify('error',e.message);}finally{setLoading(false);}};
  useEffect(()=>{void load();},[]);
  const groups=useMemo(()=>{
    const m=new Map<string,RackPack[]>();
    for(const p of packs){if(!m.has(p.rack))m.set(p.rack,[]);m.get(p.rack)!.push(p);}
    return [...m].sort(([a],[b])=>compareRackNames(a,b));
  },[packs]);
  const q=search.trim().toLowerCase();
  const selectedPacks=(groups.find(([rack])=>rack===selected)?.[1]??[]).filter(p=>matches(p,q));
  const productGroups=useMemo(()=>{
    const m=new Map<number,RackPack[]>();
    for(const p of selectedPacks){if(!m.has(p.product_id))m.set(p.product_id,[]);m.get(p.product_id)!.push(p);}
    return [...m.values()].map(ps=>ps.sort((a,b)=>a.number-b.number)).sort((a,b)=>a[0].number-b[0].number||a[0].product_id-b[0].product_id);
  },[selectedPacks]);
  return <div className="space-y-4 text-black">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold">Rack Management</h1><p className="text-sm mt-1">{groups.length} occupied racks · {packs.length.toLocaleString()} numbered packs</p></div>
      <button type="button" disabled={loading} onClick={load} className="inline-flex items-center gap-2 bg-white border border-slate-300 px-3 py-2 rounded-md text-sm font-medium"><RefreshCw className="w-4 h-4"/> Refresh</button>
    </div>
    <div className="relative"><Search className="w-4 h-4 absolute left-3 top-3"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search racks, pack numbers, products, grades or manufacturers" className="w-full border bg-white border-slate-300 rounded-md py-2.5 pl-9 pr-3 text-sm"/></div>
    {loading ? <div className="p-6 bg-white border rounded-md">Loading rack inventory…</div> : selected ? <section className="bg-white border rounded-lg p-4">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-4"><button type="button" onClick={()=>{setSelected('');setSearch('');}} className="inline-flex items-center gap-2 border rounded px-3 py-2"><ArrowLeft className="w-4 h-4"/> All racks</button><h2 className="text-lg font-bold">{selected} · {selectedPacks.length} packs</h2></div>
      <div className="overflow-auto"><table className="w-full text-sm text-left"><thead className="bg-slate-100"><tr><th className="p-3">Product / Variant</th><th className="p-3">Rack / Pack numbers</th><th className="p-3 text-right">Available</th><th className="p-3 text-right">Expired / unavailable</th></tr></thead><tbody className="divide-y">
        {productGroups.map(ps=><tr key={ps[0].product_id}><td className="p-3"><strong>{ps[0].name}</strong><div>{[ps[0].packing,ps[0].manufacturer,ps[0].grade,ps[0].purity].filter(Boolean).join(' · ')}</div></td><td className="p-3 font-mono">{formatRackPositions(ps.filter(p=>p.available).map(p=>({rack:p.rack,number:p.number})))||'—'}{ps.some(p=>!p.available)&&<div className="text-red-800">Unavailable: {formatRackPositions(ps.filter(p=>!p.available).map(p=>({rack:p.rack,number:p.number})))}</div>}</td><td className="p-3 text-right font-semibold">{ps.filter(p=>p.available).length}</td><td className="p-3 text-right">{ps.filter(p=>!p.available).length}</td></tr>)}
        {productGroups.length===0&&<tr><td colSpan={4} className="p-6 text-center">No matching packs.</td></tr>}
      </tbody></table></div>
    </section> : <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
      {groups.filter(([,ps])=>ps.some(p=>matches(p,q))).map(([rack,ps])=><button type="button" key={rack} onClick={()=>{setSelected(rack);setSearch('');}} className="bg-white border-2 border-slate-200 rounded-lg p-4 flex flex-col items-center gap-2 hover:border-blue-700 hover:bg-blue-50"><Archive className="w-6 h-6"/><span className="text-lg font-bold">{rack}</span><span className="text-sm">{ps.filter(p=>p.available).length} available · {ps.length-ps.filter(p=>p.available).length} unavailable</span><span className="text-sm underline font-semibold">View stock</span></button>)}
      {groups.filter(([,ps])=>ps.some(p=>matches(p,q))).length===0&&<div className="col-span-full border bg-white rounded-md p-6">No occupied racks match. Import the physical stock master or receive numbered stock.</div>}
    </div>}
  </div>;
}
