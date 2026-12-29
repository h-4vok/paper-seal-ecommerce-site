import type { D1Database } from '@cloudflare/workers-types';

export interface OrderItem {
  variantId: string;
  qty: number;
  unitPence: number;
}

export interface NewOrder {
  id: string;
  cartId: string;
  items: OrderItem[];
  shippingPence: number;
  totalPence: number;
}

export interface OrderRef {
  id: string;
  status: string;
  stripe_session_id: string | null;
  created_at: number;
}

export const now = () => Math.floor(Date.now() / 1000);

const isConstraintError = (error: unknown) => /constraint failed/i.test(String(error));

export const STALE_SECONDS = 45 * 60;

/** Moves stock for an order only while it is in `status`, so running it twice changes nothing. */
const moveStock = (db: D1Database, id: string, status: string, sign: '+' | '-') =>
  db
    .prepare(
      `UPDATE stock SET available = available ${sign} i.qty
       FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE o.id = ? AND o.status = ? AND stock.variant_id = i.variant_id`,
    )
    .bind(id, status);

/**
 * Takes the stock for a whole order or none of it. A batch is one transaction, and a constraint
 * aborts it when a unit is missing, the product was never counted, the cart already has a live
 * order or too many checkouts are open.
 */
export async function reserve(db: D1Database, order: NewOrder, maxOpen: number): Promise<boolean> {
  const createdAt = now();
  try {
    await db.batch([
      // Older pending orders are left to the periodic check and do not count as open.
      db
        .prepare(
          `INSERT INTO orders (id, cart_id, shipping_pence, total_pence, created_at)
           SELECT ?, ?, ?, ?, ? WHERE
             (SELECT count(*) FROM orders WHERE status = 'pending' AND created_at >= ?) < ?`,
        )
        .bind(
          order.id,
          order.cartId,
          order.shippingPence,
          order.totalPence,
          createdAt,
          createdAt - STALE_SECONDS,
          maxOpen,
        ),
      db
        .prepare(
          `INSERT INTO order_items (order_id, variant_id, qty, unit_pence)
           SELECT ?, value ->> 'variantId', value ->> 'qty', value ->> 'unitPence' FROM json_each(?)`,
        )
        .bind(order.id, JSON.stringify(order.items)),
      moveStock(db, order.id, 'pending', '-'),
    ]);
    return true;
  } catch (error) {
    if (isConstraintError(error)) return false;
    throw error;
  }
}

/** Gives the stock of an unpaid order back, once. */
export async function release(db: D1Database, id: string): Promise<void> {
  await db.batch([
    moveStock(db, id, 'pending', '+'),
    db.prepare("UPDATE orders SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(id),
  ]);
}

/**
 * Records a payment. If the reservation was already released, takes the stock again. When it is
 * gone, or the cart has a newer order, this one becomes a conflict, which the owner has to refund.
 */
export async function markPaid(db: D1Database, id: string): Promise<void> {
  const paid = (from: string) =>
    db
      .prepare("UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ? AND status = ?")
      .bind(now(), id, from);
  const { meta } = await paid('pending').run();
  if (meta.changes > 0) return;
  try {
    await db.batch([moveStock(db, id, 'expired', '-'), paid('expired')]);
  } catch (error) {
    if (!isConstraintError(error)) throw error;
    await db
      .prepare("UPDATE orders SET status = 'conflict' WHERE id = ? AND status = 'expired'")
      .bind(id)
      .run();
    console.error(`Order ${id} was paid too late to be fulfilled. Refund it in Stripe.`);
  }
}

export async function attachSession(db: D1Database, id: string, sessionId: string): Promise<void> {
  await db
    .prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?')
    .bind(sessionId, id)
    .run();
}

export function findOrder(db: D1Database, id: string): Promise<OrderRef | null> {
  return db
    .prepare('SELECT id, status, stripe_session_id, created_at FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRef>();
}

/** The cart's order that is paid or can still be paid. */
export function findLiveOrder(db: D1Database, cartId: string): Promise<OrderRef | null> {
  return db
    .prepare(
      `SELECT id, status, stripe_session_id, created_at FROM orders
       WHERE cart_id = ? AND status IN ('pending', 'paid')`,
    )
    .bind(cartId)
    .first<OrderRef>();
}

export async function staleOrders(db: D1Database, limit: number): Promise<OrderRef[]> {
  const { results } = await db
    .prepare(
      `SELECT id, status, stripe_session_id, created_at FROM orders
       WHERE status = 'pending' AND created_at < ? ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(now() - STALE_SECONDS, limit)
    .all<OrderRef>();
  return results;
}

export async function listStock(db: D1Database): Promise<Map<string, number>> {
  const { results } = await db
    .prepare('SELECT variant_id, available FROM stock')
    .all<{ variant_id: string; available: number }>();
  return new Map(results.map((row) => [row.variant_id, row.available]));
}
