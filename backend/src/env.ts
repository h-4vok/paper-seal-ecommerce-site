import type { D1Database } from '@cloudflare/workers-types';

export interface StripeEnv {
  STRIPE_SECRET_KEY: string;
  /** Points local runs at a stand-in for Stripe. Never set in a deployed environment. */
  STRIPE_API_URL?: string;
}

export interface EmailEnv extends StripeEnv {
  DB: D1Database;
  /** Emails stay queued while this is not set. */
  RESEND_API_KEY?: string;
  EMAIL_FROM: string;
  OWNER_EMAIL: string;
  ADMIN_URL: string;
  /** Points local runs at a stand-in for Resend. Never set in a deployed environment. */
  RESEND_API_URL?: string;
}

/** What the public shop needs. */
export interface Env extends EmailEnv {
  CHECKOUT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ALLOWED_ORIGINS: string;
  STRIPE_WEBHOOK_SECRET: string;
  /** Checkout accepts requests without a bot check while this is not set. Required before launch. */
  TURNSTILE_SECRET_KEY?: string;
}
