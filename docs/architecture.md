# Architecture

This reference describes the shape of the application: the layering rules and what each layer may do, the module map of the domain and infrastructure code, the permission defaults the product request leaves unstated, the state machines the order and payment records move through, where money is computed and who owns each amount, and how search queries and indexes are built — including the one deviation in the index set, recorded in [Trigram index set: recorded deviation](#trigram-index-set-recorded-deviation).

The application is a modular monolith: one Next.js App Router deployment, one PostgreSQL database, and domain modules under `src/server` as the only consumers of Prisma besides the client singleton. The layering below is the rule a new module follows; it describes the directories the tree actually carries and the boundaries they hold.

## Layering rules

| Layer | Path | May do | May not |
|-------|------|--------|---------|
| Routing and rendering | `src/app/**`, `src/middleware.ts` | Render Server Components, declare route handlers, redirect | Import Prisma, compute money, decide authorization beyond a redirect |
| Presentation | `src/components/**` | Render, capture input, call Server Actions | Call Stripe or Cloudinary with secrets, assemble SQL |
| Boundaries | `src/lib/validations/**`, `src/server/auth/guards.ts` | Parse input with zod, resolve the session, assert role, suspension and ownership | Contain business rules |
| Domain | `src/server/<domain>/**` | Query and mutate through Prisma, call Stripe and Cloudinary, own state transitions | Render, read request headers directly |
| Money | `src/server/pricing/**` | Compute fees, transfers and totals; read the commission setting | Depend on React, Next or the request lifecycle |
| Infrastructure | `src/lib/{env,prisma,stripe,cloudinary}.ts` | Validate configuration, expose singletons | Import domain modules |

The rules those rows stand for:

- **Prisma is imported only by domain modules and `src/lib/prisma.ts`.** A page, a component, a validation schema or a route handler that needs data calls a domain query or service.
- **Route handlers and pages hold no business rule.** A page resolves its inputs, calls a guard and calls a domain module; the domain module decides what the caller may see or change.
- **Middleware only redirects.** Next.js 14 middleware runs on the Edge runtime, where Prisma's query engine cannot load, so `src/middleware.ts` gates the four protected prefixes (`/seller`, `/admin`, `/account`, `/checkout`) on the presence of a session token and reads no role, suspension or ownership claim. Authorization lives in the guard layer, `src/server/auth/guards.ts`, and every protected page and Server Action reaches it.
- **Money arithmetic lives only in `src/server/pricing`.** See [Money ownership](#money-ownership).
- **Only the Stripe publishable key reaches the browser.** `src/lib/env.ts` is the single reader of `process.env` and only `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` carries the `NEXT_PUBLIC_` prefix, so no module importing `src/lib/env.ts` or `src/lib/stripe.ts` may be a client module. The browser receives a PaymentIntent `client_secret`, never a key.
- **External calls are ordered so database state commits only after the external action succeeded.** A Stripe refund or transfer is made before the transaction that records it, under an idempotency key (`refund_<disputeId>`, `refund_order_<orderId>`, `transfer_<shopOrderId>`), so a retry replays the same Stripe effect instead of creating a second one and a refused call leaves no local row behind. The PaymentIntent is the deliberate exception: it is created outside the order transaction under `checkout_<checkoutKey>` and cancelled if that transaction fails, because a transaction must not stay open across a network round trip. A Cloudinary deletion runs the other way on purpose — the save commits first and the removed asset is destroyed afterwards with the failure logged, because an orphaned asset is a documented gap whereas a failed save would leave the seller with no next step. Stock is decremented inside the `markOrderPaid` transaction, conditionally, with `CHECK (stock >= 0)` as the database backstop.

## Module map

Read-side and infrastructure modules, with the exports each one publishes. Only the exports below exist in the tree; a domain's write side is described after the table.

| Module | Location | Key exports |
|--------|----------|-------------|
| Configuration | `src/lib/env.ts` | `env` — the zod-validated environment; the single reader of `process.env`, which fails at import naming the missing variable |
| Database client | `src/lib/prisma.ts` | `prisma` — the single cached client |
| Stripe client | `src/lib/stripe.ts` | `stripe`, `StripeClient` — the configured client and the injectable port the domain services accept |
| Cloudinary client | `src/lib/cloudinary.ts` | `signImageUpload`, `destroyShopImage`, `buildImageUrl` |
| Domain errors | `src/lib/errors.ts` | `DomainError`, `StockConflictError`, `OwnershipError`, `PaymentError`, `UploadValidationError` |
| Money boundary | `src/lib/money.ts` | `parsePriceToCents`, `formatCents` |
| Display formatting | `src/lib/format.ts` | `formatDate`, `formatDateTime`, `formatDayLabel`, `formatBpsAsPercent` |
| Class helper | `src/lib/cn.ts` | `cn` |
| Constants | `src/lib/constants.ts` | `SHIPPING_SPEEDS`, `shippingSpeedRank`, `SEARCH_PAGE_SIZE`, `MAX_PRODUCT_IMAGES`, `MAX_UPLOAD_BYTES`, `ALLOWED_IMAGE_FORMATS`, `MIN_CART_QUANTITY`, `CARRIERS`, `CART_COOKIE_NAME` |
| Guest cart cookie | `src/lib/cart-cookie.ts` | `readGuestCartId`, `writeGuestCartId`, `clearGuestCartId`, `getOrCreateGuestCartId` |
| Validation contracts | `src/lib/validations/{auth,shop,product,cart,checkout,review,admin,search}.ts` | One zod contract per action input — `registerSchema`, `createShopSchema`, `productFormSchema`, `addToCartSchema`, `checkoutSchema`, `reviewSchema`, `platformFeeSchema`, `parseSearchParams` and their siblings |
| Sign-in configuration | `src/server/auth/auth-options.ts` | `authOptions` |
| Session and registration | `src/server/auth/session.ts` | `getCurrentUser`, `registerAction` |
| Guards | `src/server/auth/guards.ts` | `requireUser`, `requireSeller`, `requireAdmin`, `requireShopOwnership`, `requireOrderOwnership` |
| Pricing | `src/server/pricing/calculate.ts` | `computeShopTotals`, `computeOrderTotals` |
| Commission setting | `src/server/pricing/settings.ts` | `getPlatformFeeBps`, `updatePlatformFeeBps`, `PLATFORM_FEE_KEY`, `DEFAULT_PLATFORM_FEE_BPS`, `MIN_PLATFORM_FEE_BPS`, `MAX_PLATFORM_FEE_BPS` |
| Shops — reads | `src/server/shops/queries.ts` | `getShopBySlug`, `getShopForOwner`, `listShippingRates`, `getShippingRate`, `getShopCapabilities` |
| Shops — writes | `src/server/shops/service.ts` | `createShop`, `updateShopSettings`, `upsertShippingRate`, `archiveShippingRate` |
| Products — reads | `src/server/products/queries.ts` | `getProductBySlug`, `listShopProducts`, `getShopProduct`, `listHomeCategories`, `listRecentProducts`, `listVariantsByIds`, `getProductStatus` |
| Products — writes | `src/server/products/service.ts` | `saveProduct`, `setProductStatus` |
| Variants | `src/server/products/variants.ts` | `buildVariants`, `canonicalOptionKey`, `VariantMatrixError` |
| Cart | `src/server/cart/queries.ts` | `getCart`, `getCartByOwner`, `resolveViewer` |
| Wishlist | `src/server/wishlist/queries.ts` | `listWishlist`, `isProductSaved` |
| Orders — reads | `src/server/orders/queries.ts` | `listBuyerOrders`, `getBuyerOrder`, `listShopOrders`, `getShopOrder`, `getShopOrderForBuyer`, `getOrderItemForBuyer` |
| Order timeline | `src/server/orders/events.ts` | `appendEvent` |
| Refunds | `src/server/payments/refunds.ts` | `refundShopOrder`, `refundOrderForStockConflict` |
| Reviews | `src/server/reviews/queries.ts` | `listProductReviews`, `getReviewedOrderItemIds` |
| Administration | `src/server/admin/users.ts` | `listUsers`, `setUserSuspended`, `setUserRole`, `setUserSuspendedAction`, `setUserRoleAction` |
| Analytics | `src/server/analytics/shop-metrics.ts` | `getShopMetrics`, `getDailyRevenue`, `toDailyRevenueSeries` |
| Search | `src/server/search/search-products.ts` | `searchProducts` |
| Uploads | `src/server/uploads/sign.ts` | `createUploadSignature` |

**Write paths.** Each domain places its mutations beside its reads, as modules of the same domain: the shop, shipping-rate, product, cart, wishlist and review actions beside the query modules those domains already carry; checkout and fulfilment under `src/server/orders`; the Stripe webhook, transfer creation and transfer reversal under `src/server/payments`; Connect onboarding under `src/server/connect`; the dispute service and its actions under `src/server/disputes`; and the admin settings writer under `src/server/admin`. The table above quotes exports only for the modules the tree carries, so a domain named here without an export list is the domain layout that its write modules live in, not a file path to cite. Every write module keeps the same shape: parse the input with a schema from `src/lib/validations`, resolve a guard from `src/server/auth/guards.ts`, then delegate to a service that owns the transaction and the state transitions.

## Permission defaults

The product request does not state who may read a buyer's shipping address, whether a seller may see another shop's sales, what an administrator may write, or whether a suspended account keeps access to its existing orders. These are the defaults the code implements, recorded here in one place so a later policy change has one place to change.

| Default | How the code enforces it |
|---------|--------------------------|
| A seller reads the shipping details of its own `ShopOrder` rows only and never the parent `Order` row, so it cannot see what else the buyer bought | The delivery address and shipping method are snapshotted onto `ShopOrder` at order creation; `listShopOrders` and `getShopOrder` filter on `shopId` and never join `Order` (`src/server/orders/queries.ts`) |
| A seller's analytics and every other seller query are scoped by `shopId = session.shopId` | `requireSeller` resolves the shop from `Shop.ownerId`; `requireShopOwnership` re-asserts it for an explicitly named shop; analytics, product, shipping-rate and order queries take the shop id as their filter (`src/server/analytics/shop-metrics.ts`, `src/server/products/queries.ts`, `src/server/shops/queries.ts`) |
| An administrator's writes are exactly four actions: suspend a user, change a user's role, set the platform commission, resolve a dispute | `setUserSuspendedAction` and `setUserRoleAction` in `src/server/admin/users.ts`; `updatePlatformFeeBps` in `src/server/pricing/settings.ts` for the commission; dispute resolution for the fourth |
| An administrator has no independent power to open or cancel an order the buyer has not disputed | The admin module mutates only `User` rows and the commission setting; a refund of an order reaches the system only through a dispute the buyer opened or a chargeback Stripe reported |
| A suspended account is refused at the next guard call on every authenticated surface, while its existing orders remain visible to the counterparties so fulfilment and disputes can still complete | Every guard calls `resolveActiveUser`, which re-reads `User.suspendedAt` and redirects a suspended or deleted account to `/login`; order queries scope by the counterparty's id and do not join `User`, so the buyer still sees the order and the seller still sees the shop order |
| Ownership predicates live inside the Prisma `where`, never applied after the query | `requireShopOwnership` and `requireOrderOwnership` use `findFirst({ where: { id, ownerId } })` and `findFirst({ where: { id, buyerId } })`; the query modules put `shopId` and `buyerId` in the `where` clause, so another owner's row is never read from the database |
| A role read from the JWT is never trusted for authorization | Guards re-read the `User` row on every call and decide on its current `role` and `suspendedAt`; middleware sets no `authorized` callback and reads no role claim, so a promoted or demoted role takes effect immediately |

## State machines

Every transition is a status-guarded update: `updateMany({ where: { id, status: expectedStatus }, data: … })`, whose zero count means "already advanced" and is treated as a no-op rather than an error. A duplicated webhook, a double-clicked button or a stale browser tab therefore cannot move a record backwards or apply a transition twice.

### Order

| From → To | Trigger | Record left |
|-----------|---------|-------------|
| `AWAITING_PAYMENT → PAID` | Payment success, from the Stripe webhook or the success page's server-side PaymentIntent check — one idempotent path for both | `status`, `placedAt` |
| `AWAITING_PAYMENT → CANCELLED` | Abandoned checkout that was never charged | `status` |
| `PAID → PARTIALLY_REFUNDED` | A dispute resolved as refunded for one shop order of a multi-shop order | `status` |
| `PAID → REFUNDED` | Every shop order refunded, or the stock-conflict path, which applies `PAID` then `REFUNDED` inside one transaction so the transition set stays closed | `status` |
| `PARTIALLY_REFUNDED → REFUNDED` | The remaining shop orders refunded | `status` |

### ShopOrder

| From → To | Trigger | Record left |
|-----------|---------|-------------|
| `PENDING → SHIPPED` | The owning seller marks the shop order shipped; the seller's Stripe transfer is created on this transition and stays pending with `lastTransferError` if it fails | `ShopOrderEvent`, `shippedAt`, `trackingCarrier`, `trackingNumber` |
| `SHIPPED → DELIVERED` | The owning seller marks it delivered, which unlocks reviews for its items | `ShopOrderEvent`, `deliveredAt` |
| `PENDING → CANCELLED` | The stock-conflict path, or a pre-shipment refund while no transfer exists | `ShopOrderEvent`, `cancelledReason` |
| `PENDING → REFUNDED`, `SHIPPED → REFUNDED`, `DELIVERED → REFUNDED` | An administrator resolves a dispute as refunded | `ShopOrderEvent`; a `Refund` row and the dispute's resolution fields |

### SellerTransfer

| From → To | Trigger | Record left |
|-----------|---------|-------------|
| `PENDING → TRANSFERRED` | The ship action's transfer call, or a retry of it, succeeds | `stripeTransferId`, `transferredAt` |
| `PENDING → CANCELLED` | The shop order was refunded or cancelled before shipment, so no Stripe transfer exists to reverse | `status` |
| `TRANSFERRED → REVERSED` | The refund path's transfer reversal succeeds | `reversedAt` |
| `TRANSFERRED → REVERSAL_FAILED` | The reversal was refused, for example because the seller has no available balance | `lastTransferError` |
| `REVERSAL_FAILED → REVERSED` | A retry of the reversal succeeds | `reversedAt` |

### Dispute

| From → To | Trigger | Record left |
|-----------|---------|-------------|
| `OPEN → REFUNDED` | An administrator resolves the dispute as refunded; the Stripe refund is made first under idempotency key `refund_<disputeId>` | `resolutionNote`, `resolvedById`, `resolvedAt`, a `ShopOrderEvent`, a `Refund` row |
| `OPEN → REJECTED` | An administrator resolves the dispute without moving money | `resolutionNote`, `resolvedById`, `resolvedAt`, a `ShopOrderEvent` |

### Product

| From → To | Trigger | Record left |
|-----------|---------|-------------|
| `DRAFT → ACTIVE` | The shop owner publishes, which requires at least one image, at least one variant, an assigned active shipping rate and `Shop.stripeChargesEnabled` | `status`, `publishedAt` |
| `ACTIVE → ARCHIVED` | The shop owner archives a listing | `status` |
| `ARCHIVED → ACTIVE` | The shop owner republishes, subject to the same publish rules | `status`, `publishedAt` |
| `DRAFT → ARCHIVED` | The shop owner archives a draft | `status` |

## Money ownership

Every monetary value is an integer count of cents in one currency, USD, and no floating-point value enters a money path. Sellers type decimal dollar amounts in the form; `parsePriceToCents` in `src/lib/money.ts` converts the string once at the boundary using integer arithmetic, and `formatCents` renders cents for display without ever rounding. Every derived amount is computed only by `computeShopTotals` and `computeOrderTotals` in `src/server/pricing/calculate.ts`, which owns the arithmetic and the single half-up rounding step:

| Amount | Formula | Stored on |
|--------|---------|-----------|
| `lineTotalCents` | `unitPriceCents × quantity` | `OrderItem` |
| `ShopOrder.subtotalCents` | the sum of its `lineTotalCents` | `ShopOrder` |
| `ShopOrder.shippingCents` | the chosen rate's flat `priceCents`, charged once per shop order | `ShopOrder` |
| `ShopOrder.platformFeeCents` | `Math.round(subtotalCents × platformFeeBps / 10000)` — half-up, once per shop order | `ShopOrder` |
| `ShopOrder.transferAmountCents` | `subtotalCents + shippingCents − platformFeeCents` | `ShopOrder` |
| `Order.totalCents` | the sum of every `ShopOrder` subtotal plus every `ShopOrder` shipping | `Order` |

The commission excludes shipping, and it is snapshotted onto each `ShopOrder` as `platformFeeBps` and `platformFeeCents`, so a later change to the commission setting prices new orders and never rewrites what an existing order earned. Persisted figures are read, never recomputed: the webhook, the seller dashboard, the payout list and the refund path all read the columns the pricing module wrote. Totals are tax-exclusive — no sales tax, VAT or GST is computed, so `Order.totalCents` is exactly the amount the buyer is charged, which is also the amount passed to Stripe as the PaymentIntent amount.

## Search and indexes

`searchProducts` in `src/server/search/search-products.ts` is the only place search predicates are defined. It composes one typed `Prisma.ProductWhereInput` — no raw SQL and no post-filtering in JavaScript — applies `status: 'ACTIVE'` unconditionally so a draft or archived listing can never surface, and returns one page of results with the total and page count:

- **Free text.** The term is matched with a case-insensitive `contains` (PostgreSQL `ILIKE`) over `Product.title` and `Product.description` only. Shop names and category names are not searched: a category is a discrete filter and a shop is reachable from its storefront.
- **Category.** Matched by slug through the `category` relation.
- **Price.** Both bounds are inclusive on `priceCents`, and an inverted range simply matches nothing.
- **Rating.** `averageRating >= minRating`. Because SQL comparison with `NULL` is not true, a never-reviewed product (`averageRating: null`) is excluded rather than treated as clearing the threshold.
- **Shipping speed.** "At or faster than the requested speed", using the `STANDARD → EXPRESS → PRIORITY` order: `STANDARD` matches every speed, `EXPRESS` matches `EXPRESS` and `PRIORITY`, `PRIORITY` matches `PRIORITY` only, and an archived rate satisfies nothing.
- **Location.** A case-insensitive `contains` over `Shop.locationCity`, `Shop.locationRegion` and `Shop.locationCountry`.
- **Paging and sort.** 24 results per page (`SEARCH_PAGE_SIZE`), sorted `newest` (`publishedAt` descending, nulls last), `price_asc`, `price_desc` or `rating_desc` (`averageRating` descending, nulls last, then `ratingCount`), with the unique `id` ending every ordering so offset pagination cannot duplicate or skip rows on a tie.

### Trigram index set: recorded deviation

The schema (`prisma/schema.prisma`) and the initial migration (`prisma/migrations/20261228000000_init/migration.sql`) define **five** `pg_trgm` GIN indexes over `gin_trgm_ops`. The original design described **two** — the `Product.title` / `Product.description` pair. The set the code carries is:

| Index | Column | Serves |
|-------|--------|--------|
| `Product_title_idx` | `Product.title` | the free-text term |
| `Product_description_idx` | `Product.description` | the free-text term |
| `Shop_locationCity_idx` | `Shop.locationCity` | the location filter |
| `Shop_locationRegion_idx` | `Shop.locationRegion` | the location filter |
| `Shop_locationCountry_idx` | `Shop.locationCountry` | the location filter |

The three `Shop` indexes are the addition. The location filter compiles to `contains` with `mode: 'insensitive'`, which PostgreSQL executes as `ILIKE '%term%'` over those three address columns; no btree — neither on the raw column nor on `lower(column)` — can serve a leading-wildcard pattern, while a trigram GIN index can. The free-text term uses the two `Product` indexes for the same reason.

The five are kept, and the addition is recorded here rather than reverted:

- Removing the three `Shop` indexes would leave the location filter unindexed, so a location search would scan the `Shop` table.
- The schema and the migration already agree on all five, so the tree carries no drift today. Prisma Migrate compares `prisma/schema.prisma` with the migration history, which means an index declared in one and not the other is reported as drift; **`prisma/schema.prisma` and the initial migration must therefore always be changed together for this index set**, whether the change adds an index, drops one or replaces one.
- The schema's `Shop` model carries the comment that states the same reason next to the three declarations.

Two supporting facts about the migrations belong with the record:

- `CREATE EXTENSION IF NOT EXISTS pg_trgm;` is the first statement of the initial migration, ahead of the `CREATE INDEX … USING GIN (… gin_trgm_ops)` statements that depend on it.
- The two database constraints the Prisma schema language cannot express live in the follow-up migration `prisma/migrations/20261228000100_constraints/migration.sql`: `CHECK ("stock" >= 0)` as `ProductVariant_stock_check` on `ProductVariant`, and `CHECK ("rating" BETWEEN 1 AND 5)` as `Review_rating_check` on `Review`.

The `pg_trgm` extension and the `gin_trgm_ops` definitions are pinned by the schema-guarantee cases in `tests/integration/search-filters.test.ts` and `tests/integration/search-products.test.ts`, and every index in this set belongs in those assertions, so that a migration adding or dropping one fails the suite rather than passing unnoticed.
