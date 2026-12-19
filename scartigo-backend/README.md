# Scartigo Backend

One Node.js API and one PostgreSQL database for the whole Scartigo system:

```
 Scartigo mobile app (Expo) ──►  /v1/*  ─┐
                                          ├──►  scartigo-backend (Express)  ──►  PostgreSQL "scartigo"
 Admin dashboard (React)    ──►  /api/* ─┘            │
                                                      ├──► Google Gemini (Scart AI chat)
                                                      ├──► Stripe (card payments, production)
                                                      └──► Open Food Facts (barcodes the mart doesn't stock)
```

Anything staff change in the dashboard (products, prices, stock, offers, notifications, blocked customers,
maintenance mode) is what the app sees on its next request. Everything shoppers do in the app (sign-ups,
scans, searches, carts, orders, payments, chats) appears in the dashboard straight away, because both
sides read and write the same database.

The admin dashboard was built against `scartigo-admin/server` (a JSON-file database). This backend keeps
**exactly the same `/api` contract**, so the dashboard works unchanged. It replaces that server.

---

## Quick start (development)

Requirements: Node 20+ and PostgreSQL 14+ (16 recommended).

```bash
createdb scartigo
```

```bash
cd scartigo-backend
cp .env.example .env          # set DATABASE_URL; secrets are optional in development
npm install
npm run db:reset              # creates the schema and loads the catalogue + demo data
npm run dev                   # http://localhost:4000
```

`db:reset` prints the sign-in details it created:

| Who | Email | Password |
|---|---|---|
| Super admin | `admin@scartigo.com` | `SEED_ADMIN_PASSWORD`, or a random one printed once (must be changed at first sign-in) |
| Demo staff (one per role) | `manager@`, `inventory@`, `support@`, `analyst@scartigo.com` … | printed by the seed |
| Demo shopper (development only) | `demo@scartigo.app` | `Scartigo@2026` |

**Admin dashboard:** in another terminal

```bash
cd scartigo-admin/client
npm install
npm run dev                   # http://localhost:5173 — its proxy already points at port 4000
```

**Mobile app:** set the API address, then start Expo:

```bash
cd Frontend
echo "EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:4000/v1" > .env
npx expo start
```

Use your computer's LAN IP for a real phone (it must be on the same Wi-Fi), `http://10.0.2.2:4000/v1` for the
Android emulator, or `http://localhost:4000/v1` for the iOS simulator / web.

Tests (they create and drop a separate `scartigo_test` database):

```bash
createdb scartigo_test
```

```bash
npm test
```

---

## Production

```bash
cd scartigo-backend
cp .env.example .env          # fill in every secret, POSTGRES_PASSWORD, GEMINI_API_KEY, Stripe keys
docker compose up -d --build  # PostgreSQL + API + the built admin dashboard on one origin
```

* The API refuses to start in production without `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_JWT_SECRET`
  and `ENCRYPTION_KEY`, and refuses the sandbox payment provider unless `ALLOW_SANDBOX_PAYMENTS=true` (staging).
* Put it behind HTTPS (nginx, a load balancer, or a PaaS) and set `TRUST_PROXY=1`.
* Set `SEED_DEMO=false` for a real launch so only the catalogue and the first admin are created.
* Live card payments: see "Stripe (live card payments)" below.
* Build the app with `EXPO_PUBLIC_API_URL=https://<your-domain>/v1`.
* Without Docker: `npm ci --omit=dev && NODE_ENV=production node src/index.js` (migrations run on start).

---

## Project layout

```
db/migrations/001_schema.sql   the whole schema (tables, indexes, triggers, full-text search)
db/seed-data/products.json     1,737 real products (see "Catalogue data" below)
scripts/build_catalog.py       how products.json was built from the Open Food Facts exports
src/
  app.js                       Express app: security headers, CORS, the two API surfaces
  index.js                     start-up: migrate, first-run seed, background jobs, graceful shutdown
  config.js                    all settings, read from the environment
  db/                          pool + transactions, migration runner, seeder
  middleware/                  staff auth + RBAC + CSRF, customer auth, errors, rate limits, maintenance
  rbac/permissions.js          roles and permissions (same as the dashboard's)
  routes/admin/                /api — dashboard (auth, catalog, operations, insights, staff)
  routes/mobile/               /v1  — app (auth, shop, orders/payments/chat)
  services/                    orders, payments (sandbox, Stripe), recommender, chatbot, barcode lookup, mail
  jobs/                        recommendation refresh, clean-up (expired sessions, abandoned orders)
test/                          end-to-end tests: app + dashboard against one database
```

---

## Database

PostgreSQL, one schema shared by both clients. Main tables:

| Area | Tables |
|---|---|
| Staff | `staff_users`, `staff_sessions`, `audit_log` |
| Shoppers | `customers`, `customer_sessions`, `password_resets` |
| Catalogue | `categories`, `products` (with full-text `search_vector` + trigram indexes), `product_reviews`, `offers`, `stock_movements` |
| Sales | `orders` (`SC-10000…`), `order_items` (price snapshot), `payments`, `payment_webhook_events` |
| Shopper activity | `cart_items`, `wishlist_items`, `scans`, `interaction_events` |
| AI | `product_similarity`, `product_stats`, `ai_chats`, `ai_messages`, `ai_config` |
| Store | `notifications`, `notification_reads`, `store_settings` |

Built for growth: UUID keys, foreign keys with sensible `ON DELETE` rules, check constraints, indexes on
every list/filter/sort the dashboard and app use, server-side pagination everywhere, and numeric money
columns. The demo seed alone loads ~650 shoppers, ~7,000 orders, ~26,000 order lines, ~100,000 behaviour
events and ~35,000 scans, and every page stays fast.

Schema changes: add `db/migrations/002_*.sql`; migrations run in order on start, once each, under a lock.

---

## Security

**Staff (dashboard)**
* bcrypt (cost 12) passwords with a strong-password policy; lockout after 5 failures for 15 minutes;
  identical error for unknown email / wrong password / locked account.
* 15-minute access JWT (`iss`/`aud` pinned) + 7-day refresh token in an `httpOnly`, `SameSite=Strict`,
  `Secure` cookie scoped to `/api/auth`. Refresh tokens rotate on every use; reusing an old one revokes
  every session of that user. Each request re-checks the session and account status in the database.
* CSRF: cookie endpoints require the `X-Requested-With` header and a matching `Origin`.
* Optional / enforceable TOTP 2FA; secrets encrypted with AES-256-GCM.
* Role-based access control on every route (Super Admin, Admin, Store Manager, Inventory Clerk,
  Support Agent, Analyst). Staff can't change their own role or remove the last super admin.
* Audit log of every change and sign-in.

**Shoppers (app)**
* Separate JWT secret and audience, so a shopper token can never call the admin API (and vice versa).
* Rotating refresh tokens (stored hashed); app keeps them in the device Keychain/Keystore (`expo-secure-store`).
* Blocking a customer in the dashboard signs them out of the app immediately.
* Password reset with a 6-digit code (hashed, 15 minutes, 5 attempts) and no account enumeration.
* Account deletion anonymises personal data while keeping order records for accounting.

**Payments**
* The server re-prices every order from the database (product discounts + live offers), checks stock
  under row locks, and refuses if the total the shopper saw has changed (`409 PRICE_CHANGED`).
* `Idempotency-Key` is required on checkout: a retried request returns the same order and never charges twice.
* No card numbers or CVVs are ever stored or accepted. Only cardholder name, last 4 digits and expiry are
  recorded. In production, cards are charged through Stripe PaymentIntents; payment state changes come
  from signature-verified webhooks with replay protection, and amounts are cross-checked.
* Refunds go back through the original gateway before an order is marked refunded.
* Points can only be earned from server-confirmed payments; client-sent "purchase" events are ignored.

**Everywhere**
* Strict input validation (zod, unknown fields rejected), parameterised SQL only, whitelisted sort columns.
* Helmet security headers, strict CSP, `no-store` on API responses, small JSON body limits.
* Rate limits on sign-in, sign-up, reset, scanning, chat and checkout.
* Errors never leak stack traces or SQL; 5xx details only go to the server log.
* Maintenance mode (dashboard → Settings) pauses the app API while staff keep working.

---

## AI recommendations

`src/services/recommender.js`, refreshed every `RECS_REFRESH_MINUTES` (and on start):

1. **Behaviour signals** from the app: views, searches, category browsing, scans, add-to-cart, wishlist,
   and purchases (recorded by the server at checkout). Each has a weight and decays with a 14-day half-life.
2. **Item-to-item similarity** = 60% collaborative filtering (cosine similarity of which shoppers bought
   products together) + 40% content similarity (brand, ingredients, name words, price band).
3. **Popularity and trending** per product (sales, scans, views; recent activity boosted).
4. For a shopper: products similar to what they engaged with, plus their favourite categories and trending
   items, excluding what they just bought, then diversified so one brand/category doesn't dominate.
   New shoppers get popular and trending products until they have history.

Endpoints: `GET /v1/recommendations` (for you), `GET /v1/products/:id/similar`,
`GET /v1/recommendations/cart?ids=` (frequently bought together), `GET /v1/products/popular`.

## Scart AI chat (Gemini)

`POST /v1/chat` → `src/services/chatbot.js`. The server finds the relevant facts in the database first
(the product being viewed with ingredients, allergens and nutrition, cheaper alternatives, live deals,
the shopper's receipt, search matches, personal picks) and gives them to Gemini with strict instructions
to answer only from those facts. Gemini returns structured JSON (`reply`, `suggestedActions`, `productIds`).
Staff control it from the dashboard's Scart AI page (on/off, tone, blocked topics), and every conversation
is listed there. Without `GEMINI_API_KEY` (or if Gemini is down) the assistant still answers from the
catalogue. The key is only ever on the server.

## Barcode scanner

The app's camera reads EAN-13, EAN-8, UPC-A/E, ITF-14, Code 128/39 and QR codes and sends the value to
`POST /v1/scan`. The server normalises it (UPC-A ↔ EAN-13, GTIN-14, leading zeros, check digit, QR links
such as `scartigo://product/<id>` or an Open Food Facts URL), finds the product, and records the scan for
the dashboard's Scan analytics. A code the mart doesn't stock is looked up on Open Food Facts so the app can
say *"Nestlé Milkpak isn't sold here yet"*, and it shows up in the dashboard under "Barcodes not in inventory"
so staff know what shoppers are looking for. Every product in the catalogue has its real barcode, so scanning
the actual packet in a shop works.

## Stripe (live card payments)

The app uses Stripe's React Native SDK (`@stripe/stripe-react-native`). When the server runs with
`PAYMENT_PROVIDER=stripe`, the Payment screen shows Stripe's secure card field instead of the plain inputs.
Card details go from that field straight to Stripe; Scartigo only receives a PaymentMethod id (`pm_...`),
the card brand and the last 4 digits.

Flow: the app tokenises the card → `POST /v1/checkout` with `stripePaymentMethodId` → the server re-prices
the order, reserves stock and confirms a PaymentIntent for the server's total → if the bank asks for
3-D Secure the server answers `202` with a `clientSecret`, the app runs the challenge (`handleNextAction`)
and calls `POST /v1/payments/:orderId/confirm` → the server reads the PaymentIntent from Stripe, checks the
amount and currency against the order, and marks it paid. The webhook does the same independently, so an
order is completed even if the app is closed mid-payment.

Safety nets: a retried checkout returns the same order (and the same 3-D Secure challenge); orders not paid
within 30 minutes have their PaymentIntent cancelled and stock released; money captured for an order that
was already cancelled is refunded automatically; a webhook that fails to process is retried by Stripe.

Setup:

1. Your Stripe account must be in a country Stripe supports (Stripe doesn't onboard Pakistan-based
   businesses directly). Orders are charged in PKR (`pkr`).
2. In `.env`: `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY=sk_...` (or a restricted `rk_...` key with
   PaymentIntents write, PaymentMethods read and Refunds write), `STRIPE_PUBLISHABLE_KEY=pk_...` and
   `STRIPE_WEBHOOK_SECRET=whsec_...`. Test and live keys can't be mixed; the server refuses to start if they are.
3. Add a webhook endpoint `https://<your-domain>/v1/payments/webhook/stripe` with the events
   `payment_intent.succeeded`, `payment_intent.payment_failed` and `payment_intent.canceled`.
   For local testing: `stripe listen --forward-to localhost:4000/v1/payments/webhook/stripe`.
4. App: Stripe works in Expo Go and in development/production builds on iOS and Android
   (`app.json` already has the Stripe config plugin and the `scartigo://` return URL). The web build
   can't take card payments. Test cards: `4242 4242 4242 4242` (succeeds), `4000 0025 0000 3155`
   (3-D Secure), `4000 0000 0000 9995` (declined), any future expiry and any CVC.

## Catalogue data

`db/seed-data/products.json` holds 1,737 real products (Pakistani brands first, then widely sold imported
items) from **Open Food Facts**, **Open Beauty Facts** and **Open Products Facts**: real names, brands,
barcodes, ingredients, allergens, labels, Nutri-Score, nutrition values and product photos
(`images.openfoodfacts.org`). The data is © Open Food Facts contributors under the
[Open Database License](https://opendatacommons.org/licenses/odbl/1-0/); photos under CC BY-SA.
Keep this attribution if you publish the catalogue.

Those databases have no prices or stock, so **prices, discounts and stock levels are estimates** (by
product type and pack size) — set your real prices in the dashboard. Rebuild the file with
`python3 scripts/build_catalog.py <folder with the filtered exports> db/seed-data/products.json`.

---

## API reference

All responses are JSON; errors are `{ "error": "message", "code"?: "CODE", "details"?: [...] }`.

### Mobile app — `/v1`

| | Endpoint | Auth |
|---|---|---|
| Account | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout` | – |
| | `POST /auth/forgot-password`, `POST /auth/reset-password` | – |
| | `GET /auth/me`, `PATCH /auth/me`, `POST /auth/me/change-password`, `DELETE /auth/me` | shopper |
| Store | `GET /config`, `GET /categories` | – |
| Products | `GET /products?category=&page=&limit=&sort=`, `GET /products/search?q=&category=` | optional |
| | `GET /products/special-offers`, `GET /products/popular`, `GET /products/:id`, `GET /products/:id/similar` | – |
| | `GET /products/:id/reviews`, `POST /products/:id/reviews` (buyers only) | shopper for POST |
| Scanner | `POST /scan` `{code, type?}`, `GET /products/barcode/:code` | shopper / optional |
| Behaviour | `POST /events` `{events:[{type, productId?, category?, searchQuery?, timestamp?}]}` | shopper |
| Recommendations | `GET /recommendations?limit=&exclude=`, `GET /recommendations/cart?ids=` | optional |
| Cart & wishlist | `GET/PUT /cart`, `GET /wishlist`, `PUT/DELETE /wishlist/:productId` | shopper |
| Checkout | `POST /checkout/quote`, `POST /checkout` (header `Idempotency-Key`), `POST /payments/:orderId/confirm` | shopper |
| Orders | `GET /orders`, `GET /orders/:id` (`SC-12345` or id) | shopper |
| Notifications | `GET /notifications`, `POST /notifications/read-all`, `POST /notifications/:id/read` | shopper |
| Scart AI | `POST /chat` `{message, chatId?, productId?, orderId?}`, `POST /chat/:id/feedback` | shopper |
| Stripe | `POST /payments/webhook/stripe` | Stripe signature |

Shopper auth: `Authorization: Bearer <accessToken>`. A `401` with `code: "TOKEN_EXPIRED"` means: call
`/auth/refresh` with the refresh token and retry.

Sandbox (development) test cards — with `PAYMENT_PROVIDER=sandbox` only: any card works except last 4 digits `0002` (declined), `9995`
(insufficient funds), `0069` (expired) and `3220` (needs authentication).

### Admin dashboard — `/api`

Same contract as `scartigo-admin/server`: `auth/*` (login, 2FA, refresh, sessions, change password),
`products`, `categories`, `offers`, `inventory` (+ `adjust`, `movements`), `orders` (+ `status`, `refund`),
`customers`, `scans` (+ `summary`), `notifications`, `analytics/overview`, `analytics/payments`,
`reports/:type` (JSON or CSV), `ai/summary`, `ai/chats`, `ai/config`, `staff` (+ roles, reset password),
`audit`, `settings`.
