# Shop backend

A Cloudflare Worker with a D1 database. It keeps stock and orders and starts payments on Stripe's hosted
Checkout page. It replaces Snipcart; until the new cart is ready, the site still uses Snipcart.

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
| Every 15 minutes       | Settles orders still unpaid after 45 minutes by asking Stripe.                   |

- Products and prices come from the site's catalogue. A variant is a SKU, or `SKU:small|medium|large`.
- `POST /checkout` takes `{ cartId, items: [{ variantId, qty, unitPence }] }`.
  - `cartId` is a UUID the browser creates and keeps, shared by all its tabs, until the cart is paid. A cart
    has one live order at most: paying again closes the earlier payment page first.
  - `unitPence` is the price the visitor saw.
  - Errors: `invalid_cart`, `prices_changed`, `sold_out` (with `variantIds`), `already_paid`, `try_later`.
- Limits: 10 of a product and 20 units per order, 20 open checkouts in the shop, 5 checkouts a minute per
  address. They slow abuse down but do not stop it: one address
  can still fill the 20 open checkouts in about four minutes. Add a bot check (Cloudflare Turnstile) before
  launch.
- Order states: `pending`, `paid`, `expired`, and `conflict` for a late payment whose stock is gone, which
  must be refunded in Stripe. A refund never changes stock.
- Customer names, addresses, emails and phone numbers stay in Stripe.

After adding a product, run the seed command again. It adds the missing rows and keeps existing counts.
