# Handmade Marketplace

A two-sided online marketplace for handmade crafts. Independent makers run branded storefronts and
list products with variants, photos, shipping options and inventory; buyers browse and search, keep a
cart and a wishlist, check out once through Stripe, track their orders and leave verified reviews;
sellers fulfil orders, read sales analytics and follow their payouts; administrators manage users,
resolve disputes and set the platform commission.

Built with Next.js 14 (App Router), PostgreSQL 16, Prisma, Stripe (Payments + Connect), Cloudinary and
Tailwind CSS. The npm package is `handmade-marketplace`, with every dependency pinned to an exact
version in `package.json` and locked in `package-lock.json`.

## Capabilities

- **Storefronts** — one shop per seller with a name, slug, banner, logo, about text and location; the
  public storefront is served from the shop's slug.
- **Listings** — title, description, category, base price in cents, up to eight Cloudinary photos,
  variants (size, colour, or any named option/value pair) each with their own price and stock, and
  shop-level shipping rates the product opts into. A product publishes only when it has an image, a
  variant and a shipping rate.
- **Cart and wishlist** — a cookie-identified cart for guests that merges into the user's cart at
  sign-in, quantity changes capped at live stock, and a per-user wishlist separate from the cart.
- **Checkout** — one order containing one shop order per shop and one Stripe PaymentIntent for the
  whole order, with automatic payment methods so card, Apple Pay and Google Pay render in the Stripe
  Payment Element. Stock is decremented conditionally inside the paying transaction; an oversell
  refunds rather than drives stock negative.
- **Seller tools** — order fulfilment with a per-shop status timeline and tracking number, sales
  analytics with a daily revenue chart, and payout history from the transfer ledger.
- **Buyer tools** — purchase history, order tracking, and 1–5 star reviews with text, writable once
  per delivered order item by that order's buyer.
- **Search** — one typed query combining a free-text term with category, price range, minimum average
  rating, minimum shipping speed and shop location, 24 results per page, ordered by newest, price or
  rating.
- **Administration** — user suspension and role changes, dispute resolution through Stripe refund and
  transfer reversal, and the platform commission in basis points (seeded at 1500, i.e. 15.00%),
  snapshotted onto each shop order so history never changes.
- **PCI DSS posture** — card inputs exist only inside the Stripe-served Payment Element iframe. The
  server handles PaymentIntent, PaymentMethod, refund and transfer identifiers and stores display-only
  card brand and last four digits; no card-shaped field exists in the schema, any validation schema or
  any log line.

## Prerequisites

- **Node.js** — `package.json` declares `"engines": { "node": "20.x || 22.x" }`. Node 20 LTS is what
  CI runs; Node 22 is admitted alongside it (`@testing-library/jest-dom` 6.10.0 requires Node 22 or
  later, so a Node 22 runtime satisfies every pinned package).
- **npm** — the committed `package-lock.json` is the source of dependency versions.
- **Docker with Compose** — for the local PostgreSQL 16 service.

No Stripe or Cloudinary credentials are needed to install, build or run the test suite.

## Local setup

1. **Install dependencies.** Exact versions are pinned in `package.json` and locked in
   `package-lock.json`.

   ```bash
   npm ci
   ```

   `npm install` works the same way when you intend to change a dependency.

2. **Start PostgreSQL 16.** The compose file runs a single `postgres` service on the **non-default
   host port 5433**, bound to loopback only, so it never collides with a PostgreSQL already listening
   on 5432.

   ```bash
   docker compose up -d
   ```

   The service user, password and database are all `marketplace`. Data lives in the named volume
   `postgres-data`, and a `pg_isready` healthcheck gates the application and `prisma migrate deploy`
   so neither races start-up. Set `POSTGRES_PORT` to override the host port:

   ```bash
   POSTGRES_PORT=55432 docker compose up -d
   ```

   Whatever port you publish, the port in `DATABASE_URL`, `TEST_DATABASE_URL` and this README has to
   match it — a different port sends the application to a database that is not there.

3. **Create the test database once.** The compose service creates only the `marketplace` database (no
   init script), so create `marketplace_test` against the running server by hand:

   ```bash
   createdb -h localhost -p "${POSTGRES_PORT:-5433}" -U marketplace marketplace_test
   ```

   The password is `marketplace`. Inside the container the same thing is:

   ```bash
   docker compose exec postgres createdb -U marketplace marketplace_test
   ```

   The integration tests truncate every application table between tests, so `TEST_DATABASE_URL` must
   never point at a database whose data you care about. Pointing it at `marketplace` instead, so one
   database serves both the application and the tests, is safe only on a throwaway database.

4. **Configure the environment.** Copy the annotated sample and replace every placeholder.

   ```bash
   cp .env.example .env
   ```

   `src/lib/env.ts` is the single reader of `process.env`. It validates the whole set with zod on
   first import and throws an error naming the offending variable — never its value — so a missing or
   malformed entry fails at startup rather than at the first payment.

5. **Generate the Prisma client, apply migrations and seed.**

   ```bash
   npm run prisma:generate
   npm run prisma:deploy
   npm run prisma:seed
   ```

   `prisma:generate` is only needed when the client has not been generated by install. The seed is
   idempotent, so it can be re-run.

6. **Start the development server.**

   ```bash
   npm run dev
   ```

   `next dev` binds port 3000 by default. If you run it on another port, set `NEXTAUTH_URL` to the
   same origin, because next-auth builds its sign-in and sign-out callback URLs from it:

   ```bash
   PORT=3100 NEXTAUTH_URL=http://localhost:3100 npm run dev
   ```

   `.env.example` samples `NEXTAUTH_URL=http://localhost:3000`.

## Environment variables

`.env.example` documents exactly these twelve variables, each with its purpose, its consumer and
whether it is required.

| Variable | Consumer | Required | Purpose |
|----------|----------|----------|---------|
| `DATABASE_URL` | Server — `src/lib/prisma.ts`, `prisma/seed.ts`, the Prisma CLI | Yes | PostgreSQL connection string used for every query, migration and seed. |
| `NEXTAUTH_SECRET` | Server — `src/server/auth/auth-options.ts` | Yes | Signing secret for the next-auth JWT session cookie. Use a long random string. |
| `NEXTAUTH_URL` | Server — next-auth | Yes | Canonical base URL of the application; next-auth builds its sign-in and sign-out callback URLs from it. Point it at the port the server actually binds. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Browser — `loadStripe` for the Payment Element | Yes | Publishable key that lets the Stripe-served Payment Element render card, Apple Pay and Google Pay. |
| `STRIPE_SECRET_KEY` | Server only — `src/lib/stripe.ts`, imported only from `src/server/**` | Yes | Stripe server SDK key for PaymentIntents, refunds, transfers, transfer reversals, Connect accounts and account links. |
| `STRIPE_WEBHOOK_SECRET` | Server only — `src/server/payments/stripe-webhook.ts` | Yes | Signing secret for `POST /api/webhooks/stripe`, verified with `constructEvent` over the untouched request body. |
| `CLOUDINARY_CLOUD_NAME` | Read server-side by `src/lib/cloudinary.ts`, returned to the browser with the upload signature | Yes | Cloudinary cloud identifier used in delivery URLs and the upload endpoint path. Non-secret. |
| `CLOUDINARY_API_KEY` | Read server-side by `src/lib/cloudinary.ts`, returned to the browser with the upload signature | Yes | Cloudinary API key sent to the browser so it can upload directly. Non-secret. |
| `CLOUDINARY_API_SECRET` | Server only — `src/lib/cloudinary.ts` | Yes | Cloudinary API secret, used solely inside `api_sign_request` when `POST /api/uploads/sign` mints a signature. Never returned to the browser. |
| `ADMIN_EMAIL` | Server only — read by `prisma/seed.ts`, not by application code | No | Email of the administrator account the seed creates. A blank value reads as unset. |
| `ADMIN_PASSWORD` | Server only — read by `prisma/seed.ts`, not by application code | No | Password for that administrator account; the seed hashes it with bcryptjs. A blank value reads as unset. |
| `TEST_DATABASE_URL` | Test support only — `tests/support/db.ts` | No | Connection string the integration tests run against; the database is truncated between tests. Application code never reads it. |

**Only `NEXT_PUBLIC_`-prefixed variables reach the browser.** Next.js inlines just those names into
the client bundle, so `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is the only browser-visible variable here.
Never rename a server secret with that prefix to make it reachable from a client component: it would
be published in plain text to every visitor.

**The connection strings in `.env.example`, matching the port `docker-compose.yml` publishes:**

```bash
DATABASE_URL=postgresql://marketplace:marketplace@localhost:5433/marketplace?schema=public&connection_limit=1
TEST_DATABASE_URL=postgresql://marketplace:marketplace@localhost:5433/marketplace_test?schema=public
```

`connection_limit=1` in `DATABASE_URL` is deliberate: one pooled connection per instance, which is
what `src/lib/prisma.ts` relies on to keep a serverless deployment inside PostgreSQL's connection
budget. `TEST_DATABASE_URL` deliberately carries no `connection_limit`, because the stock-contention
integration suite opens two overlapping transactions that a single pooled connection would serialise
into one.

## Scripts

`package.json` declares these twelve scripts:

| Script | Command | What it does |
|--------|---------|--------------|
| `dev` | `next dev` | Start the development server on port 3000 unless `PORT` says otherwise. |
| `build` | `next build` | Production build, including Next's type check. |
| `start` | `next start` | Serve the production build. |
| `lint` | `next lint` | Run `eslint-config-next` over the project. |
| `typecheck` | `tsc --noEmit` | Strict TypeScript check with no emit. |
| `test` | `vitest run` | Run the unit, integration and component suites once. |
| `test:watch` | `vitest` | Run the suites in watch mode. |
| `test:coverage` | `vitest run --coverage` | Run the suites and enforce the 80% line threshold on `src/server/**` and `src/lib/**`. |
| `prisma:generate` | `prisma generate` | Generate the typed Prisma client. |
| `prisma:migrate` | `prisma migrate dev` | Create and apply a migration during development. |
| `prisma:deploy` | `prisma migrate deploy` | Apply pending migrations, as a deployment does. |
| `prisma:seed` | `prisma db seed` | Populate the demo dataset. |

`prisma:seed` resolves the seed command through the `"prisma": { "seed": "tsx prisma/seed.ts" }`
block in `package.json`, so run it as `npm run prisma:seed` or `npx prisma db seed` — both put
`node_modules/.bin` on `PATH` so `tsx` resolves. Invoking `./node_modules/.bin/prisma db seed`
directly fails with `spawn tsx ENOENT`.

## Tests

```bash
npm test
npm run test:coverage
```

`npm test` runs `vitest run`. The integration suites need `TEST_DATABASE_URL`, and the schema, the two
`CHECK` constraints and the `pg_trgm` indexes must already be applied to that database:

```bash
DATABASE_URL="$TEST_DATABASE_URL" npm run prisma:deploy
```

The integration tests truncate every application table between tests; `tests/support/db.ts` refuses to
run when `TEST_DATABASE_URL` is unset or names the same database as `DATABASE_URL`.

`npm run test:coverage` enforces the 80% line threshold on `src/server/**` and `src/lib/**` as a
failing threshold. The threshold does not apply to `src/app/**` or `src/components/**`, which are
covered behaviourally by the component suites.

No test performs network I/O: Stripe calls go to the hand-written fake client in
`tests/support/fake-stripe.ts`, and Cloudinary signing is a pure function over an allowlist. Placeholder
credentials can therefore never reach a live account.

## Seeded accounts

`npm run prisma:seed` writes an idempotent demo dataset — 6 categories, 2 shops, 6 shipping rates, 12
products with photos and variants, 1 delivered order spanning both shops, and the platform commission
setting `platform_fee_bps = 1500` (15.00%), which every checkout reads. When the setting row is absent
the pricing module falls back to the same 1500 basis points, and a stored value that is not a whole
number in range fails loudly instead of pricing an order at a guessed rate.

The three demo accounts all share the password `Password123!`:

| Email | Name | Role | Shop |
|-------|------|------|------|
| `seller1@example.com` | Maya Alvarez | SELLER | `clay-and-kiln` (Clay & Kiln Studio) |
| `seller2@example.com` | Jonas Weber | SELLER | `loom-and-thread` (Loom & Thread) |
| `buyer@example.com` | Priya Raman | BUYER | — |

The demo administrator is `admin@example.com` with the password `Password123!` — the
`ADMIN_EMAIL`/`ADMIN_PASSWORD` pair `.env.example` and CI set. The seed creates an administrator only
when both variables are set, so no default administrator credential is shipped in the repository; CI
sets that pair so the seeded administrator exists there.

**These values are demo-only and must never be reused for a real deployment.** The local database
credentials in `docker-compose.yml` and `.env.example` are local-only samples for the same reason.

## Continuous integration

`.github/workflows/ci.yml` runs one job on Ubuntu with Node 20 and a `postgres:16` service container:

1. `npm ci`
2. create `marketplace_test` inside the service container
3. `npm run prisma:generate`
4. `npx prisma migrate deploy` against `DATABASE_URL`, then again against `TEST_DATABASE_URL`
5. `npm run prisma:seed`, with `ADMIN_EMAIL` and `ADMIN_PASSWORD` set to the demo pair above
6. `npm run lint`
7. `npm run typecheck`
8. `npm run test:coverage`

The workflow builds and tests; it does not deploy.

## Known gaps

- **Order totals are tax-exclusive.** No sales tax, VAT or GST is computed, and no tax provider is in
  the stack: `Order.totalCents` is the sum of the shop order totals — item subtotal plus shipping —
  with no tax component, so a tax figure has to come from outside this system.
- **Single currency.** Amounts are integer cents in USD only.
- **Full-per-shop-order refunds only.** Partial refunds and partial dispute settlements do not exist:
  a dispute resolution refunds one whole shop order, which keeps reconciliation single-valued.
- **No carrier integration.** No shipping labels and no live tracking feeds; sellers enter a carrier
  and tracking number, and the order timeline shows the status events.
- **No rate limiting, CAPTCHA or bot protection.** No counter store or gateway is in the stack, so
  this is a deployment-level control (reverse proxy or WAF). The residual risk is credential stuffing
  on `/login` and scraping of `/search`.
- **No transactional email.** Order state is visible in the application only; no email provider
  appears in the stack.
- **No buyer–seller messaging.** Disputes go through the administrator.
- **No coupons, promotions, gift cards or store credit.**
- **No image or review moderation workflows.** A review is already constrained to a delivered
  purchase.
- **No seller custom domains or page-builder theme editor.** A shop carries a name, banner, logo,
  about text and location — exactly those.
- **No buyer address book and no guest checkout.** An account is required at checkout, and the order
  carries an address snapshot.
- **No seller tax reporting and no embedded Express dashboard.** Stripe owns both obligations; this
  system shows capability status only.
- **No internationalisation or RTL, and no localised currency or date formats.** `Intl` is used for
  display, so a later locale is a formatting change rather than a rewrite.
- **No native applications, PWA or offline support.**
- **No deployment automation, infrastructure as code, APM or uptime monitoring.** CI builds and tests
  but does not deploy, and no observability vendor is wired in.
- **No full-text relevance ranking or typo tolerance.** Search is trigram-backed, case-insensitive
  substring matching over the product title and description and over the shop's location columns.
- **No category management UI.** The taxonomy is seeded; category is a filter, not an admin-editable
  object.
- **No GDPR export or erasure tooling, and no data-retention jobs.**
- **No scheduler reaps orphaned Cloudinary assets.** An upload whose product save then fails leaves
  an orphan asset behind.
- **No subscriptions, memberships, auctions, offers or bulk CSV import.**
- **A 404 raised by `notFound()` from a matched route has an empty server-rendered body.** Under Next.js
  14.2.35, a page that calls `notFound()` — the storefront at `/shops/[slug]` for an unknown shop address,
  for instance — is answered with status 404 carrying Next's own `<html id="__next_error__">` document, whose
  `<body>` holds only the RSC payload, so the site header and the application's 404 page appear once
  JavaScript hydrates, and a development server additionally logs a missing parallel-route default. That
  document is framework error recovery rather than page code: `notFound()` is raised where React runs no
  error boundary on the server, so the throw reaches the handler that seeds it. The HTTP status is still
  404, and a URL that matches no route (`/no-such-page-xyz`) server-renders the full document — header, 404
  page and its `<main>` landmark — so the 404 page itself is never the problem. Upstream:
  vercel/next.js#62228, #99287, #99793 and #100596, with no fix released.

Several third-party behaviours cannot be proven unattended: live Stripe behaviour (Apple Pay and
Google Pay buttons, 3-D Secure challenges, Connect onboarding, transfers, reversals and webhook
delivery) and Cloudinary uploads and invalidations. They are covered by manual checklists in
`docs/operations.md`, and the PCI obligations by `docs/security/pci.md`.

## Documentation

- `docs/architecture.md` — layering, module map, permission defaults, state machines and search-index
  notes.
- `docs/operations.md` — environment set-up, Stripe dashboard prerequisites, manual checklists,
  reconciliation and known gaps.
- `docs/security/pci.md` — the PCI boundary: what the code evidences and what is a process
  obligation.
