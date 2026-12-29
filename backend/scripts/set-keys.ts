// Sends the keys in backend/.env.keys (ignored by Git) to the test shop in Cloudflare, without
// showing them. Empty ones are skipped. Usage: tsx set-keys.ts
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const saved = parseEnv(readFileSync('backend/.env.keys', 'utf8'));
// Only test keys: with a live one, the test shop would charge real cards.
const formats: Record<string, RegExp> = {
  STRIPE_SECRET_KEY: /^(rk|sk)_test_/,
  STRIPE_WEBHOOK_SECRET: /^whsec_/,
  RESEND_API_KEY: /^re_/,
};
const names = Object.keys(formats).filter((name) => saved[name]);
for (const name of names) {
  if (!formats[name].test(saved[name]!)) throw new Error(`${name} is not a test key.`);
}

const upload = (config: string, wanted: string[]) => {
  if (wanted.length === 0) return;
  const input = JSON.stringify(Object.fromEntries(wanted.map((name) => [name, saved[name]])));
  const command = ['node_modules/wrangler/bin/wrangler.js', 'secret', 'bulk', '--config', config];
  execFileSync(process.execPath, command, { input, stdio: ['pipe', 'ignore', 'inherit'] });
  console.log(`${config}: ${wanted.join(', ')}`);
};
upload('backend/wrangler.jsonc', names);
upload(
  'backend/wrangler.admin.jsonc',
  names.filter((name) => name !== 'STRIPE_WEBHOOK_SECRET'),
);
