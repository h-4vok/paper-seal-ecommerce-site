// Asks for the test shop's keys and stores them in Cloudflare. Nothing is shown or saved here.
// Press Enter to skip one. Usage: tsx set-keys.ts
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

const shop = 'backend/wrangler.jsonc';
const admin = 'backend/wrangler.admin.jsonc';
const keys = [
  // Only test keys: with a live one, the test shop would charge real cards.
  { name: 'STRIPE_SECRET_KEY', starts: /^(rk|sk)_test_/, workers: [shop, admin] },
  { name: 'STRIPE_WEBHOOK_SECRET', starts: /^whsec_/, workers: [shop] },
  { name: 'RESEND_API_KEY', starts: /^re_/, workers: [shop, admin] },
];

const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
const input = createInterface({ input: process.stdin, output: hidden, terminal: true });
input.on('SIGINT', () => process.exit(1));
const ask = (question: string) =>
  new Promise<string>((resolve) => {
    process.stdout.write(question);
    input.question('', (answer) => {
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });

for (const { name, starts, workers } of keys) {
  let value = await ask(`Paste ${name} (hidden), then Enter: `);
  while (value && !starts.test(value)) {
    value = await ask(`That is not a test ${name}. It must match ${starts.source}. Try again: `);
  }
  if (!value) continue;
  for (const config of workers) {
    execFileSync(
      process.execPath,
      ['node_modules/wrangler/bin/wrangler.js', 'secret', 'put', name, '--config', config],
      { input: value, stdio: ['pipe', 'ignore', 'inherit'] },
    );
  }
  console.log(`${name} saved.`);
}
input.close();
