import { isHuman } from './bot-check';
import { checkout, closeStaleOrders } from './checkout';
import { sendEmails } from './emails';
import type { Env } from './env';
import { findOrder, listStock, markPaid, release } from './orders';
import { variants } from '../../src/domain/shop';
import { readEvent } from './stripe';

/** Enough to say "only 2 left" without publishing how much there is or how fast it sells. */
const MAX_SHOWN = 3;

/** One home or server usually owns a whole IPv6 /64, so its addresses count as one visitor. */
function visitorKey(address: string): string {
  if (!address.includes(':')) return address;
  return [...address.split('::')[0].split(':'), '0', '0', '0'].slice(0, 4).join(':');
}

function isAllowed(origin: string, patterns: string): boolean {
  return patterns.split(',').some((pattern) => {
    const [start, end] = pattern.split('*');
    if (end === undefined) return origin === pattern;
    const middle = origin.slice(start.length, origin.length - end.length);
    return origin === `${start}${middle}${end}` && /^\d+$/.test(middle);
  });
}

async function stock(env: Env): Promise<Record<string, number>> {
  const available = await listStock(env.DB);
  return Object.fromEntries(
    [...variants.keys()].map((id) => [id, Math.min(available.get(id) ?? 0, MAX_SHOWN)]),
  );
}

/** Lets work finish after the answer has been sent. */
export interface Background {
  waitUntil(work: Promise<unknown>): void;
}

async function webhook(request: Request, env: Env, background: Background): Promise<Response> {
  const event = await readEvent(
    env.STRIPE_WEBHOOK_SECRET,
    request.headers.get('Stripe-Signature'),
    await request.text(),
  );
  if (!event) return new Response('Invalid signature', { status: 400 });

  // The same Stripe account also sells through Payment Links; those events carry no order of ours.
  const orderId = event.data.object.metadata?.order_id;
  if (orderId && (await findOrder(env.DB, orderId))) {
    if (event.type === 'checkout.session.expired') await release(env.DB, orderId);
    if (
      event.type === 'checkout.session.completed' &&
      event.data.object.payment_status === 'paid'
    ) {
      await markPaid(env.DB, orderId);
      background.waitUntil(sendEmails(env));
    }
  }
  return new Response('ok');
}

async function route(request: Request, env: Env, origin: string): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === 'GET' && pathname === '/stock') {
    return Response.json(await stock(env), { headers: { 'Cache-Control': 'public, max-age=15' } });
  }
  if (request.method === 'POST' && pathname === '/checkout') {
    if (!origin) return Response.json({ error: 'forbidden' }, { status: 403 });
    const visitor = visitorKey(request.headers.get('CF-Connecting-IP') ?? '');
    if (!(await env.CHECKOUT_LIMIT.limit({ key: visitor })).success) {
      return Response.json({ error: 'try_later' }, { status: 429 });
    }
    const input: unknown = await request.json().catch(() => null);
    if (!(await isHuman(env, (input as { botToken?: unknown } | null)?.botToken))) {
      return Response.json({ error: 'try_later' }, { status: 403 });
    }
    const { status, body } = await checkout(env, origin, input);
    return Response.json(body, { status });
  }
  return Response.json({ error: 'not_found' }, { status: 404 });
}

export async function handleRequest(
  request: Request,
  env: Env,
  background: Background,
): Promise<Response> {
  if (request.method === 'POST' && new URL(request.url).pathname === '/stripe/webhook') {
    // An unexpected failure answers 500 on its own, and Stripe sends the event again.
    return webhook(request, env, background);
  }

  const requested = request.headers.get('Origin') ?? '';
  const origin = isAllowed(requested, env.ALLOWED_ORIGINS) ? requested : '';
  let response: Response;
  if (request.method === 'OPTIONS') {
    response = new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  } else {
    try {
      response = await route(request, env, origin);
    } catch (error) {
      console.error(error);
      response = Response.json({ error: 'try_later' }, { status: 500 });
    }
  }
  response.headers.set('Vary', 'Origin');
  if (origin) response.headers.set('Access-Control-Allow-Origin', origin);
  return response;
}

export default {
  fetch: handleRequest,
  async scheduled(_event: unknown, env: Env) {
    await closeStaleOrders(env);
    await sendEmails(env);
  },
};
