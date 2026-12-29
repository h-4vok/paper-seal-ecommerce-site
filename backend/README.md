# Shop backend

Two Cloudflare Workers that share one D1 database:

- **Shop** (`src/index.ts`, `wrangler.jsonc`): public. Keeps stock, starts payments on Stripe's hosted Checkout
  page, records orders and sends emails through Resend.
- **Admin** (`src/admin.ts`, `wrangler.admin.jsonc`): the owner's private page for orders, dispatch, refunds and
  stock. It answers 403 to everyone who has not signed in through Cloudflare Access.

**Test environment only.** Use Stripe test-mode keys. There is no production configuration.

## Run it locally

No account is needed for the first three commands.

```powershell
bun run backend:migrate
```

```powershell
bun run backend:seed 3 > backend/.wrangler/seed.sql
```

```powershell
bunx wrangler d1 execute DB --local --config backend/wrangler.jsonc --file backend/.wrangler/seed.sql
```

Copy `backend/.dev.vars.example` to `backend/.dev.vars`, add the Stripe **test** values and start it:

```powershell
bun run backend:dev
```

`bun run test` covers the backend against a local D1 database and a stand-in for Stripe.

## How it works

| Route                  | Purpose                                                                          |
| ---------------------- | -------------------------------------------------------------------------------- |
| `GET /stock`           | Units available per product, shown up to 3. A product with no stock row shows 0. |
| `POST /checkout`       | Checks the cart, reserves its stock and returns the order and Stripe's page URL. |
| `POST /stripe/webhook` | Records payments and releases expired reservations.                              |
| Every 15 minutes       | Settles orders still unpaid after 45 minutes, and retries emails.                |

- Products and prices come from the site's catalogue. A variant is a SKU, or `SKU:small|medium|large`.
- `POST /checkout` takes `{ cartId, items: [{ variantId, qty, unitPence }] }`.
  - `cartId` is a UUID the browser creates and keeps, shared by all its tabs, until the cart is paid. A cart
    has one live order at most: paying again closes the earlier payment page first.
  - `unitPence` is the price the visitor saw.
  - Errors: `invalid_cart`, `prices_changed`, `sold_out` (with `variantIds`), `already_paid`, `try_later`.
- Limits: 10 of a product and 20 units per order, 20 open checkouts in the shop, 5 checkouts a minute per
  address. They slow abuse down; the bot check (Cloudflare Turnstile) is what
  stops one person from filling the 20 open checkouts. It is off until `TURNSTILE_SECRET_KEY` is set.
- Order states: `pending`, `expired`, `paid`, `sent`, `refunded`, and `conflict` for a late payment whose stock
  is gone, which must be refunded in Stripe. Stock returns after a refund only when the owner asks for it.
- Emails are queued with the order change that causes them, retried every 15 minutes for a day, and sent once.
- Customer names, addresses, emails and phone numbers stay in Stripe.

To put this online, see [`docs/operations/shop-setup.md`](../docs/operations/shop-setup.md).

After adding a product, run the seed command again. It adds the missing rows and keeps existing counts.
