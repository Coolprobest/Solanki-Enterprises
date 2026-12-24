import type { InvoiceItemInput, Product } from './types.ts';
import { roundQuantity } from './gst.ts';

export interface CartLine {
  product: Product;
  preferredRack?: string;
  // Keep the input text so a user can clear the field while editing.
  quantity: string;
}

/** The same invoice description and default rate used by product search. */
export function invoiceProductFields(product: Product) {
  return {
    product_id: product.id,
    product_name: [product.name, product.packing ? `(${product.packing})` : '', product.purity ? `Purity: ${product.purity}` : '', product.grade || '', product.manufacturer || ''].filter(Boolean).join(' · '),
    hsn_code: product.hsn_code,
    gst_rate: product.gst_rate,
    rate: product.reference_price ?? product.selling_price,
    unit: product.unit,
  };
}

export function cartQuantityError(product: Product, quantity: string): string | null {
  const qty = Number(quantity);
  if (!product.is_active) return 'Product is no longer active.';
  if (!quantity.trim() || !Number.isFinite(qty) || qty <= 0 || roundQuantity(qty) !== qty)
    return 'Enter a positive quantity (up to 6 decimal places).';
  if (product.rack_tracked && !Number.isSafeInteger(qty))
    return 'Enter a whole number of packs.';
  if (qty > roundQuantity(product.available_stock))
    return `Only ${roundQuantity(product.available_stock)} ${product.unit} available.`;
  return null;
}

/** Return the next addable quantity, or null if already at the stock limit. */
export function nextCartQuantity(product: Product, current?: string): string | null {
  if (!product.is_active) return null;
  const stock = product.rack_tracked ? Math.floor(product.available_stock) : roundQuantity(product.available_stock);
  const existing = current === undefined ? 0 : Number(current);
  if (current !== undefined && cartQuantityError(product, current)) return null;
  if (!Number.isFinite(stock) || stock <= existing) return null;
  const quantity = String(roundQuantity(Math.min(stock, existing + 1)));
  return cartQuantityError(product, quantity) ? null : quantity;
}

export function addProductToCart(cart: CartLine[], product: Product): CartLine[] {
  const existing = cart.find(line => line.product.id === product.id);
  const quantity = nextCartQuantity(product, existing?.quantity);
  if (quantity === null) return cart;
  return existing
    ? cart.map(line => line.product.id === product.id ? { ...line, product, quantity } : line)
    : [...cart, { product, quantity }];
}

/** Refresh by stable product ID; never merge products by chemical name. */
export function refreshCart(cart: CartLine[], products: Product[]): CartLine[] {
  const byId = new Map(products.map(product => [product.id, product]));
  return cart.map(line => ({
    ...line,
    product: byId.get(line.product.id) || { ...line.product, is_active: 0, available_stock: 0 },
  }));
}

export function cartInvoiceItems(cart: CartLine[]): InvoiceItemInput[] {
  if (cart.length === 0) throw new Error('Add a product to the cart first.');
  return cart.map(({ product, quantity, preferredRack }) => {
    const error = cartQuantityError(product, quantity);
    if (error) throw new Error(`${invoiceProductFields(product).product_name}: ${error}`);
    return { ...invoiceProductFields(product), quantity: Number(quantity), preferred_rack: preferredRack || null, discount_type: 'PERCENT', discount_value: 0 };
  });
}
