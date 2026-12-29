# The Paper Seal Studio - Ecommerce platform

The Paper Seal Studio is an art boutique storefront in its earliest implementation stage. The MVP presents a considered, editorial shopping experience and takes payments through Stripe.

This repository currently provides the project foundation: Astro static rendering, a custom design-system boundary, Vitest, quality gates, GitHub Actions, and Netlify deployment configuration. The visible product is intentionally a small coming-soon page until the feature epics are implemented.

## Development

Use Bun 1.3.10 with Node.js 24.13.0.

```sh
bun install
bun run dev
```

Commit checks run copy and design-system validation, lint, type checking, and the production build. Push checks run formatting and Vitest. Feature pull requests target `staging`; `main` is reserved for releases.

Reusable interface components follow Atomic Design. The component inventory and classifications are maintained in `.design-system-coverage.json` and checked by `bun run check:design-system`.

Read [`AGENTS.md`](./AGENTS.md) and [`CONTEXT.md`](./CONTEXT.md) before making project changes.

## Cart and checkout

The cart lives in the visitor's browser (`src/lib/cart.ts`) and is shown on `/cart`. The shop backend in
[`backend/`](./backend/README.md) checks prices, reserves stock and opens Stripe's payment page.

Set `PUBLIC_SHOP_API_URL` to the backend's address in an ignored `.env.local` file, or in Netlify under
**Project configuration → Environment variables** with scope **Builds**. Without it the cart works but
payment stays closed. Astro embeds the value at build time, so rebuild after changing it.

To try a whole purchase locally, start the backend as its README describes, set
`PUBLIC_SHOP_API_URL=http://localhost:8787` and run `bun run dev`. In Stripe test mode, pay with
**4242 4242 4242 4242**, any future expiry date and any CVC.

## Netlify and analytics

The **paperseal** project uses `main` as its production branch, with `staging` as a branch deploy and
Deploy Previews for pull requests.

If using Umami, add `PUBLIC_UMAMI_URL` (the Umami script URL, for example
`https://analytics.example.com/script.js`) and `PUBLIC_UMAMI_WEBSITE_ID` (the website ID)
in the same **Project configuration → Environment variables** screen. Set each variable's
scope to **Builds**, then select the `staging` branch and **Deploy Previews** as its
deploy contexts. These are optional: the storefront loads Umami only when both values
are set and the script URL uses HTTPS. For Umami Cloud, use
`https://cloud.umami.is/script.js`; for self-hosted Umami, copy the script URL from
the site's Tracking code. Empty or invalid values do not block a build.

For editable UI copy, see [`content/COPY_WORKFLOW.md`](./content/COPY_WORKFLOW.md).
Copy/localisation sources are YAML-only under `content/copy/en-GB`; repository JSON remains reserved for technical tooling and generated data.

## Artwork content workflow

See [`content/WORKFLOW.md`](./content/WORKFLOW.md) for the full content and asset pipeline,
including the Mermaid diagram.

Edit `content/artworks.yaml` as the single source of truth for all product families, including
artwork prints and greeting cards. Each entry's `family` selects its metadata and image pipeline.
Generated JSON files in `src/data/` and `data/assets/` are committed build outputs and must not be
edited manually.

```sh
bun run content:build:metadata
bun run content:build:assets
# or run the metadata and both asset steps together
bun run content:build
```

The image-family commands can also be run individually as
`bun run content:build:assets:artworks` and `bun run content:build:assets:greeting-cards`.
Production masters remain local
or in approved storage; only public display derivatives are written to `public/images/`.

# Content editing

Editable page and interface copy is stored in `content/copy/en-GB`. See [`content/WORKFLOW.md`](content/WORKFLOW.md) for the editing, preview and validation workflow. Product/artwork data remains separate from editorial copy.
