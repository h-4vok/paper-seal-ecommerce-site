import { variantName, variants } from '../../src/domain/shop';
import { orderNumber } from '../../src/domain/shop-rules';
import { sendEmails } from './emails';
import type { EmailEnv } from './env';
import {
  changeStock,
  listStock,
  markRefunded,
  markSent,
  now,
  orderDetails,
  ordersToShow,
  release,
  reservedStock,
  STUCK_SECONDS,
  type OrderDetails,
  type OrderRow,
} from './orders';
import { getSession, type Session } from './stripe';

/** Cloudflare sets `access` only for people who signed in through Cloudflare Access. */
export interface AdminContext {
  access?: unknown;
  waitUntil(work: Promise<unknown>): void;
}

class Html {
  constructor(readonly text: string) {}
}

const escape = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** Builds HTML and escapes every value that is not HTML already. */
function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  const render = (value: unknown): string => {
    if (value instanceof Html) return value.text;
    return Array.isArray(value) ? value.map(render).join('') : escape(value);
  };
  return new Html(strings.reduce((text, part, index) => text + render(values[index - 1]) + part));
}

const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('en-GB', {
    timeZone: 'Europe/London',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

const statusNames: Record<string, string> = {
  pending: 'Stuck: check Stripe',
  paid: 'To send',
  sent: 'Sent',
  conflict: 'Refund needed',
  refunded: 'Refunded',
};

const style = new Html(`
  body { max-width: 60rem; margin: 0 auto; padding: 1rem; color: #0b2541; background: #faf7f0; font: 1rem/1.5 system-ui, sans-serif; }
  nav { display: flex; gap: 1.5rem; align-items: center; padding-bottom: 1rem; border-bottom: 1px solid #bdb3a4; }
  a { color: #0b2541; }
  a[aria-current] { font-weight: 700; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: .6rem .4rem; border-bottom: 1px solid #e7ddcd; text-align: left; }
  td form { display: inline-flex; gap: .4rem; }
  button, input[type=text] { min-height: 2.75rem; padding: .4rem .9rem; border: 1px solid #0b2541; border-radius: .2rem; font: inherit; }
  input[type=text] { width: min(100%, 24rem); background: #fff; }
  button { min-width: 2.75rem; color: #faf7f0; background: #0b2541; cursor: pointer; }
  button:disabled { opacity: .4; cursor: not-allowed; }
  @media (max-width: 24rem) { td form { flex-direction: column; } }
  :focus-visible { outline: 3px solid #b34524; outline-offset: 2px; }
  label { display: block; margin: .6rem 0; }
  section { margin: 1.5rem 0; padding: 1rem; border: 1px solid #bdb3a4; border-radius: .4rem; background: #fff; }
  h2 { margin-top: 0; font-size: 1.1rem; }
  .paid, .conflict, .pending { color: #a63a1c; font-weight: 700; }
  address { font-style: normal; }
`);

function page(title: string, path: string, body: Html, status = 200): Response {
  const link = (href: string, label: string) =>
    html`<a href="${href}" ${path === href ? new Html('aria-current="page"') : ''}>${label}</a>`;
  const { text } = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width" />
        <title>${title} · Paper Seal admin</title>
        <style>
          ${style}
        </style>
      </head>
      <body>
        <nav aria-label="Admin">${link('/', 'Orders')} ${link('/stock', 'Stock')}</nav>
        <main>
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`;
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function ordersPage(orders: OrderRow[]): Response {
  const rows = orders.map(
    (order) =>
      html`<tr>
        <td><a href="/orders/${order.id}">${orderNumber(order.id)}</a></td>
        <td>${date(order.paid_at ?? order.created_at)}</td>
        <td>${pounds(order.total_pence)}</td>
        <td class="${order.status}">${statusNames[order.status]}</td>
      </tr>`,
  );
  return page(
    'Orders',
    '/',
    rows.length === 0
      ? html`<p>No orders yet.</p>`
      : html`<table>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Total</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>`,
  );
}

async function stockPage(env: EmailEnv): Promise<Response> {
  const [available, reserved] = await Promise.all([listStock(env.DB), reservedStock(env.DB)]);
  const rows = [...variants.keys()].map((id) => {
    const name = variantName(id);
    const left = available.get(id);
    return html`<tr id="${id}">
      <td>${name}</td>
      <td>${left ?? 'Not counted'}</td>
      <td>${reserved.get(id) ?? 0}</td>
      <td>
        <form method="post" action="/stock">
          <input type="hidden" name="variant" value="${id}" />
          <button
            name="change"
            value="-1"
            aria-label="Remove one ${name}"
            ${left ? '' : new Html('disabled')}
          >
            −1
          </button>
          <button
            name="change"
            value="1"
            aria-label="Add one ${name}"
            ${left === undefined ? new Html('disabled') : ''}
          >
            +1
          </button>
        </form>
      </td>
    </tr>`;
  });
  return page(
    'Stock',
    '/stock',
    html`<p>
        Available is what the shop can still sell. Being paid is held for customers who are on the
        payment page now.
      </p>
      <table>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Available</th>
            <th scope="col">Being paid</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>`,
  );
}

function customer(session: Session | null): Html {
  if (!session) return html`<p>Stripe did not answer. Reload the page to see the customer.</p>`;
  const shipping = session.collected_information?.shipping_details;
  const { line1, line2, city, state, postal_code: postcode } = shipping?.address ?? {};
  const details = session.customer_details;
  return html`<address>
      ${[shipping?.name, line1, line2, city, state, postcode]
        .filter(Boolean)
        .map((line) => html`${line}<br />`)}
    </address>
    <p>Phone: ${details?.phone}<br />Email: ${details?.email}</p>`;
}

const emailNames = {
  customer_paid: 'Confirmation to the customer',
  customer_sent: 'Dispatch notice to the customer',
  owner_paid: 'Sale notice to you',
  owner_conflict: 'Refund notice to you',
};

function orderActions(order: OrderDetails): Html {
  const action = `/orders/${order.id}`;
  if (order.status === 'pending') {
    return html`<section>
      <h2>Stuck order</h2>
      <p>
        Stripe has not said whether this order was paid. Look for ${pounds(order.total_pence)} in
        Stripe first. If there is no payment, release its items.
      </p>
      <form method="post" action="${action}/release"><button>Release items</button></form>
    </section>`;
  }
  if (!['paid', 'sent', 'conflict'].includes(order.status)) return html``;
  const isConflict = order.status === 'conflict';
  return html`${
      isConflict
        ? html`<p class="conflict">
            Paid after its items were released, and they are no longer available. Refund it in
            Stripe and tell the customer.
          </p>`
        : html`<section>
            <h2>${order.status === 'sent' ? 'Correct the tracking' : 'Send'}</h2>
            <form method="post" action="${action}/sent">
              <label>
                Carrier and tracking number<br />
                <input
                  type="text"
                  name="tracking"
                  value="${order.tracking}"
                  required
                  maxlength="100"
                />
              </label>
              <button>
                ${order.status === 'sent' ? 'Save tracking' : 'Mark as sent and email it'}
              </button>
            </form>
            ${order.status === 'sent' ? html`<p>The customer is not emailed again.</p>` : ''}
          </section>`
    }
    <section>
      <h2>Refund</h2>
      <p>Refund the money in Stripe first. This only updates the order here.</p>
      <form method="post" action="${action}/refunded">
        <label><input type="checkbox" required /> I have refunded it in full in Stripe</label>
        ${
          isConflict
            ? ''
            : html`<label>
                <input type="checkbox" name="restock" value="yes" /> Put every item back in stock
              </label>`
        }
        <button>Mark as refunded</button>
      </form>
    </section>`;
}

async function orderPage(env: EmailEnv, id: string): Promise<Response> {
  const order = await orderDetails(env.DB, id);
  if (!order) return page('Order not found', '', html`<p>There is no such order.</p>`, 404);
  const session = order.stripe_session_id ? await getSession(env, order.stripe_session_id) : null;
  const mode = env.STRIPE_SECRET_KEY.includes('_test_') ? 'test/' : '';
  const payment = session?.payment_intent;
  return page(
    `Order ${orderNumber(order.id)}`,
    '',
    html`<p>
        <strong class="${order.status}">${statusNames[order.status] ?? order.status}</strong>
        ${order.paid_at ? html` · Paid ${date(order.paid_at)}` : ''}
        ${order.sent_at ? html` · Sent ${date(order.sent_at)}, ${order.tracking}` : ''}
      </p>
      <section>
        <h2>Items</h2>
        <ul>
          ${order.items.map((item) => html`<li>${item.qty} × ${variantName(item.variant_id)}</li>`)}
        </ul>
        <p>
          Delivery ${order.shipping_pence ? pounds(order.shipping_pence) : 'free'} · Total
          ${pounds(order.total_pence)}
          ${
            payment
              ? html` ·
                  <a href="https://dashboard.stripe.com/${mode}payments/${payment}"
                    >Open in Stripe</a
                  >`
              : ''
          }
        </p>
      </section>
      <section>
        <h2>Deliver to</h2>
        ${customer(session)}
      </section>
      ${orderActions(order)}
      ${
        order.emails.length === 0
          ? ''
          : html`<section>
              <h2>Emails</h2>
              <ul>
                ${order.emails.map(
                  ({ kind, sent_at: sentAt }) =>
                    html`<li>
                      ${emailNames[kind]}: ${sentAt ? `sent ${date(sentAt)}` : 'not sent yet'}
                    </li>`,
                )}
              </ul>
            </section>`
      }`,
  );
}

async function change(request: Request, env: EmailEnv, context: AdminContext): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  // A form on another site must not be able to act with the owner's sign-in.
  if (request.headers.get('Origin') !== origin) return new Response('Forbidden', { status: 403 });
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? '').trim();
  const back = (path: string) => new Response(null, { status: 303, headers: { Location: path } });

  if (pathname === '/stock') {
    const units = field('change') === '1' ? 1 : -1;
    const changed = await changeStock(env.DB, field('variant'), units);
    if (changed) return back(`/stock#${encodeURIComponent(field('variant'))}`);
    return page('Stock not changed', '', html`<p>There was none left to remove.</p>`, 409);
  }

  const [, id, action] = /^\/orders\/([^/]+)\/(sent|refunded|release)$/.exec(pathname) ?? [];
  const order = id ? await orderDetails(env.DB, id) : null;
  if (!order) return new Response('Not found', { status: 404 });
  if (action === 'sent') {
    const tracking = field('tracking').slice(0, 100);
    if (!tracking) return new Response('Tracking is missing', { status: 400 });
    await markSent(env.DB, id, tracking);
    context.waitUntil(sendEmails(env));
  } else if (action === 'refunded') {
    await markRefunded(env.DB, id, field('restock') === 'yes');
  } else if (order.created_at < now() - STUCK_SECONDS) {
    await release(env.DB, id);
  }
  return back(action === 'release' ? '/' : `/orders/${id}`);
}

export async function handleAdmin(
  request: Request,
  env: EmailEnv,
  context: AdminContext,
): Promise<Response> {
  // Nothing is shown or changed unless Cloudflare Access is switched on for this Worker.
  if (!context.access) return new Response('Sign-in required', { status: 403 });
  if (request.method === 'POST') return change(request, env, context);
  const { pathname } = new URL(request.url);
  if (pathname === '/') return ordersPage(await ordersToShow(env.DB));
  if (pathname === '/stock') return stockPage(env);
  const id = /^\/orders\/([^/]+)$/.exec(pathname)?.[1];
  return id ? orderPage(env, id) : new Response('Not found', { status: 404 });
}

export default { fetch: handleAdmin };
