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
/** Long after any payment page has closed, so releasing the order by hand is safe. */
export const STUCK_SECONDS = 2 * 60 * 60;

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

export type EmailKind = 'customer_paid' | 'owner_paid' | 'owner_conflict' | 'customer_sent';

/** Queues an email once, and only if the order really is in the status that calls for it. */
const queueEmail = (db: D1Database, id: string, status: string, kind: EmailKind) =>
  db
    .prepare(
      `INSERT INTO emails (order_id, kind, created_at)
       SELECT id, ?, ? FROM orders WHERE id = ? AND status = ? ON CONFLICT DO NOTHING`,
    )
    .bind(kind, now(), id, status);

/**
 * Records a payment. If the reservation was already released, takes the stock again. When it is
 * gone, or the cart has a newer order, this one becomes a conflict, which the owner has to refund.
 */
export async function markPaid(db: D1Database, id: string): Promise<void> {
  const paid = (from: string) => [
    db
      .prepare("UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ? AND status = ?")
      .bind(now(), id, from),
    queueEmail(db, id, 'paid', 'customer_paid'),
    queueEmail(db, id, 'paid', 'owner_paid'),
  ];
  const [{ meta }] = await db.batch(paid('pending'));
  if (meta.changes > 0) return;
  try {
    await db.batch([moveStock(db, id, 'expired', '-'), ...paid('expired')]);
  } catch (error) {
    if (!isConstraintError(error)) throw error;
    await db.batch([
      db
        .prepare(
          "UPDATE orders SET status = 'conflict', paid_at = ? WHERE id = ? AND status = 'expired'",
        )
        .bind(now(), id),
      queueEmail(db, id, 'conflict', 'owner_conflict'),
    ]);
    console.error(`Order ${id} was paid too late to be fulfilled. Refund it in Stripe.`);
  }
}

/** Marks a paid order as dispatched, or corrects the tracking number of one already sent. */
export async function markSent(db: D1Database, id: string, tracking: string): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE orders SET status = 'sent', sent_at = coalesce(sent_at, ?), tracking = ?
         WHERE id = ? AND status IN ('paid', 'sent')`,
      )
      .bind(now(), tracking, id),
    queueEmail(db, id, 'sent', 'customer_sent'),
  ]);
}

/** Closes an order the owner has refunded in Stripe, returning its stock only when asked to. */
export async function markRefunded(db: D1Database, id: string, restock: boolean): Promise<void> {
  await db.batch([
    // A conflict never took stock, so it has none to give back.
    ...(restock ? [moveStock(db, id, 'paid', '+'), moveStock(db, id, 'sent', '+')] : []),
    db
      .prepare(
        `UPDATE orders SET status = 'refunded'
         WHERE id = ? AND status IN ('paid', 'sent', 'conflict')`,
      )
      .bind(id),
    // Nobody should hear that a refunded order is on its way.
    db.prepare('DELETE FROM emails WHERE order_id = ? AND sent_at IS NULL').bind(id),
  ]);
}

/** Adds or removes units. False when it would go below what is available. */
export async function changeStock(db: D1Database, id: string, change: number): Promise<boolean> {
  try {
    const { meta } = await db
      .prepare('UPDATE stock SET available = available + ? WHERE variant_id = ?')
      .bind(change, id)
      .run();
    return meta.changes > 0;
  } catch (error) {
    if (isConstraintError(error)) return false;
    throw error;
  }
}

export interface OrderRow extends OrderRef {
  shipping_pence: number;
  total_pence: number;
  paid_at: number | null;
  sent_at: number | null;
  tracking: string | null;
}

export interface OrderDetails extends OrderRow {
  items: { variant_id: string; qty: number; unit_pence: number }[];
  emails: { kind: EmailKind; sent_at: number | null }[];
}

export async function orderDetails(db: D1Database, id: string): Promise<OrderDetails | null> {
  const [order, items, emails] = await db.batch([
    db.prepare('SELECT * FROM orders WHERE id = ?').bind(id),
    db.prepare('SELECT variant_id, qty, unit_pence FROM order_items WHERE order_id = ?').bind(id),
    db.prepare('SELECT kind, sent_at FROM emails WHERE order_id = ?').bind(id),
  ]);
  const row = order.results[0] as OrderRow | undefined;
  if (!row) return null;
  return {
    ...row,
    items: items.results as OrderDetails['items'],
    emails: emails.results as OrderDetails['emails'],
  };
}

/** Everything the owner should see: paid orders, and unpaid ones that never got settled. */
export async function ordersToShow(db: D1Database): Promise<OrderRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM orders
       WHERE paid_at IS NOT NULL OR (status = 'pending' AND created_at < ?)
       ORDER BY created_at DESC LIMIT 200`,
    )
    .bind(now() - STUCK_SECONDS)
    .all<OrderRow>();
  return results;
}

/** Units held by people who are paying right now. */
export async function reservedStock(db: D1Database): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT variant_id, sum(qty) AS qty FROM order_items
       JOIN orders ON orders.id = order_id WHERE status = 'pending' GROUP BY variant_id`,
    )
    .all<{ variant_id: string; qty: number }>();
  return new Map(results.map((row) => [row.variant_id, row.qty]));
}

const EMAIL_RETRY_SECONDS = 24 * 60 * 60;

export async function unsentEmails(
  db: D1Database,
): Promise<{ order_id: string; kind: EmailKind }[]> {
  const { results } = await db
    .prepare(
      `SELECT order_id, kind FROM emails
       WHERE sent_at IS NULL AND created_at > ? ORDER BY created_at DESC, kind LIMIT 10`,
    )
    // Resend forgets which emails it has sent after a day, so later retries could repeat one.
    .bind(now() - EMAIL_RETRY_SECONDS)
    .all<{ order_id: string; kind: EmailKind }>();
  return results;
}

export async function emailSent(db: D1Database, id: string, kind: EmailKind): Promise<void> {
  await db
    .prepare('UPDATE emails SET sent_at = ? WHERE order_id = ? AND kind = ?')
    .bind(now(), id, kind)
    .run();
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
       WHERE cart_id = ? AND status IN ('pending', 'paid', 'sent')`,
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
