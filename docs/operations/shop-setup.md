# Putting the shop online

Stage 1 is a rehearsal with Stripe test cards: no real money moves. Stage 2 is the launch.

Keep keys only in `backend/.env.keys`. Never paste one in a chat, a commit or any other file.

## Stage 1: rehearsal

### What only the owner can do

1. **Cloudflare:** create a free account, then sign in from the project folder.

   ```powershell
   bunx wrangler login
   ```

2. **Stripe:** in a test environment, create a restricted key with **Checkout Sessions: Write** and nothing
   else. It starts with `rk_test_`.
3. **Resend:** create a free account (100 emails a day), add the domain `paperseal.uk`, add the DNS records it
   shows in the Cloudflare account that manages the domain, and create an API key that can only send.

### What can be done for the owner after that

1. Create the database, put its id in both `wrangler` files and load the tables and starting stock.

   ```powershell
   bunx wrangler d1 create paperseal-test
   ```

2. Deploy both Workers, then set `ADMIN_URL` in both files to the admin Worker's address and deploy again.
3. In Cloudflare, activate Zero Trust Free. It costs $0 but asks for a card. Then open the **admin**
   Worker, choose **Security → Protect this Worker behind Access → All traffic**, and allow only the owner. Check in a private window that it asks for a sign-in.
4. In Stripe, add a webhook to `https://<shop Worker>/stripe/webhook` for `checkout.session.completed` and
   `checkout.session.expired`, with API version `2026-12-16.endive`.
5. `netlify.toml` points `staging` and the deploy previews at the test shop. The bot check uses Cloudflare's
   published test keys there, so the rehearsal can run by itself.

The owner then copies `backend/.env.keys.example` to `backend/.env.keys`, which Git ignores, and fills in the two
Stripe keys and the Resend key. This command sends them to the test shop and refuses live Stripe keys:

```powershell
bun run backend:keys
```

### Rehearsal checks

In the test shop every email goes to the owner, marked `[TEST]`, because anyone can type any address there.

- Buy with test card `4242 4242 4242 4242`: order, stock and both emails are right.
- Buy with `4000 0025 0000 3155` (bank approval) and `4000 0000 0000 9995` (declined).
- Leave a payment page open for 31 minutes: the stock returns.
- Buy the last unit from two devices at the same time: only one can pay.
- Mark an order as sent: the tracking email arrives.
- Refund an order in Stripe and record it with and without returning stock.

## Stage 2: launch

Everything here needs the owner's explicit approval.

1. Finish the legal details and the packaging tests listed in
   [`packaging-dispatch.md`](./packaging-dispatch.md), and remove the pre-launch notices from the policies.
2. Count the real stock: 66 quantities (18 prints in 3 sizes and 12 cards).
3. Repeat stage 1 with a production database, production Workers, the live Stripe key and the real domain in
   `ALLOWED_ORIGINS` and the Turnstile widget, with that widget's real keys.
4. Make one real purchase, check it and refund it.
5. Cancel Snipcart.
