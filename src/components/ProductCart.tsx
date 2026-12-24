import React from 'react';
import { FilePlus2, ShoppingCart, Trash2, X } from 'lucide-react';
import { cartQuantityError, invoiceProductFields, type CartLine } from '../shared/productCart.ts';
import { formatRackPositions, selectRackPositions } from '../shared/stockRegister.ts';
import { formatCompactNumber, formatINR } from '../shared/gst.ts';

interface ProductCartProps {
  cart: CartLine[];
  checking: boolean;
  onQuantityChange: (id: number, value: string) => void;
  onRemove: (id: number) => void;
  onPreferredRackChange: (id: number, rack: string) => void;
  onClear: () => void;
  onClose: () => void;
  onCheckout: () => void;
}

export function ProductCart({ cart, checking, onQuantityChange, onRemove, onPreferredRackChange, onClear, onClose, onCheckout }: ProductCartProps) {
  const hasErrors = cart.some(({ product, quantity }) => cartQuantityError(product, quantity) !== null);
  return (
    <section id="product-cart" aria-label="Product cart" className="bg-white border-2 border-slate-300 rounded-lg p-4 text-black">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="text-base font-semibold flex items-center gap-2"><ShoppingCart className="w-5 h-5" /> Cart ({cart.length})</h2>
        <div className="flex items-center gap-2">
          {cart.length > 0 && <button type="button" disabled={checking} onClick={onClear} className="px-3 py-2 text-sm border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50">Clear cart</button>}
          <button type="button" aria-label="Close cart" onClick={onClose} className="p-2 border border-slate-300 rounded-md hover:bg-slate-50"><X className="w-4 h-4" /></button>
        </div>
      </div>
      {cart.length === 0 ? (
        <p className="text-sm py-4">Your cart is empty. Search for products and click Add to Cart.</p>
      ) : (
        <>
          <div className="overflow-auto max-h-64">
            <table className="w-full text-sm border-collapse">
              <thead className="sticky top-0 bg-slate-100">
                <tr>
                  <th className="text-left font-semibold p-2">Product / Variant</th>
                  <th className="text-right font-semibold p-2">Available stock</th>
                  <th className="text-right font-semibold p-2">Reference price</th>
                  <th className="text-left font-semibold p-2">Quantity</th>
                  <th className="text-right font-semibold p-2">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {cart.map(({product, quantity, preferredRack}) => {
                  const error = cartQuantityError(product, quantity);
                  return (
                    <tr key={product.id}>
                      <td className="p-2 min-w-44">
                        <div className="font-semibold">{product.name}</div>
                        <div className="text-xs">{[product.packing, product.grade, product.manufacturer, product.purity].filter(Boolean).join(' · ')}</div>
                        {!!product.pickable_positions?.length && <div className="mt-2">
                          <label className="text-xs font-semibold">Preferred rack
                            <select disabled={checking} value={preferredRack||''} onChange={e=>onPreferredRackChange(product.id,e.target.value)} className="block border rounded p-1 text-black bg-white w-full">
                              <option value="">Automatic (FEFO)</option>
                              {[...new Set(product.pickable_positions.map(p=>p.rack))].map(r=><option key={r} value={r}>{r}</option>)}
                            </select>
                          </label>
                          <div className="text-xs mt-1 font-medium">Pick: {formatRackPositions(selectRackPositions(product.pickable_positions,Number(quantity),preferredRack))||'—'}</div>
                        </div>}
                        {error && <div className="text-xs font-medium text-red-800 mt-1" role="alert">{error}</div>}
                      </td>
                      <td className="p-2 text-right whitespace-nowrap">{formatCompactNumber(product.available_stock)} {product.unit}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {product.reference_price_is_por ? 'POR' : product.reference_price == null ? '—' : formatINR(product.reference_price)}
                        {product.reference_price == null && <div className="text-xs">Default: {formatINR(invoiceProductFields(product).rate)}</div>}
                      </td>
                      <td className="p-2">
                        <input aria-label={`Quantity for ${invoiceProductFields(product).product_name}`} aria-invalid={!!error} type="number" min={product.rack_tracked ? 1 : 0.000001} max={product.available_stock} step={product.rack_tracked ? 1 : 'any'} value={quantity} onChange={e => onQuantityChange(product.id, e.target.value)} disabled={checking} className={`w-24 px-2 py-2 rounded-md border text-black ${error ? 'border-red-600' : 'border-slate-400'}`} />
                      </td>
                      <td className="p-2 text-right">
                        <button type="button" disabled={checking} onClick={() => onRemove(product.id)} aria-label={`Remove ${invoiceProductFields(product).product_name}`} className="p-2 rounded border border-slate-300 hover:bg-slate-100 disabled:opacity-50"><Trash2 className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
            <p className="text-xs">Rates stay editable in the invoice. Stock is deducted only when the invoice is finalized.</p>
            <button type="button" disabled={checking || hasErrors} onClick={onCheckout} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50">
              <FilePlus2 className="w-4 h-4" /> {checking ? 'Checking stock…' : 'Create GST Invoice'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
