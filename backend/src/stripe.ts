import type { Env, StripeEnv } from './env';
import type { NewOrder } from './orders';
import { variantName } from '../../src/domain/shop';

const API_VERSION = '2026-12-16.endive';
// Stripe accepts 30 minutes at the least; the extra minute absorbs clock differences.
const SESSION_SECONDS = 31 * 60;
const SIGNATURE_TOLERANCE_SECONDS = 300;

export interface Session {
  id: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  metadata: Record<string, string> | null;
  payment_intent?: string | null;
  customer_details?: { email: string | null; name: string | null; phone: string | null } | null;
  collected_information?: { shipping_details: ShippingDetails | null } | null;
}

export interface ShippingDetails {
  name: string;
  address: Record<'line1' | 'line2' | 'city' | 'state' | 'postal_code' | 'country', string | null>;
}

export interface StripeEvent {
  type: string;
  data: { object: Session };
}

/** Nested values become Stripe's bracket notation: `line_items[0][quantity]`. */
function encode(value: unknown, key = '', form = new URLSearchParams()): URLSearchParams {
  if (value !== null && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      encode(child, key ? `${key}[${name}]` : name, form);
    }
  } else {
    form.append(key, String(value));
  }
  return form;
}

function request(env: StripeEnv, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${env.STRIPE_API_URL ?? 'https://api.stripe.com'}/v1/checkout/sessions${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Stripe-Version': API_VERSION,
      ...init.headers,
    },
    signal: AbortSignal.timeout(10_000),
  });
}

function sessionParams(order: NewOrder, siteOrigin: string) {
  const metadata = { order_id: order.id };
  return {
    mode: 'payment',
    locale: 'en-GB',
    // Only methods that confirm at once: a delayed one would outlive the stock reservation.
    // Apple Pay and Google Pay are part of `card`.
    allowed_payment_method_types: ['card', 'link'],
    expires_at: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
    success_url: `${siteOrigin}/order-confirmed?order=${order.id}`,
    cancel_url: `${siteOrigin}/cart`,
    metadata,
    payment_intent_data: { metadata },
    line_items: order.items.map(({ variantId, qty, unitPence }) => ({
      quantity: qty,
      price_data: {
        currency: 'gbp',
        unit_amount: unitPence,
        product_data: { name: variantName(variantId), metadata: { variant_id: variantId } },
      },
    })),
    shipping_address_collection: { allowed_countries: ['GB'] },
    shipping_options: [
      {
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: 'UK home delivery',
          fixed_amount: { amount: order.shippingPence, currency: 'gbp' },
        },
      },
    ],
    phone_number_collection: { enabled: true },
    custom_text: {
      shipping_address: {
        message:
          'We send orders with InPost. They need your phone number to deliver your parcel and keep you updated.',
      },
    },
  };
}

/** Returns null when Stripe gives no usable session, so the caller can release the stock. */
export async function createSession(
  env: Env,
  order: NewOrder,
  siteOrigin: string,
): Promise<(Session & { url: string }) | null> {
  const body = encode(sessionParams(order, siteOrigin)).toString();
  // Only a missing answer is worth a retry: Stripe repeats a stored error for the same key.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await request(env, '', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': order.id,
        },
        body,
      });
      if (!response.ok) {
        // Only the reason: Stripe's answer can repeat part of the key.
        const reason = (await response.text()).replace(/(sk|rk)_\w+/g, 'KEY');
        console.error(`Stripe refused to create a session: ${response.status} ${reason}`);
        return null;
      }
      const session = (await response.json()) as Session;
      return session.url ? { ...session, url: session.url } : null;
    } catch (error) {
      console.error('Stripe did not answer while creating a session.', error);
    }
  }
  return null;
}

/** Reads an order's session, which holds the customer's contact details. */
export async function getSession(env: StripeEnv, sessionId: string): Promise<Session | null> {
  try {
    const response = await request(env, `/${encodeURIComponent(sessionId)}`);
    return response.ok ? ((await response.json()) as Session) : null;
  } catch (error) {
    console.error('Stripe did not answer while reading a session.', error);
    return null;
  }
}

/** Ends an open session and reports its final state. Null means Stripe gave no clear answer. */
export async function endSession(env: Env, sessionId: string): Promise<Session | null> {
  const path = `/${encodeURIComponent(sessionId)}`;
  try {
    const expired = await request(env, `${path}/expire`, { method: 'POST' });
    if (expired.ok) return (await expired.json()) as Session;
    // Stripe refuses to expire a session that is already complete or expired: ask which.
    const current = await request(env, path);
    if (current.ok) return (await current.json()) as Session;
    console.error(`Stripe could not report session ${sessionId}: ${current.status}`);
    return null;
  } catch (error) {
    console.error('Stripe did not answer while ending a session.', error);
    return null;
  }
}

const hexToBytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));

/** Checks Stripe's signature over the raw body. Null means the request must be rejected. */
export async function readEvent(
  secret: string,
  header: string | null,
  body: string,
): Promise<StripeEvent | null> {
  const parts = (header ?? '').split(',').map((part) => part.split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!secret || !timestamp || !(age <= SIGNATURE_TOLERANCE_SECONDS)) return null;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signed = encoder.encode(`${timestamp}.${body}`);
  for (const [name, value] of parts) {
    if (name === 'v1' && (await crypto.subtle.verify('HMAC', key, hexToBytes(value), signed))) {
      return JSON.parse(body) as StripeEvent;
    }
  }
  return null;
}
