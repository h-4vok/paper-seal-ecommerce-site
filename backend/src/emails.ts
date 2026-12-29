import { variantName } from '../../src/domain/shop';
import { orderNumber } from '../../src/domain/shop-rules';
import type { EmailEnv } from './env';
import { emailSent, orderDetails, unsentEmails, type EmailKind, type OrderDetails } from './orders';
import { getSession } from './stripe';

const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

const itemLines = ({ items }: OrderDetails) =>
  items
    .map(
      (item) =>
        `${item.qty} × ${variantName(item.variant_id)}: ${pounds(item.qty * item.unit_pence)}`,
    )
    .join('\n');

const HELP =
  'For returns, refunds or a damaged parcel, reply to this email with your order number so we both have a record. For anything else, message us on WhatsApp: https://wa.me/447448997200. If WhatsApp is easier for you, that’s fine too.';

interface Message {
  subject: string;
  text: string;
}

function write(kind: EmailKind, order: OrderDetails, adminUrl: string): Message {
  const number = orderNumber(order.id);
  const delivery = order.shipping_pence ? pounds(order.shipping_pence) : 'Free';
  const totals = `${itemLines(order)}\nUK home delivery: ${delivery}\nTotal: ${pounds(order.total_pence)}`;
  // No customer details: this inbox should not become a second customer database.
  const link = `${adminUrl}/orders/${order.id}`;
  switch (kind) {
    case 'customer_paid':
      return {
        subject: `Your Paper Seal Studio order ${number}`,
        text: `Thank you for your order.\n\nOrder ${number}\n\n${totals}\n\nWe aim to send it within 2–3 working days, and we will email you the tracking details when it leaves the studio.\n\n${HELP}\n\nThe Paper Seal Studio`,
      };
    case 'customer_sent':
      return {
        subject: `Your order ${number} is on its way`,
        text: `Your order has left the studio.\n\nOrder ${number}\nTracking: ${order.tracking}\n\n${itemLines(order)}\n\n${HELP}\n\nThe Paper Seal Studio`,
      };
    case 'owner_paid':
      return {
        subject: `New sale: ${number}, ${pounds(order.total_pence)}`,
        text: `${totals}\n\nDelivery address and dispatch:\n${link}`,
      };
    case 'owner_conflict':
      return {
        subject: `Refund needed: ${number}, ${pounds(order.total_pence)}`,
        text: `This order was paid after its items were released, and they are no longer available. Refund it in Stripe and tell the customer.\n\n${totals}\n\n${link}`,
      };
  }
}

async function send(env: EmailEnv, id: string, kind: EmailKind): Promise<void> {
  const order = (await orderDetails(env.DB, id))!;
  let to: string | null | undefined = env.OWNER_EMAIL;
  // Anyone can type any address in the public test shop, so its emails all go to the owner.
  const isTest = env.STRIPE_SECRET_KEY.includes('_test_');
  if (!isTest && (kind === 'customer_paid' || kind === 'customer_sent')) {
    const session = await getSession(env, order.stripe_session_id!);
    to = session?.customer_details?.email;
  }
  const message = write(kind, order, env.ADMIN_URL);
  if (isTest) message.subject = `[TEST] ${message.subject}`;
  if (!to) throw new Error('No address to send to.');
  const response = await fetch(`${env.RESEND_API_URL ?? 'https://api.resend.com'}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `${id}/${kind}`,
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to,
      reply_to: env.OWNER_EMAIL,
      ...message,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}.`);
  await emailSent(env.DB, id, kind);
}

/** Sends what is queued. Whatever fails stays queued for the periodic check. */
export async function sendEmails(env: EmailEnv): Promise<void> {
  if (!env.RESEND_API_KEY) return;
  for (const { order_id: id, kind } of await unsentEmails(env.DB)) {
    try {
      await send(env, id, kind);
    } catch (error) {
      console.error(`Could not send ${kind} for order ${id}.`, error);
    }
  }
}
