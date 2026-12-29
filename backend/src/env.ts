import type { D1Database } from '@cloudflare/workers-types';

export interface Env {
  DB: D1Database;
  CHECKOUT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ALLOWED_ORIGINS: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  /** Points local runs at a stand-in for Stripe. Never set in a deployed environment. */
  STRIPE_API_URL?: string;
}
