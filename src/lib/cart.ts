import { MAX_QTY, MAX_UNITS } from '../domain/shop-rules';

export interface CartItem {
  variantId: string;
  qty: number;
}

export interface Cart {
  id: string;
  items: CartItem[];
  /** The order last sent to payment, and what was in it. */
  orderId?: string;
  ordered?: CartItem[];
}

const KEY = 'paperseal-cart';
export const CART_CHANGED = 'paperseal:cart';

const isItem = (item: unknown): item is CartItem => {
  const { variantId, qty } = (item ?? {}) as Partial<CartItem>;
  return typeof variantId === 'string' && Number.isInteger(qty) && qty! > 0 && qty! <= MAX_QTY;
};

export function readCart(): Cart {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Cart>;
    if (typeof saved.id === 'string' && Array.isArray(saved.items)) {
      return {
        id: saved.id,
        items: saved.items.filter(isItem),
        orderId: saved.orderId,
        ordered: Array.isArray(saved.ordered) ? saved.ordered.filter(isItem) : undefined,
      };
    }
  } catch {
    // Nothing saved yet, or storage is unavailable: start with an empty cart.
  }
  return { id: crypto.randomUUID(), items: [] };
}

/** Returns false when the browser refuses to store it. */
export function saveCart(cart: Cart): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(cart));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CART_CHANGED));
  return true;
}

/** Takes the paid order out and keeps anything added since, as a new cart. */
export function removePaid(cart: Cart): boolean {
  const paid = { ...cart, items: cart.ordered ?? cart.items };
  const items = cart.items
    .map((item) => ({ ...item, qty: item.qty - qtyOf(paid, item.variantId) }))
    .filter(isItem);
  return saveCart({ id: crypto.randomUUID(), items });
}

export const countUnits = ({ items }: Cart) => items.reduce((sum, { qty }) => sum + qty, 0);

/** Sets how many of a product the cart holds; 0 removes it. Null when a limit is exceeded. */
export function withQty(cart: Cart, variantId: string, qty: number): Cart | null {
  const known = cart.items.some((item) => item.variantId === variantId);
  const items = (known ? cart.items : [...cart.items, { variantId, qty }])
    .map((item) => (item.variantId === variantId ? { variantId, qty } : item))
    .filter((item) => item.qty > 0);
  const next = { ...cart, items };
  return qty > MAX_QTY || countUnits(next) > MAX_UNITS ? null : next;
}

export const qtyOf = ({ items }: Cart, variantId: string) =>
  items.find((item) => item.variantId === variantId)?.qty ?? 0;

/** Runs now and whenever the cart changes, in this tab or another one. */
export function onCart(listener: (cart: Cart) => void): void {
  const update = () => listener(readCart());
  window.addEventListener(CART_CHANGED, update);
  window.addEventListener('storage', update);
  // The browser may restore this page as it was before the payment page.
  window.addEventListener('pageshow', update);
  update();
}
