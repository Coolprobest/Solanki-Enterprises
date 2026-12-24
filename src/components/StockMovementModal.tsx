import React, { useEffect, useMemo, useState } from 'react';
import { PackagePlus, PackageMinus, Search, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatCompactNumber } from '../shared/gst.ts';
import { formatRackPositions, parseRackPositions, rackRange, selectRackPositions } from '../shared/stockRegister.ts';
import { cartQuantityError, invoiceProductFields, type CartLine } from '../shared/productCart.ts';
import type { Product } from '../shared/types.ts';

interface Props {
  mode: 'in' | 'out';
  initialProduct?: Product;
  cart: CartLine[];
  onAddToCart: (line: CartLine) => void;
  onReceived: () => void;
  onClose: () => void;
  notify: (type: 'success' | 'error', message: string) => void;
}
export function StockMovementModal({mode, initialProduct, cart, onAddToCart, onReceived, onClose, notify}: Props) {
  const [products,setProducts] = useState<Product[]>(initialProduct ? [initialProduct] : []);
  const [loading,setLoading] = useState(true);
  const [search,setSearch] = useState('');
  const [productId,setProductId] = useState(initialProduct?.id || 0);
  const existing = cart.find(line=>line.product.id===initialProduct?.id);
  const [quantity,setQuantity] = useState(mode==='out' ? existing?.quantity || '1' : '1');
  const [rack,setRack] = useState('');
  const [start,setStart] = useState('1');
  const [preferred,setPreferred] = useState(existing?.preferredRack || '');
  const [reason,setReason] = useState('Stock received');
  const [batch,setBatch] = useState('');
  const [expiry,setExpiry] = useState('');
  const [saving,setSaving] = useState(false);
  useEffect(()=>{
    let active=true;
    apiRequest<{products:Product[]}>('/products').then(res=>{if(active)setProducts(res.products);}).catch(e=>{if(active)notify('error',e.message);}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[notify]);
  const product=products.find(p=>p.id===productId);
  const filtered=useMemo(()=>products.filter(p=>[p.name,p.packing,p.grade,p.manufacturer,p.hsn_code,p.rack_positions].some(v=>String(v??'').toLowerCase().includes(search.toLowerCase().trim()))).slice(0,50),[products,search]);
  const qty=Number(quantity);
  const location=rackRange(rack,Number(start),qty);
  let error:string|null=null;
  if(product && mode==='in') {
    try { parseRackPositions(location,qty); } catch(e:any){error=e.message;}
    if(reason.trim().length<3)error='Enter a reason for the stock receipt.';
  }
  if(product && mode==='out') error=cartQuantityError(product,quantity);
  const pickable=product?.pickable_positions??[];
  const racks=[...new Set(pickable.map(p=>p.rack))];
  const picks=selectRackPositions(pickable,qty,preferred);
  const submit=async()=>{
    if(!product||error||saving||loading)return;
    if(mode==='out'){
      onAddToCart({product,quantity,preferredRack:preferred});
      onClose();return;
    }
    setSaving(true);
    try {
      await apiRequest('/products/'+product.id+'/adjust-stock',{method:'POST',body:{quantity_change:qty,rack_positions:location,batch_number:batch,expiry_date:expiry||null,reason}});
      notify('success',`Stock received: ${qty} packs at ${location}.`);
      onReceived();onClose();
    } catch(e:any){notify('error',e.message||'Could not receive stock.');}
    finally{setSaving(false);}
  };
  const field='w-full border border-slate-400 rounded-md px-3 py-2 text-black bg-white';
  return <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
    <section role="dialog" aria-modal="true" aria-label={mode==='in'?'Stock In':'Stock Out'} className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4 text-black">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold flex items-center gap-2">{mode==='in'?<PackagePlus/>:<PackageMinus/>}{mode==='in'?'Stock In':'Stock Out — Sale Preview'}</h2>
        <button type="button" disabled={saving} aria-label="Close" onClick={onClose}><X/></button>
      </div>
      {product ? <div className="border rounded-md p-3">
        <div className="font-semibold">{invoiceProductFields(product).product_name}</div>
        <div className="flex justify-between text-sm mt-1">Available: {formatCompactNumber(product.available_stock)} {product.unit} <button type="button" className="underline" disabled={saving} onClick={()=>{setProductId(0);setPreferred('');setSearch('');}}>Change product</button></div>
      </div> : <div className="space-y-2">
        <label className="block font-medium">Product</label>
        <div className="relative"><Search className="absolute left-3 top-3 w-4 h-4"/><input className={field+' pl-9'} placeholder="Search product, make, packing or rack" value={search} onChange={e=>setSearch(e.target.value)} /></div>
        <div className="max-h-52 overflow-y-auto divide-y border rounded-md">
          {loading?<div className="p-3">Loading products…</div>:filtered.length?filtered.map(p=><button type="button" key={p.id} className="block w-full p-3 text-left hover:bg-blue-50" onClick={()=>{const line=cart.find(l=>l.product.id===p.id);setProductId(p.id);setQuantity(mode==='out'?line?.quantity||'1':'1');setPreferred(line?.preferredRack||'');}}><strong>{invoiceProductFields(p).product_name}</strong><div className="text-xs">{formatCompactNumber(p.available_stock)} {p.unit} available</div></button>):<div className="p-3">No matching products.</div>}
        </div>
      </div>}
      {product && mode==='in' && <>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm font-medium">Rack location<input className={field} value={rack} onChange={e=>setRack(e.target.value.toUpperCase())} placeholder="C-1"/></label>
          <label className="text-sm font-medium">Stock quantity (packs)<input className={field} type="number" min={1} step={1} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
          <label className="text-sm font-medium">Starting number<input className={field} type="number" min={1} step={1} value={start} onChange={e=>setStart(e.target.value)}/></label>
          <label className="text-sm font-medium">Ending number (automatic)<input className={field+' bg-slate-100'} readOnly value={location?Number(start)+qty-1:''}/></label>
          <label className="text-sm font-medium">Batch number (optional)<input className={field} value={batch} onChange={e=>setBatch(e.target.value)}/></label>
          <label className="text-sm font-medium">Expiry date (optional)<input className={field} type="date" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
        </div>
        <label className="block text-sm font-medium">Receipt reason<input className={field} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div className="p-4 border rounded-lg bg-slate-50 space-y-2"><div className="text-sm">Generated stock location</div><div className="text-xl font-bold">{location||'Enter rack, start number and quantity'}</div><div className="text-sm">New total stock</div><div className="text-xl font-bold">{formatCompactNumber(product.total_stock+(Number.isSafeInteger(qty)&&qty>0?qty:0))} packs</div></div>
        <p className="text-xs">For supplier invoices and purchase accounting, use Purchase / Stock In. This records a direct stock receipt.</p>
      </>}
      {product && mode==='out' && <>
        <label className="block text-sm font-medium">Sale quantity ({product.unit})<input type="number" className={field} min={product.rack_tracked?1:0.000001} max={product.available_stock} step={product.rack_tracked?1:'any'} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
        {racks.length>0 && <fieldset><legend className="font-semibold text-sm mb-2">Preferred rack</legend><div className="flex flex-wrap gap-2">{['',...racks].map(r=><label key={r} className={`inline-flex gap-2 items-center border rounded-md px-3 py-2 ${preferred===r?'border-blue-700 bg-blue-50':'border-slate-300'}`}><input type="radio" checked={preferred===r} onChange={()=>setPreferred(r)}/>{r||'Automatic (FEFO)'}</label>)}</div></fieldset>}
        <div className="p-4 border rounded-md bg-slate-50">
          <h3 className="font-semibold">Stock to retrieve</h3>
          {picks.length ? [...new Set(picks.map(p=>p.rack))].map(r=><div key={r} className="flex items-center justify-between border-b py-2 font-semibold"><span>{formatRackPositions(picks.filter(p=>p.rack===r))}</span><span>{picks.filter(p=>p.rack===r).length} packs</span></div>):<div className="py-3">No numbered packs available for this selection.</div>}
          <div className="flex justify-between mt-3 text-base font-semibold"><span>Remaining stock after sale</span><span>{formatCompactNumber(Math.max(0,product.available_stock-(Number.isFinite(qty)?qty:0)))} {product.unit}</span></div>
        </div>
        <p className="text-xs">Preferred rack first, then other available racks (earliest expiry first within each). Stock is deducted only when the GST invoice is finalized.</p>
      </>}
      {product && error && <div className="text-red-800 text-sm font-semibold" role="alert">{error}</div>}
      <div className="flex justify-end gap-2">
        <button type="button" className="border rounded-md px-4 py-2" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-md px-4 py-2 disabled:opacity-50" disabled={!product||!!error||saving||loading} onClick={submit}>{saving?'Saving…':mode==='in'?'Receive Stock':'Add to Cart'}</button>
      </div>
    </section>
  </div>;
}
