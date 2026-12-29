import type { Env } from './env';

/** Asks Cloudflare Turnstile whether a checkout request comes from a real visitor. */
export async function isHuman(env: Env, token: unknown): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (typeof token !== 'string' || !token) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
      signal: AbortSignal.timeout(10_000),
    });
    return ((await response.json()) as { success: boolean }).success;
  } catch (error) {
    console.error('Turnstile did not answer.', error);
    return false;
  }
}
