import { z } from 'zod';
import type { Env } from './env';
import {
  attachSession,
  findLiveOrder,
  listStock,
  markPaid,
  now,
  release,
  reserve,
  staleOrders,
  type NewOrder,
  type OrderRef,
} from './orders';
import { variants } from '../../src/domain/shop';
import { MAX_QTY, MAX_UNITS, shippingPence } from '../../src/domain/shop-rules';
import { createSession, endSession } from './stripe';

// Longer than starting a payment can take, both attempts included.
const STARTING_SECONDS = 60;
// Stops one visitor from holding the whole shop's stock with unpaid checkouts.
export const MAX_OPEN_CHECKOUTS = 20;

const cartSchema = z.object({
  // Created by the browser and kept until the cart is paid. Ties every attempt to pay it together.
  cartId: z.uuid(),
  items: z
    .array(
      z.object({
        variantId: z.string(),
        qty: z.number().int().min(1).max(MAX_QTY),
        unitPence: z.number().int(),
      }),
    )
    .min(1)
    .max(MAX_UNITS)
    .refine((items) => items.reduce((sum, { qty }) => sum + qty, 0) <= MAX_UNITS)
    .refine((items) => new Set(items.map(({ variantId }) => variantId)).size === items.length),
});

export type CheckoutResult =
  | { status: 200; body: { orderId: string; url: string } }
  | {
      status: 400 | 409 | 502 | 503;
      body: {
        error: 'invalid_cart' | 'prices_changed' | 'already_paid' | 'try_later';
      };
    }
  | { status: 409; body: { error: 'sold_out'; variantIds: string[] } };

/**
 * Closes an unpaid order at Stripe first and only then releases its stock, so a payment that has
 * just gone through is never treated as abandoned.
 */
export async function closeOrder(env: Env, order: OrderRef): Promise<'paid' | 'closed' | 'open'> {
  if (!order.stripe_session_id) {
    if (order.created_at > now() - STARTING_SECONDS) return 'open';
    // The customer never received a payment link, so nobody can pay this order.
    await release(env.DB, order.id);
    return 'closed';
  }
  const session = await endSession(env, order.stripe_session_id);
  if (session?.status === 'expired') {
    await release(env.DB, order.id);
    return 'closed';
  }
  if (session?.status === 'complete' && session.payment_status === 'paid') {
    await markPaid(env.DB, order.id);
    return 'paid';
  }
  return 'open';
}

export async function checkout(
  env: Env,
  siteOrigin: string,
  input: unknown,
): Promise<CheckoutResult> {
  const cart = cartSchema.safeParse(input);
  if (!cart.success || cart.data.items.some(({ variantId }) => !variants.has(variantId))) {
    return { status: 400, body: { error: 'invalid_cart' } };
  }
  const { items, cartId } = cart.data;
  if (items.some((item) => variants.get(item.variantId)?.unitPence !== item.unitPence)) {
    return { status: 409, body: { error: 'prices_changed' } };
  }

  // Going back and paying again must not leave the customer blocked by their own reservation.
  const previous = await findLiveOrder(env.DB, cartId);
  if (previous) {
    // While the earlier payment page may still work, a second one could charge the visitor twice.
    const state = previous.status === 'pending' ? await closeOrder(env, previous) : 'paid';
    if (state === 'paid') return { status: 409, body: { error: 'already_paid' } };
    if (state === 'open') return { status: 503, body: { error: 'try_later' } };
  }

  const productsPence = items.reduce((sum, { qty, unitPence }) => sum + qty * unitPence, 0);
  const shipping = shippingPence(productsPence);
  const order: NewOrder = {
    id: crypto.randomUUID(),
    cartId,
    items,
    shippingPence: shipping,
    totalPence: productsPence + shipping,
  };
  if (!(await reserve(env.DB, order, MAX_OPEN_CHECKOUTS))) {
    const stock = await listStock(env.DB);
    const variantIds = items
      .filter(({ variantId, qty }) => qty > (stock.get(variantId) ?? 0))
      .map(({ variantId }) => variantId);
    // Another tab of the same visitor may be the one holding the stock.
    return variantIds.length === 0 || (await findLiveOrder(env.DB, cartId))
      ? { status: 503, body: { error: 'try_later' } }
      : { status: 409, body: { error: 'sold_out', variantIds } };
  }

  const session = await createSession(env, order, siteOrigin);
  if (!session) {
    await release(env.DB, order.id);
    return { status: 502, body: { error: 'try_later' } };
  }
  await attachSession(env.DB, order.id, session.id);
  return { status: 200, body: { orderId: order.id, url: session.url } };
}

/** Safety net for lost webhooks and interrupted checkouts. */
export async function closeStaleOrders(env: Env): Promise<void> {
  const stale = await staleOrders(env.DB, MAX_OPEN_CHECKOUTS);
  for (const order of stale) {
    try {
      await closeOrder(env, order);
    } catch (error) {
      console.error(`Could not close order ${order.id}.`, error);
    }
  }
}
