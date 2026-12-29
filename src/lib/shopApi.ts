import type { Cart } from './cart';

export type CheckoutError =
  'closed' | 'invalid_cart' | 'prices_changed' | 'already_paid' | 'sold_out' | 'try_later';

export type CheckoutAnswer =
  { orderId: string; url: string } | { error: CheckoutError; variantIds?: string[] };

/** The shop backend's address, or an empty string while online payments are closed. */
export const shopApi = () => document.body.dataset.shopApi ?? '';

/** Units left per product, at most 3. Null when unknown: checkout has the last word anyway. */
export async function fetchStock(): Promise<Record<string, number> | null> {
  if (!shopApi()) return null;
  try {
    const response = await fetch(`${shopApi()}/stock`, { signal: AbortSignal.timeout(8000) });
    return response.ok ? ((await response.json()) as Record<string, number>) : null;
  } catch {
    return null;
  }
}

export async function startCheckout(
  cart: Cart,
  unitPence: (variantId: string) => number,
  botToken?: string,
): Promise<CheckoutAnswer> {
  if (!shopApi()) return { error: 'closed' };
  try {
    const response = await fetch(`${shopApi()}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cartId: cart.id,
        botToken,
        items: cart.items.map((item) => ({ ...item, unitPence: unitPence(item.variantId) })),
      }),
      signal: AbortSignal.timeout(45_000),
    });
    return (await response.json()) as CheckoutAnswer;
  } catch {
    return { error: 'try_later' };
  }
}
