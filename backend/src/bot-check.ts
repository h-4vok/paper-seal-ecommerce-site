import type { Env } from './env';

/** Asks Cloudflare Turnstile whether a checkout request comes from a real visitor. */
export async function isHuman(env: Env, token: unknown): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET_KEY;
  // Real money needs the real check: Cloudflare's published test secrets start with 1x, 2x or 3x.
  if (env.STRIPE_SECRET_KEY.includes('_live_') && (!secret || /^[123]x/.test(secret))) {
    console.error('Live payments are off until the real TURNSTILE_SECRET_KEY is set.');
    return false;
  }
  if (!secret) return true;
  if (typeof token !== 'string' || !token) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token }),
      signal: AbortSignal.timeout(10_000),
    });
    return ((await response.json()) as { success: boolean }).success;
  } catch (error) {
    console.error('Turnstile did not answer.', error);
    return false;
  }
}
