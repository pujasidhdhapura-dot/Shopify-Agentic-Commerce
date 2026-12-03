# Architecture

## Custom app vs. Shopify App Store app

This project is a **custom app** for a single development store. It is not
listed on the Shopify App Store.

|                                              | Custom app (this project)                             | App Store (public) app        |
| -------------------------------------------- | ----------------------------------------------------- | ----------------------------- |
| Installs on                                  | One store (or stores in one Plus org), and dev stores | Any merchant                  |
| Listing / review                             | None                                                  | App Store review required     |
| Billing                                      | None (no App Store billing configured)                | Managed pricing / Billing API |
| `AppDistribution` in `app/shopify.server.ts` | `SingleMerchant`                                      | `AppStore`                    |

The app is created and linked with Shopify CLI, so its configuration lives in
`shopify.app.toml`. While you test on a development store you can install it
with `shopify app dev` without choosing a distribution method. If you later
install it on a non-development store, select **Custom distribution** in the
Dev Dashboard. Shopify's docs note that the distribution choice can't be
changed afterwards. See
[Select a distribution method](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method).

## React Router frontend vs. backend services

```
Storefront (shopper's browser)                 App server (Node, React Router)
──────────────────────────────                 ─────────────────────────────────────────
App embed "Shopping assistant"
  extensions/agent-chat (vanilla JS)
  ├─ POST /apps/agent/chat ──Shopify app proxy (signs request)──▶ routes/proxy.chat.ts
  ├─ POST /apps/agent/cart ──Shopify app proxy (signs request)──▶ routes/proxy.cart.ts
  └─ POST /apps/agent/checkout ──app proxy (signs request)──▶ routes/proxy.checkout.ts
                                                  └─ authenticate.public.appProxy
Shopify admin iframe                                    │
  app._index.tsx → ChatPanel                            │
  ├─ POST /api/chat (App Bridge session token) ─▶ routes/api.chat.ts
  ├─ POST /api/cart (App Bridge session token) ─▶ routes/api.cart.ts
  └─ POST /api/checkout (App Bridge session token) ─▶ routes/api.checkout.ts
                                                  └─ authenticate.admin
                                                        ▼
                                   lib/chat-handler.server.ts    lib/cart-handler.server.ts,
                                     ├─ zod validation, rate limit  lib/checkout-handler.server.ts
                                     │                              (buttons and forms: no LLM)
                                     └─ lib/agent-orchestrator.server.ts      │
                                           ├─ lib/llm.server.ts ──▶ OpenAI-compatible LLM (optional)
                                           └─ services/catalog, ask, cart, checkout ◀──┘
                                                 └─ services/ucp-client.server.ts
                                                       └─▶ https://{shop}/api/ucp/mcp

Shopper presses Checkout ──▶ checkout step (email, address, shipping, discount)
  ──▶ /apps/agent/checkout ──▶ create_checkout {cart_id} + update_checkout
  ──▶ review (totals + store's checkout_summary) ──▶ "Pay on secure checkout"
  ──▶ continue_url (https://{shop}/cart/c/…) ──▶ Shopify checkout, where the shopper pays
"Take me to checkout" in chat ──▶ cart continue_url directly

Shopify (UCP negotiation) ──GET──▶ routes/api.ucp.agent-profile.ts
Shopify ──webhook──▶ routes/api.webhooks.orders.ts (HMAC-verified, not subscribed)
```

- **Frontend**: `app/routes/app*.tsx` and `app/components/`. These render in the
  browser and must never import `*.server.ts` modules or read secrets.
- **Backend**: `*.server.ts` files. React Router keeps them out of the client
  bundle. All credentials, UCP calls and logging happen here.
- **Resource routes** (`api.*.ts`): JSON endpoints with no UI.

| Path                                            | File                              | Behaviour                                                         |
| ----------------------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `POST /api/chat`                                | `routes/api.chat.ts`              | Admin test panel; `authenticate.admin`; agent reply + products    |
| `POST /apps/agent/chat` → `POST /proxy/chat`    | `routes/proxy.chat.ts`            | Storefront widget; `authenticate.public.appProxy`; same handler   |
| `POST /api/cart`                                | `routes/api.cart.ts`              | Admin panel cart buttons; `authenticate.admin`                    |
| `POST /apps/agent/cart` → `POST /proxy/cart`    | `routes/proxy.cart.ts`            | Storefront cart buttons; `authenticate.public.appProxy`           |
| `POST /api/checkout`                            | `routes/api.checkout.ts`          | Admin panel checkout step; `authenticate.admin`                   |
| `POST /apps/agent/checkout` → `/proxy/checkout` | `routes/proxy.checkout.ts`        | Storefront checkout step; `authenticate.public.appProxy`          |
| `GET /api/ucp/agent-profile`                    | `routes/api.ucp.agent-profile.ts` | Public UCP 2026-08-25 agent profile                               |
| `POST /api/webhooks/orders`                     | `routes/api.webhooks.orders.ts`   | HMAC-verified via `authenticate.webhook`, then 200, no processing |

Chat request: `{ message, sessionId?, history?, cartId? }`. App proxies strip
cookies, so the widget keeps the anonymous session ID, the last 10 messages
and the cart in `sessionStorage` and sends them each time. Reply:
`{ status: "ok", mode: "llm" | "search_only", message, products, sessionId, cart? }`.
`cart` is present only when the turn read or changed the cart (`null` means
it expired). `checkoutUrl` is present when the shopper asked to check out: the
storefront widget navigates there (the admin panel shows a link). It is always
the cart's verified checkout link, never a URL written by the model.

Cart request: `{ action: "get", cartId }`, `{ action: "add", cartId?, variantId, quantity? }`
or `{ action: "update", cartId, lineId, quantity }` (0 removes). Reply:
`{ status: "ok", cart }` with lines, totals, store warnings and a
`checkoutUrl`. An expired cart returns 404 `cart_not_found`.

Checkout request: `{ cartId, checkoutId?, details: { email, lastName, address1, city, country, phone?, firstName?, address2?, region?, postalCode? }, discountCode?, shipping?: [{ groupId, optionId }] }`.
Reply: `{ status: "ok", checkout, checkoutId }`. `checkout` has `status`,
`totals` (the store's labels), `discountCodes`, `appliedDiscounts`,
`shippingGroups`, `errors`, `warnings`, `summary` (must be shown) and
`checkoutUrl`, and no IDs or shopper details. The first step creates the
checkout (`create_checkout` + `update_checkout`); the browser keeps
`checkoutId` in memory for the step, so later steps only call
`get_cart` + `update_checkout`. Errors: 404 `cart_not_found`, 422
`cart_empty` / `checkout_error`, 429, 503 (with the store's `Retry-After`).

After a 429 the UCP client remembers the store's `Retry-After` per shop and
MCP server (checkout, cart, catalog), and per buyer on the Token tier, and
fails calls in that window without
reaching the store; Shopify Support confirmed that retrying during the wait
makes it longer.

## UCP / MCP integration

- **Endpoint:** the store's own `https://{shop}/api/ucp/mcp` (Storefront
  Catalog MCP + Ask MCP). Recommended by Shopify Support for a single-store
  assistant embedded in the merchant's theme. Shop MCP isn't used: dev stores
  aren't in Shopify Catalog.
- **Agent profile:** `app/lib/ucp-profile.server.ts`, served publicly. Its URL
  goes in `meta.ucp-agent.profile` on every call; Shopify intersects it with
  the store's `/.well-known/ucp` and exposes tools for the overlap.
- **Tier:** Token when `SHOPIFY_AGENT_CLIENT_ID`/`SECRET` are set and the
  request has a valid buyer IP: a bearer token from Dev Dashboard
  credentials plus `Shopify-Buyer-IP` on every call, for higher rate limits.
  Otherwise Anonymous (unsigned). Both allow catalog, cart, ask and
  create/get/update checkout. `complete_checkout` needs a purchase
  permission and orders need `read_global_api_orders`; neither is used. See
  docs/ucp-setup.md.
- **LLM:** optional, any OpenAI-compatible API. Tool results go back to the
  model as compact JSON, and the system prompt treats them as data, not
  instructions. At most 4 tool rounds and 3 calls per round.

See [ucp-setup.md](ucp-setup.md) for setup and verification.

## Security rules

1. **No raw card data.** The app never collects, stores, transmits or logs
   payment card data. Buyers pay on Shopify checkout. No payment SDKs (Stripe,
   PayPal, etc.) are installed.
2. **No secrets in client code.** Secrets are read only in `*.server.ts`. A
   build check confirms they are not in `build/client`.
3. **No secrets in logs.** `lib/logger.server.ts` redacts token, secret,
   password, API-key, authorization, cookie and buyer contact fields, and
   masks `Bearer …` strings. Routes log identifiers and sizes, never message
   text or webhook payloads.
4. **The buyer confirms on Shopify checkout.** The app prepares a checkout
   only when the shopper submits the checkout step, shows the store's totals
   and its `checkout_summary` message, and never completes a checkout: the
   shopper reviews and pays on the store's checkout page.
   `ENABLE_DIRECT_CHECKOUT` must stay `false`, and env validation rejects
   `true`.
5. **Verify every webhook.** All webhook routes use `authenticate.webhook`,
   which verifies the HMAC signature against the app's client secret.
6. **No buyer authentication yet.** The anonymous session ID carries no
   authority and must not be linked to buyer identity or payment data.
7. **Authenticate every chat request.** The admin route requires a valid
   session token; the storefront route requires a valid app proxy signature,
   and only then trusts the `shop` parameter. The same applies to the cart
   routes. No route changes store settings or products; the cart routes
   change only the shopper's own anonymous cart. All are rate limited per
   client.
8. **The cart ID stays out of the model and the logs.** It contains the
   cart's access key. The browser holds it, the server attaches it to UCP
   calls, and the model sees only item titles, variant IDs, quantities and
   totals. The checkout ID (also an access key) is handled the same way:
   kept in the browser's memory only for the checkout step, never stored,
   logged or shown to the model.
9. **Agent credentials and buyer IPs stay on the server.** The agent client
   secret and its bearer token live in `.env` and server memory only, never
   in theme or extension code, never logged. The buyer IP is sent only as
   `Shopify-Buyer-IP` to the store's UCP endpoint; it is never logged or
   stored (Token-tier rate-limit waits are keyed by a hash of it).
10. **Shopper details go only to the store.** The checkout step's email,
    name, phone and address are posted to the checkout endpoint and passed
    to the store's UCP checkout. They are never sent to the model, logged,
    saved in the database or kept in browser storage.
11. **Checkout links go only to the store.** A cart's or checkout's `continue_url` is shown
    only when it is https on the shop's own domain.
12. **Untrusted text stays text.** The widget renders replies with
    `textContent`, never `innerHTML`, and only links http(s) URLs.

## Planned phases

| Phase        | Scope                                                                                | Main files                                                                   |
| ------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1 (done)     | Foundation: app scaffold, env, logger, session, placeholder routes, tests, docs      | `lib/*`, `routes/api.*`                                                      |
| 2 (done)     | UCP client, agent profile, catalog search, Ask, LLM loop, app proxy, storefront chat | `ucp-client`, `catalog`, `ask`, `llm`, `proxy.chat`, `extensions/agent-chat` |
| 3 (done)     | Cart creation and updates (Cart MCP), add-to-cart buttons, checkout link hand-off    | `cart`, `checkout`, `cart-handler`, `proxy.cart`, `widget/agent-chat.js`     |
| 4 (done)     | Checkout step: details, shipping, discount, review; pay on Shopify checkout          | `checkout`, `checkout-handler`, `proxy.checkout`, `widget/agent-checkout.js` |
| 5            | Order tracking (UCP order status and order webhooks)                                 | `order.server.ts`, `api.webhooks.orders.ts`                                  |
| 6 (optional) | Direct checkout, only if the merchant supports it and it is explicitly enabled       | `checkout.server.ts`, env flag                                               |

### Before order webhooks can be subscribed (Phase 5)

Order webhook topics require the `read_orders` access scope. They also need
**protected customer data** access, which you request in the Dev Dashboard
(Apps → your app → Settings → Access requests → Protected customer data). After
that, add the subscription to `shopify.app.toml`, pointing `uri` at
`/api/webhooks/orders`. See
[Create a webhook subscription](https://shopify.dev/docs/apps/build/webhooks/get-started).
