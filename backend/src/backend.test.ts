import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { MAX_OPEN_CHECKOUTS } from './checkout';
import type { Env } from './env';
import admin from './admin';
import worker from './index';
import { variants } from '../../src/domain/shop';

const SITE = 'https://staging--paperseal.netlify.app';
const PRINT = 'PS-PR-001:large';
const CARD = 'PS-GC-001';
const migrations = new URL('../migrations/', import.meta.url);

type Item = { variantId: string; qty: number; unitPence?: number };
interface FakeSession {
  id: string;
  url: string | null;
  status: string;
  payment_status: string;
  metadata: Record<string, string>;
}

let platform: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
let sessions: Map<string, FakeSession>;
let requests: { url: string; body: URLSearchParams; headers: Headers }[];
/** Emails handed to Resend. */
let sent: { to: string; subject: string; text: string; key: string }[];
/** Replaces the next answers from Stripe or Resend, in order. */
let failures: (() => Response | Promise<Response>)[];

function fakeStripe(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url === 'https://api.resend.com/emails' && failures.length === 0) {
    const key = new Headers(init?.headers).get('Idempotency-Key') ?? '';
    sent.push({ ...JSON.parse(String(init?.body)), key });
    return Promise.resolve(Response.json({ id: 'email' }));
  }
  const body = new URLSearchParams(String(init?.body ?? ''));
  requests.push({ url, body, headers: new Headers(init?.headers) });
  const failure = failures.shift();
  if (failure) return Promise.resolve().then(failure);
  const [, id, action] = /sessions(?:\/([^/]+))?(?:\/(expire))?$/.exec(url) ?? [];
  if (!id) {
    const orderId = body.get('metadata[order_id]') ?? '';
    const session = {
      id: `cs_test_${orderId}`,
      url: `https://checkout.stripe.com/c/pay/${orderId}`,
      status: 'open',
      payment_status: 'unpaid',
      metadata: { order_id: orderId },
      payment_intent: 'pi_1',
      customer_details: {
        email: 'buyer@example.com',
        name: 'Test Buyer',
        phone: '+447700900000',
      },
      collected_information: {
        shipping_details: {
          name: '<b>Test Buyer</b>',
          address: {
            line1: '1 Test Street',
            line2: null,
            city: 'Eastbourne',
            state: null,
            postal_code: 'BN20 0AA',
            country: 'GB',
          },
        },
      },
    };
    sessions.set(session.id, session);
    return Promise.resolve(Response.json(session));
  }
  const session = sessions.get(id);
  if (!session) return Promise.resolve(new Response(null, { status: 404 }));
  if (action) {
    if (session.status !== 'open') return Promise.resolve(new Response(null, { status: 400 }));
    session.status = 'expired';
  }
  return Promise.resolve(Response.json(session));
}

const setStock = (id: string, available: number) =>
  env.DB.prepare('INSERT OR REPLACE INTO stock VALUES (?, ?)').bind(id, available).run();
const stockOf = (id: string) =>
  env.DB.prepare('SELECT available FROM stock WHERE variant_id = ?')
    .bind(id)
    .first<number>('available');
const statusOf = (id: string) =>
  env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<string>('status');
const age = (seconds: number) =>
  env.DB.prepare('UPDATE orders SET created_at = created_at - ?').bind(seconds).run();

/** Makes the next batch fail, as when the database is busy. */
function failNextBatch(after = 0) {
  const db = env.DB;
  let left = after;
  env.DB = {
    prepare: (sql: string) => db.prepare(sql),
    batch: (statements: D1PreparedStatement[]) => {
      if (left-- > 0) return db.batch(statements);
      env.DB = db;
      return Promise.reject(new Error('database busy'));
    },
  } as unknown as Env['DB'];
}

let work: Promise<unknown>[];
const background = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
const finishWork = () => Promise.all(work);

/** Makes the next single statement fail. */
function failNextRun() {
  const db = env.DB;
  env.DB = {
    prepare: () => {
      env.DB = db;
      return { bind: () => ({ run: () => Promise.reject(new Error('database busy')) }) };
    },
  } as unknown as Env['DB'];
}

const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://api.test${path}`, init), env, background);
const post = (body: string, origin = SITE) =>
  call('/checkout', { method: 'POST', headers: { Origin: origin }, body });

async function buy(items: Item[], cartId: string = crypto.randomUUID()) {
  const priced = items.map((item) => ({
    unitPence: variants.get(item.variantId)?.unitPence ?? 0,
    ...item,
  }));
  const response = await post(JSON.stringify({ cartId, items: priced }));
  const body = (await response.json()) as {
    orderId: string;
    url: string;
    error?: string;
    variantIds?: string[];
  };
  return { ...body, status: response.status, cartId };
}

function sign(body: string, timestamp = Math.floor(Date.now() / 1000), secret = 'whsec_test') {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v0=ignored,v1=${digest}`;
}

const deliver = (body: string, signature: string | null) =>
  call('/stripe/webhook', {
    method: 'POST',
    headers: signature === null ? {} : { 'Stripe-Signature': signature },
    body,
  });

async function send(type: string, object: object) {
  const body = JSON.stringify({ type, data: { object } });
  return (await deliver(body, sign(body))).status;
}

const sessionOf = (orderId: string) => sessions.get(`cs_test_${orderId}`) as FakeSession;

async function pay(orderId: string) {
  const session = sessionOf(orderId);
  Object.assign(session, { status: 'complete', payment_status: 'paid' });
  return send('checkout.session.completed', session);
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: new URL('../wrangler.jsonc', import.meta.url).pathname.replace(/^\/(?=\w:)/, ''),
    persist: false,
    envFiles: [],
  });
  env = {
    ...platform.env,
    CHECKOUT_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    STRIPE_API_URL: undefined,
    RESEND_API_URL: undefined,
    TURNSTILE_SECRET_KEY: undefined,
    STRIPE_SECRET_KEY: 'sk_fake',
    STRIPE_WEBHOOK_SECRET: 'whsec_test',
  };
  for (const file of readdirSync(migrations).sort()) {
    const statements = readFileSync(new URL(file, migrations), 'utf8').split(';');
    await env.DB.batch(statements.filter((sql) => sql.trim()).map((sql) => env.DB.prepare(sql)));
  }
}, 30_000);

afterAll(() => platform.dispose());

beforeEach(async () => {
  sessions = new Map();
  requests = [];
  failures = [];
  sent = [];
  work = [];
  env.RESEND_API_KEY = 're_fake';
  vi.stubGlobal('fetch', vi.fn(fakeStripe));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await env.DB.batch(
    ['emails', 'order_items', 'orders', 'stock'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  await setStock(PRINT, 1);
  await setStock(CARD, 50);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('products', () => {
  it('sells every product page and no commission', () => {
    expect(variants.size).toBe(66);
    expect(variants.get(PRINT)).toEqual({
      title: 'New Eastbourne Flower Bed',
      detail: 'A3',
      path: '/artworks/new-eastbourne-flower-bed-ps-pr-001',
      image: expect.stringMatching(/mock-a3-.*\.jpg$/),
      unitPence: 2800,
    });
    expect(variants.get(CARD)?.unitPence).toBe(200);
    expect(variants.has('PS-PR-005:small')).toBe(false);
  });
});

describe('stock', () => {
  it('lists every product, hides exact counts and treats uncounted products as sold out', async () => {
    const response = await call('/stock', { headers: { Origin: SITE } });
    const stock = (await response.json()) as Record<string, number>;
    expect(Object.keys(stock)).toHaveLength(66);
    expect(stock).toMatchObject({ [PRINT]: 1, [CARD]: 3, 'PS-PR-001:small': 0 });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
  });
});

describe('checkout', () => {
  it('reserves the stock and asks Stripe for the right amount', async () => {
    const order = await buy([
      { variantId: PRINT, qty: 1 },
      { variantId: CARD, qty: 2 },
    ]);
    expect(order.status).toBe(200);
    expect(order.url).toContain('https://checkout.stripe.com/');
    expect(await stockOf(PRINT)).toBe(0);
    expect(await stockOf(CARD)).toBe(48);

    const [{ url, body, headers }] = requests;
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(headers.get('Idempotency-Key')).toBe(order.orderId);
    expect(Object.fromEntries(body)).toMatchObject({
      'line_items[0][price_data][unit_amount]': '2800',
      'line_items[0][price_data][product_data][name]': 'New Eastbourne Flower Bed (A3)',
      'line_items[1][quantity]': '2',
      'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '299',
      'shipping_address_collection[allowed_countries][0]': 'GB',
      'phone_number_collection[enabled]': 'true',
      'allowed_payment_method_types[0]': 'card',
      'metadata[order_id]': order.orderId,
      success_url: `${SITE}/order-confirmed?order=${order.orderId}`,
      cancel_url: `${SITE}/cart`,
    });
    const minutes = (Number(body.get('expires_at')) - Date.now() / 1000) / 60;
    expect(minutes).toBeGreaterThan(30);
    expect(minutes).toBeLessThan(32);
    const total = await env.DB.prepare('SELECT total_pence FROM orders').first('total_pence');
    expect(total).toBe(2800 + 400 + 299);
  });

  it('delivers free from £45', async () => {
    await setStock(PRINT, 2);
    await buy([{ variantId: PRINT, qty: 2 }]);
    expect(
      requests[0].body.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'),
    ).toBe('0');
  });

  it('sells the last unit once when many people pay at the same moment', async () => {
    const orders = await Promise.all(
      Array.from({ length: 8 }, () =>
        buy([
          { variantId: CARD, qty: 1 },
          { variantId: PRINT, qty: 1 },
        ]),
      ),
    );
    expect(orders.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(orders.filter(({ error }) => error === 'sold_out')).toHaveLength(7);
    expect(await stockOf(PRINT)).toBe(0);
    expect(await stockOf(CARD)).toBe(49);
  });

  it('refuses a product whose stock was never counted', async () => {
    expect(await buy([{ variantId: 'PS-PR-001:small', qty: 1 }])).toMatchObject({
      status: 409,
      error: 'sold_out',
      variantIds: ['PS-PR-001:small'],
    });
  });

  it('rejects unusable carts without touching stock', async () => {
    const line = { variantId: CARD, qty: 1, unitPence: 200 };
    const cartId = crypto.randomUUID();
    const other = ['PS-GC-002', 'PS-GC-003'].map((variantId) => ({ ...line, variantId }));
    const carts = [
      'not json',
      JSON.stringify({ items: [line] }),
      JSON.stringify({ cartId, items: [] }),
      JSON.stringify({ cartId, items: [line, ...other].map((item) => ({ ...item, qty: 7 })) }),
      JSON.stringify({ cartId, items: [{ ...line, qty: 11 }] }),
      JSON.stringify({ cartId, items: [{ ...line, qty: -1 }] }),
      JSON.stringify({ cartId, items: [line, line] }),
      JSON.stringify({ cartId, items: [{ ...line, variantId: 'PS-PR-005:small' }] }),
    ];
    for (const cart of carts) expect((await post(cart)).status, cart).toBe(400);
    expect(await stockOf(CARD)).toBe(50);
  });

  it('asks for confirmation when the visitor saw another price', async () => {
    expect(await buy([{ variantId: CARD, qty: 1, unitPence: 150 }])).toMatchObject({
      status: 409,
      error: 'prices_changed',
    });
  });

  it('frees the earlier reservation of a visitor who comes back', async () => {
    const first = await buy([{ variantId: PRINT, qty: 1 }]);
    const second = await buy([{ variantId: PRINT, qty: 1 }], first.cartId);
    expect(second.status).toBe(200);
    expect(await statusOf(first.orderId)).toBe('expired');
    expect(await stockOf(PRINT)).toBe(0);
  });

  it('does not charge twice when the earlier order was already paid', async () => {
    const first = await buy([{ variantId: CARD, qty: 1 }]);
    Object.assign(sessionOf(first.orderId), { status: 'complete', payment_status: 'paid' });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await buy([{ variantId: CARD, qty: 1 }], first.cartId)).toMatchObject({
        status: 409,
        error: 'already_paid',
      });
    }
    expect(await statusOf(first.orderId)).toBe('paid');
    expect(await stockOf(CARD)).toBe(49);
  });

  it('offers no second payment page while the first may still work', async () => {
    const first = await buy([{ variantId: CARD, qty: 1 }]);
    const down = () => new Response(null, { status: 503 });
    for (const answers of [[() => Promise.reject(new Error('timeout'))], [down, down]]) {
      failures = answers;
      expect(await buy([{ variantId: CARD, qty: 1 }], first.cartId)).toMatchObject({
        status: 503,
        error: 'try_later',
      });
    }
    await env.DB.prepare('UPDATE orders SET stripe_session_id = NULL').run();
    expect((await buy([{ variantId: CARD, qty: 1 }], first.cartId)).status).toBe(503);
    expect(await statusOf(first.orderId)).toBe('pending');
    expect(await stockOf(CARD)).toBe(49);
  });

  it('releases an earlier attempt that never got a payment page', async () => {
    const first = await buy([{ variantId: PRINT, qty: 1 }]);
    await env.DB.prepare('UPDATE orders SET stripe_session_id = NULL').run();
    await age(61);
    expect((await buy([{ variantId: PRINT, qty: 1 }], first.cartId)).status).toBe(200);
    expect(await statusOf(first.orderId)).toBe('expired');
  });

  it.each([PRINT, CARD])('keeps one payment page for %s paid from two tabs', async (variantId) => {
    const first = await buy([{ variantId, qty: 1 }]);
    const before = Number(await stockOf(variantId));
    const tabs = await Promise.all([1, 2].map(() => buy([{ variantId, qty: 1 }], first.cartId)));
    expect(tabs.map(({ status }) => status).sort()).toEqual([200, 503]);
    await buy([{ variantId, qty: 1 }], first.cartId);
    expect([...sessions.values()].filter(({ status }) => status === 'open')).toHaveLength(1);
    expect(await stockOf(variantId)).toBe(before);
  });

  it('flags a payment for an order the same cart has replaced', async () => {
    const first = await buy([{ variantId: CARD, qty: 1 }]);
    const second = await buy([{ variantId: CARD, qty: 1 }], first.cartId);
    await pay(first.orderId);
    expect(await statusOf(first.orderId)).toBe('conflict');
    expect(await statusOf(second.orderId)).toBe('pending');
    expect(await stockOf(CARD)).toBe(49);
  });

  it('limits how many unpaid checkouts can hold stock, even when they arrive together', async () => {
    const attempts = await Promise.all(
      Array.from({ length: MAX_OPEN_CHECKOUTS + 5 }, () => buy([{ variantId: CARD, qty: 1 }])),
    );
    expect(attempts.filter(({ status }) => status === 200)).toHaveLength(MAX_OPEN_CHECKOUTS);
    expect(attempts.filter(({ error }) => error === 'try_later')).toHaveLength(5);
    await age(46 * 60);
    expect((await buy([{ variantId: CARD, qty: 1 }])).status).toBe(200);
  });

  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:db8::7', '2001:db8:0:0'],
  ])('limits how often %s can start a checkout', async (address, key) => {
    const { CHECKOUT_LIMIT } = env;
    env.CHECKOUT_LIMIT = { limit: (options) => Promise.resolve({ success: options.key !== key }) };
    const response = await call('/checkout', {
      method: 'POST',
      headers: { Origin: SITE, 'CF-Connecting-IP': address },
      body: '{}',
    });
    env.CHECKOUT_LIMIT = CHECKOUT_LIMIT;
    expect(response.status).toBe(429);
  });

  it('retries a failed Stripe call once with the same key', async () => {
    failures = [() => Promise.reject(new Error('timeout'))];
    expect((await buy([{ variantId: PRINT, qty: 1 }])).status).toBe(200);
    const keys = requests.map(({ headers }) => headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it.each([
    ['is down', [() => new Response(null, { status: 500 })]],
    [
      'never answers',
      [() => Promise.reject(new Error('timeout')), () => Promise.reject(new Error('timeout'))],
    ],
    ['rejects the request', [() => new Response(null, { status: 401 })]],
    ['sends no payment link', [() => Response.json({ id: 'cs_test_x', url: null })]],
  ])('gives the stock back when Stripe %s', async (_case, answers) => {
    failures = answers;
    expect(await buy([{ variantId: PRINT, qty: 1 }])).toMatchObject({
      status: 502,
      error: 'try_later',
    });
    expect(await stockOf(PRINT)).toBe(1);
  });
});

describe('webhook', () => {
  it('records a payment once, whatever arrives after it', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    expect(await Promise.all([pay(orderId), pay(orderId)])).toEqual([200, 200]);
    await send('checkout.session.expired', sessionOf(orderId));
    expect(await statusOf(orderId)).toBe('paid');
    expect(await stockOf(PRINT)).toBe(0);
  });

  it('returns stock once when an expiry arrives repeatedly', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    const session = sessionOf(orderId);
    await Promise.all([1, 2, 3].map(() => send('checkout.session.expired', session)));
    expect(await stockOf(PRINT)).toBe(1);
  });

  it('takes the stock again for a payment that arrives after the expiry', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    await send('checkout.session.expired', sessionOf(orderId));
    await pay(orderId);
    expect(await statusOf(orderId)).toBe('paid');
    expect(await stockOf(PRINT)).toBe(0);
  });

  it('flags a late payment whose stock was sold to someone else', async () => {
    const late = await buy([{ variantId: PRINT, qty: 1 }]);
    await send('checkout.session.expired', sessionOf(late.orderId));
    const other = await buy([{ variantId: PRINT, qty: 1 }]);
    await pay(late.orderId);
    expect(await statusOf(late.orderId)).toBe('conflict');
    expect(await statusOf(other.orderId)).toBe('pending');
    expect(await stockOf(PRINT)).toBe(0);
  });

  it('does not count a completed session without a payment', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    await send('checkout.session.completed', sessionOf(orderId));
    expect(await statusOf(orderId)).toBe('pending');
  });

  it('accepts events of Payment Links and unknown orders without acting', async () => {
    expect(await send('checkout.session.completed', { metadata: null })).toBe(200);
    expect(await send('checkout.session.completed', { metadata: { order_id: 'x' } })).toBe(200);
  });

  it('rejects anything not signed by Stripe', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    const body = JSON.stringify({
      type: 'checkout.session.completed',
      data: { object: { payment_status: 'paid', metadata: { order_id: orderId } } },
    });
    const seconds = Math.floor(Date.now() / 1000);
    for (const signature of [
      null,
      't=abc,v1=00',
      `t=${seconds},v1=`,
      sign(body, seconds, 'other'),
      sign(body, seconds - 600),
      sign(`${body} `),
    ]) {
      expect((await deliver(body, signature)).status, String(signature)).toBe(400);
    }
    env.STRIPE_WEBHOOK_SECRET = '';
    expect((await deliver(body, sign(body))).status).toBe(400);
    env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
    expect(await statusOf(orderId)).toBe('pending');
  });
});

describe('periodic check', () => {
  const run = () => worker.scheduled(null, env);

  it('settles old orders whose webhook was lost and leaves recent ones alone', async () => {
    await setStock(PRINT, 2);
    const paid = await buy([{ variantId: PRINT, qty: 1 }]);
    const abandoned = await buy([{ variantId: PRINT, qty: 1 }]);
    const expired = await buy([{ variantId: CARD, qty: 1 }]);
    const unlinked = await buy([{ variantId: CARD, qty: 1 }]);
    Object.assign(sessionOf(paid.orderId), { status: 'complete', payment_status: 'paid' });
    sessionOf(expired.orderId).status = 'expired';
    await env.DB.prepare('UPDATE orders SET stripe_session_id = NULL WHERE id = ?')
      .bind(unlinked.orderId)
      .run();
    await run();
    expect(await statusOf(paid.orderId)).toBe('pending');

    await age(46 * 60);
    const recent = await buy([{ variantId: CARD, qty: 1 }]);
    await run();
    expect(await statusOf(paid.orderId)).toBe('paid');
    for (const { orderId } of [abandoned, expired, unlinked]) {
      expect(await statusOf(orderId)).toBe('expired');
    }
    expect(await statusOf(recent.orderId)).toBe('pending');
    expect(await stockOf(PRINT)).toBe(1);
    expect(await stockOf(CARD)).toBe(49);
  });

  it('carries on after one order fails', async () => {
    const broken = await buy([{ variantId: CARD, qty: 1 }]);
    const fine = await buy([{ variantId: CARD, qty: 1 }]);
    await age(50 * 60);
    await env.DB.prepare('UPDATE orders SET created_at = created_at + 60 WHERE id = ?')
      .bind(broken.orderId)
      .run();
    failNextBatch();
    await run();
    expect(await statusOf(broken.orderId)).toBe('pending');
    expect(await statusOf(fine.orderId)).toBe('expired');
  });
});

describe('unexpected database errors', () => {
  it('are not mistaken for sold-out stock', async () => {
    failNextBatch();
    expect(await buy([{ variantId: CARD, qty: 1 }])).toMatchObject({
      status: 500,
      error: 'try_later',
    });
  });

  it('make Stripe send a late payment again', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    await send('checkout.session.expired', sessionOf(orderId));
    failNextBatch(1);
    await expect(pay(orderId)).rejects.toThrow('database busy');
    expect(await statusOf(orderId)).toBe('expired');
  });
});

describe('bot check', () => {
  const cart = (botToken?: string) =>
    post(
      JSON.stringify({
        cartId: crypto.randomUUID(),
        botToken,
        items: [{ variantId: CARD, qty: 1, unitPence: 200 }],
      }),
    );

  it('lets only verified visitors reserve stock once it is switched on', async () => {
    env.TURNSTILE_SECRET_KEY = 'secret';
    expect((await cart()).status).toBe(403);
    expect((await post('not json')).status).toBe(403);
    expect(requests).toHaveLength(0);
    failures = [() => Response.json({ success: false })];
    expect((await cart('bad')).status).toBe(403);
    failures = [() => Promise.reject(new Error('timeout'))];
    expect((await cart('good')).status).toBe(403);
    expect(await stockOf(CARD)).toBe(50);
    failures = [() => Response.json({ success: true })];
    expect((await cart('good')).status).toBe(200);
    env.TURNSTILE_SECRET_KEY = undefined;
  });
});

describe('live payments', () => {
  it('stay off without a real bot check', async () => {
    env.STRIPE_SECRET_KEY = 'rk_live_fake';
    for (const secret of [undefined, '1x0000000000000000000000000000000AA']) {
      env.TURNSTILE_SECRET_KEY = secret;
      const body = { cartId: crypto.randomUUID(), botToken: 'x', items: [] };
      expect((await post(JSON.stringify(body))).status).toBe(403);
    }
    env.STRIPE_SECRET_KEY = 'sk_fake';
    env.TURNSTILE_SECRET_KEY = undefined;
    expect(requests).toHaveLength(0);
    expect(await stockOf(CARD)).toBe(50);
  });
});

describe('origins', () => {
  const body = JSON.stringify({
    cartId: '0b8f5c1e-4a52-4f0e-9d3b-6a7c8d9e0f10',
    items: [{ variantId: CARD, qty: 1, unitPence: 200 }],
  });

  it.each([
    ['http://localhost:4321', 200],
    ['https://deploy-preview-170--paperseal.netlify.app', 200],
    ['https://deploy-preview-1.evil.example--paperseal.netlify.app', 403],
    ['https://deploy-preview---paperseal.netlify.app', 403],
    ['https://evil.example', 403],
    ['', 403],
  ])('checkout from %s answers %i', async (origin, status) => {
    expect((await post(body, origin)).status).toBe(status);
  });

  it('answers preflight requests and unknown routes', async () => {
    const preflight = await call('/checkout', { method: 'OPTIONS', headers: { Origin: SITE } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect((await call('/orders')).status).toBe(404);
    expect((await call('/checkout')).headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

async function paidOrder(items: Item[] = [{ variantId: PRINT, qty: 1 }]) {
  const order = await buy(items);
  await pay(order.orderId);
  await finishWork();
  return order;
}

async function conflictOrder() {
  const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
  await send('checkout.session.expired', sessionOf(orderId));
  await setStock(PRINT, 0);
  await pay(orderId);
  await finishWork();
  return orderId;
}

describe('emails', () => {
  const number = (orderId: string) => `PS-${orderId.slice(0, 8).toUpperCase()}`;

  it('confirms a sale once to the customer and once to the owner', async () => {
    const { orderId } = await paidOrder([
      { variantId: PRINT, qty: 1 },
      { variantId: CARD, qty: 2 },
    ]);
    await pay(orderId);
    await finishWork();
    await worker.scheduled(null, env);
    expect(sent.map(({ to }) => to)).toEqual(['buyer@example.com', 'support@paperseal.uk']);
    const [customer, owner] = sent;
    expect(customer.subject).toContain(number(orderId));
    expect(customer.text).toContain('1 × New Eastbourne Flower Bed (A3): £28.00');
    expect(customer.text).toContain('UK home delivery: £2.99\nTotal: £34.99');
    expect(customer.key).toBe(`${orderId}/customer_paid`);
    expect(owner.subject).toBe(`New sale: ${number(orderId)}, £34.99`);
    expect(owner.text).toContain(`/orders/${orderId}`);
    expect(owner.text).not.toMatch(/Test Buyer|Test Street|buyer@/);
  });

  it('sends every email of the test shop to the owner', async () => {
    env.STRIPE_SECRET_KEY = 'rk_test_fake';
    await paidOrder();
    env.STRIPE_SECRET_KEY = 'sk_fake';
    expect(sent.map(({ to }) => to)).toEqual(['support@paperseal.uk', 'support@paperseal.uk']);
    expect(sent.every(({ subject }) => subject.startsWith('[TEST] '))).toBe(true);
  });

  it('shows free delivery', async () => {
    await setStock(PRINT, 2);
    await paidOrder([{ variantId: PRINT, qty: 2 }]);
    expect(sent[0].text).toContain('UK home delivery: Free');
  });

  it('tells only the owner about a payment that cannot be fulfilled', async () => {
    const orderId = await conflictOrder();
    expect(sent.map(({ subject }) => subject)).toEqual([
      `Refund needed: ${number(orderId)}, £30.99`,
    ]);
  });

  it('keeps an email queued until it can be sent, for a day at most', async () => {
    env.RESEND_API_KEY = '';
    await paidOrder();
    expect(sent).toHaveLength(0);
    env.RESEND_API_KEY = 're_fake';
    failures = [
      () => Promise.reject(new Error('Stripe is down')),
      () => new Response(null, { status: 500 }),
    ];
    await worker.scheduled(null, env);
    expect(sent).toHaveLength(0);
    failures = [() => new Response(null, { status: 500 })];
    await worker.scheduled(null, env);
    expect(sent.map(({ to }) => to)).toEqual(['support@paperseal.uk']);
    await env.DB.prepare('UPDATE emails SET created_at = created_at - 90000').run();
    await worker.scheduled(null, env);
    expect(sent).toHaveLength(1);
  });
});

describe('private page', () => {
  const ADMIN = 'https://admin.test';
  const visit = (path: string, init?: RequestInit, access: unknown = {}) =>
    admin.fetch(new Request(ADMIN + path, init), env, { ...background, access });
  const read = async (path: string) => (await visit(path)).text();
  const submit = (path: string, fields: Record<string, string> = {}, origin = ADMIN) =>
    visit(path, {
      method: 'POST',
      headers: { Origin: origin },
      body: new URLSearchParams(fields),
    });

  it('shows and changes nothing without a Cloudflare sign-in', async () => {
    const { orderId } = await paidOrder();
    for (const path of ['/', '/stock', `/orders/${orderId}`]) {
      const response = await visit(path, undefined, null);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('Sign-in required');
    }
    const init = {
      method: 'POST',
      headers: { Origin: ADMIN },
      body: new URLSearchParams({ variant: CARD, change: '1' }),
    };
    expect((await visit('/stock', init, null)).status).toBe(403);
    expect(await stockOf(CARD)).toBe(50);
  });

  it('rejects forms sent from another site', async () => {
    const response = await submit('/stock', { variant: CARD, change: '1' }, 'https://evil.example');
    expect(response.status).toBe(403);
    expect(await stockOf(CARD)).toBe(50);
  });

  it('lists paid and stuck orders but not carts being paid', async () => {
    expect(await read('/')).toContain('No orders yet.');
    const paid = await paidOrder();
    const paying = await buy([{ variantId: CARD, qty: 1 }]);
    const list = await read('/');
    expect(list).toContain(paid.orderId);
    expect(list).toContain('To send');
    expect(list).not.toContain(paying.orderId);
    await age(3 * 60 * 60);
    expect(await read('/')).toContain('Stuck: check Stripe');
  });

  it('shows stock and changes it one unit at a time', async () => {
    await buy([{ variantId: CARD, qty: 2 }]);
    const row = (text: string, id: string) => text.split(`id="${id}"`)[1].split('</tr>')[0];
    expect(row(await read('/stock'), CARD)).toMatch(/<td>48<\/td>\s*<td>2<\/td>/);
    expect(row(await read('/stock'), 'PS-PR-001:small')).toContain('Not counted');
    const added = await submit('/stock', { variant: CARD, change: '1' });
    expect(added.status).toBe(303);
    expect(added.headers.get('Location')).toBe(`/stock#${CARD}`);
    expect(await stockOf(CARD)).toBe(49);
    await submit('/stock', { variant: PRINT, change: '-1' });
    expect((await submit('/stock', { variant: PRINT, change: '-1' })).status).toBe(409);
    expect((await submit('/stock', { variant: 'unknown', change: '1' })).status).toBe(409);
    expect(await stockOf(PRINT)).toBe(0);
    failNextRun();
    await expect(submit('/stock', { variant: CARD, change: '1' })).rejects.toThrow('database busy');
  });

  it('shows where to send an order, straight from Stripe and safely', async () => {
    const { orderId } = await paidOrder();
    const response = await visit(`/orders/${orderId}`);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    const text = await response.text();
    expect(text).toContain('1 Test Street<br />Eastbourne<br />BN20 0AA');
    expect(text).toContain('&#60;b&#62;Test Buyer');
    expect(text).not.toContain('<b>Test Buyer');
    expect(text).toContain('https://dashboard.stripe.com/payments/pi_1');
    env.STRIPE_SECRET_KEY = 'sk_test_fake';
    expect(await read(`/orders/${orderId}`)).toContain('dashboard.stripe.com/test/payments/pi_1');
    env.STRIPE_SECRET_KEY = 'sk_fake';
    failures = [() => new Response(null, { status: 500 })];
    expect(await read(`/orders/${orderId}`)).toContain('Stripe did not answer');
    const stored = await env.DB.prepare('SELECT * FROM orders').all();
    expect(JSON.stringify(stored.results)).not.toMatch(/Buyer|Street|example\.com|7700/);
  });

  it('marks an order as sent and emails the tracking once', async () => {
    const { orderId } = await paidOrder();
    expect((await submit(`/orders/${orderId}/sent`, { tracking: ' ' })).status).toBe(400);
    await submit(`/orders/${orderId}/sent`, { tracking: 'InPost 123' });
    await finishWork();
    await submit(`/orders/${orderId}/sent`, { tracking: 'InPost 124' });
    await finishWork();
    expect(await statusOf(orderId)).toBe('sent');
    expect(sent.slice(2).map(({ to, text }) => [to, text.includes('InPost 123')])).toEqual([
      ['buyer@example.com', true],
    ]);
    const text = await read(`/orders/${orderId}`);
    expect(text).toContain('InPost 124');
    expect(text).toContain('Dispatch notice to the customer: sent');
  });

  it('returns stock after a refund only when asked, and only once', async () => {
    const kept = await paidOrder([{ variantId: CARD, qty: 2 }]);
    await submit(`/orders/${kept.orderId}/refunded`);
    expect(await statusOf(kept.orderId)).toBe('refunded');
    expect(await stockOf(CARD)).toBe(48);
    const returned = await paidOrder([{ variantId: CARD, qty: 2 }]);
    await submit(`/orders/${returned.orderId}/sent`, { tracking: 'X' });
    await submit(`/orders/${returned.orderId}/refunded`, { restock: 'yes' });
    await submit(`/orders/${returned.orderId}/refunded`, { restock: 'yes' });
    expect(await stockOf(CARD)).toBe(48);
    expect(await read(`/orders/${returned.orderId}`)).not.toContain('Mark as refunded');
    await submit(`/orders/${returned.orderId}/sent`, { tracking: 'Y' });
    expect(await statusOf(returned.orderId)).toBe('refunded');
  });

  it('drops the unsent emails of a refunded order, and sends new ones first', async () => {
    env.RESEND_API_KEY = '';
    const refunded = await paidOrder([{ variantId: CARD, qty: 1 }]);
    await submit(`/orders/${refunded.orderId}/refunded`);
    for (let count = 0; count < 5; count += 1) await paidOrder([{ variantId: CARD, qty: 1 }]);
    await env.DB.prepare('UPDATE emails SET created_at = created_at - 60').run();
    env.RESEND_API_KEY = 're_fake';
    const { orderId } = await paidOrder([{ variantId: CARD, qty: 1 }]);
    expect(sent[0].key).toContain(orderId);
    await worker.scheduled(null, env);
    expect(sent).toHaveLength(12);
    expect(sent.some(({ key }) => key.includes(refunded.orderId))).toBe(false);
  });

  it('closes a conflict without inventing stock', async () => {
    const orderId = await conflictOrder();
    const text = await read(`/orders/${orderId}`);
    expect(text).toContain('Paid after its items were released');
    expect(text).not.toContain('Put every item back');
    await submit(`/orders/${orderId}/refunded`, { restock: 'yes' });
    expect(await statusOf(orderId)).toBe('refunded');
    expect(await stockOf(PRINT)).toBe(0);
  });

  it('releases a stuck order, but not one that may still be paid', async () => {
    const { orderId } = await buy([{ variantId: PRINT, qty: 1 }]);
    await submit(`/orders/${orderId}/release`);
    expect(await statusOf(orderId)).toBe('pending');
    await age(3 * 60 * 60);
    await env.DB.prepare('UPDATE orders SET stripe_session_id = NULL').run();
    expect(await read(`/orders/${orderId}`)).toContain('Release items');
    await submit(`/orders/${orderId}/release`);
    expect(await statusOf(orderId)).toBe('expired');
    expect(await stockOf(PRINT)).toBe(1);
    expect(await read(`/orders/${orderId}`)).toContain('expired');
  });

  it('copes with missing delivery details, free delivery and unsent emails', async () => {
    env.RESEND_API_KEY = '';
    await setStock(PRINT, 2);
    const { orderId } = await paidOrder([{ variantId: PRINT, qty: 2 }]);
    Object.assign(sessionOf(orderId), { collected_information: null });
    const text = await read(`/orders/${orderId}`);
    expect(text).toContain('Delivery free');
    expect(text).toContain('Confirmation to the customer: not sent yet');
    expect(text).toContain('buyer@example.com');
  });

  it('answers 404 for what does not exist', async () => {
    expect((await visit('/orders/unknown')).status).toBe(404);
    expect((await visit('/nothing')).status).toBe(404);
    expect((await submit('/orders/unknown/sent', { tracking: 'X' })).status).toBe(404);
    expect((await submit('/nothing')).status).toBe(404);
  });
});
