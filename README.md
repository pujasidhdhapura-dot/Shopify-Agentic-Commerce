# Agentic Commerce Agent

A private **custom Shopify app** and agent backend for a development store: an
AI shopping assistant that lives on the storefront as a chat bubble. The
roadmap:

1. Search the dev store catalog.
2. Build and update a cart.
3. Create a checkout.
4. Hand the buyer to Shopify checkout to approve payment.
5. Track order status after purchase.

**Current status: Phase 4 done (steps 1–4).** Shoppers chat with the
assistant on the storefront; it searches the catalog, answers store questions
(shipping, returns) and builds a cart through the store's own UCP endpoint,
optionally driven by a free AI model. **Checkout** opens a checkout step in
the chat: the shopper enters their email and shipping address, picks a
shipping option, can apply a discount code, and reviews the store's totals
and purchase summary. **Pay on secure checkout** then opens the store's own
checkout page, where the shopper pays. Order tracking comes next. See
[What's implemented](#whats-implemented) and
[What's deferred](#whats-intentionally-deferred).

Built on Shopify's React Router app template (`@shopify/shopify-app-react-router`)
with Prisma and SQLite session storage.

## Custom app, not an App Store app

- Installed only on our own development store, never listed on the Shopify
  App Store.
- No App Store billing. `app/shopify.server.ts` uses
  `AppDistribution.SingleMerchant`.
- We never run `shopify app deploy` without an explicit decision to do so.

See [docs/architecture.md](docs/architecture.md#custom-app-vs-shopify-app-store-app)
for details.

## Prerequisites

| Tool                                                            | Version                                                 | Check             |
| --------------------------------------------------------------- | ------------------------------------------------------- | ----------------- |
| Node.js                                                         | ≥ 22.12 (`package.json` engines). UCP CLI needs ≥ 22.19 | `node -v`         |
| npm                                                             | bundled with Node                                       | `npm -v`          |
| Shopify CLI                                                     | 3.x                                                     | `shopify version` |
| UCP CLI (optional, for manual checks)                           | latest                                                  | `ucp --version`   |
| Shopify Partner / Dev Dashboard account and a development store |                                                         |                   |

Install the Shopify CLI if it's missing: `npm install -g @shopify/cli@latest`.

## Setup

```sh
git clone https://github.com/pujasidhdhapura-dot/Shopify-Agentic-Commerce.git
cd Shopify-Agentic-Commerce
git checkout agentic_commerce_development
npm install
cp .env.example .env        # optional (AI model settings); never commit .env
```

The app's `client_id` is already in `shopify.app.toml`. To link a different
Shopify app or organization, run `npm run config:link`.

## Run locally / connect to the dev store

```sh
npm run dev                 # = shopify app dev
```

What happens:

1. The CLI asks you to log in (browser) if needed. If you belong to more than
   one organization or store, it asks you to select your **development store**
   (or pass `--store my-dev-store.myshopify.com`).
2. It runs `prisma generate` and `prisma migrate deploy`, which creates
   `prisma/dev.sqlite`.
3. It starts a **Cloudflare tunnel** automatically and updates the app URLs in
   your dev store's app version.
4. It injects `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL` and
   `SCOPES`.
5. Press **`p`** in the terminal to open the app in the dev store admin, then
   approve the install.

Other options:

- `shopify app dev --tunnel-url https://<host>:<port>` uses your own running
  tunnel (e.g. ngrok).
- `shopify app dev --use-localhost` uses no tunnel. Webhooks won't work in
  this mode.

### Local development behind a firewall (ngrok)

Some networks block Cloudflare's quick tunnels. When that happens,
`npm run dev` fails with `Could not start Cloudflare tunnel: max retries
reached`. Use ngrok instead:

```sh
# Terminal 1: forward to an unprivileged local port
ngrok http 3000

# Terminal 2: tell the CLI to use that tunnel and listen on the same port
shopify app dev --tunnel-url https://<your-ngrok-domain>:3000
```

- The port in `--tunnel-url` is the **local** port the CLI listens on. It must
  match the port ngrok forwards to. Don't use `:80` or `:443`: ports below
  1024 need root and fail with `listen EACCES`.
- The ngrok free plan shows a "You are about to visit…" warning page the first
  time a browser opens the tunnel. Click **Visit Site** in the app frame. If it
  keeps reappearing, open the ngrok URL in a separate tab, click **Visit Site**
  there, then reload the admin. A paid ngrok plan removes the page.
- Never commit ngrok URLs. `shopify app dev` updates the app URLs for the dev
  session automatically.

## Scripts

| Command                | What it does                                           |
| ---------------------- | ------------------------------------------------------ |
| `npm run dev`          | Shopify dev server with tunnel                         |
| `npm run typecheck`    | React Router typegen + `tsc --noEmit`                  |
| `npm run lint`         | ESLint                                                 |
| `npm test`             | Vitest unit tests (no network)                         |
| `npm run build`        | Production build                                       |
| `npm run build:widget` | Minify `widget/agent-chat.js` into the theme extension |
| `npm run verify`       | typecheck → lint → test → widget check → build         |

## Try the agent

1. Start the app (`npm run dev`, or the ngrok variant above). After this
   phase's config changes, approve the updated scopes (`write_app_proxy`)
   when the admin asks.
2. **Admin test panel:** open the app in the admin and chat, e.g. "show me
   snowboards under 1000". The panel shows whether it ran in AI or
   search-only mode.
3. **Storefront:** Online Store → Themes → Customize → **App embeds** →
   turn on **Shopping assistant** → Save. Open the storefront (enter the
   store password) and use the chat bubble.
4. **Optional AI model:** set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` in
   `.env` (see [docs/ucp-setup.md](docs/ucp-setup.md#ai-model-free-options)),
   then restart `npm run dev`. Without them, the agent searches with the
   shopper's words as typed.
5. **Store answers:** add facts under Sales channels → Agentic → Sources →
   Knowledge Base so questions like "what's your return policy?" have
   answers.
6. **Cart:** press **Add to cart** on a product card (pick the option first
   if there are several), or ask "add 2 of those to my cart". The cart shows
   at the top of the chat with −/+/× controls and a **Checkout** button.
7. **Checkout:** press **Checkout**, fill in the email and address, and
   review shipping, discount and totals. **Pay on secure checkout** opens the
   store's checkout page. On the dev store, pay with Shopify's
   **Bogus Gateway** (Settings → Payments) so no real money moves. Typing
   "take me to checkout" in the chat still goes straight to the store's
   checkout page.

## What's implemented

Phase 4 (checkout step):

- `app/services/checkout.server.ts`: `prepareCheckout` creates the cart's
  checkout once (`create_checkout {cart_id}`), then only updates it, and sends the email, shipping address, discount code and
  shipping choice with `update_checkout` (full replacement). It returns the
  store's status, shipping options, totals, discounts, messages and the
  mandatory `checkout_summary`. `complete_checkout` is never called.
- `POST /api/checkout` (admin) and `POST /apps/agent/checkout` →
  `/proxy/checkout` (storefront), no AI involved. Rate limited to 20 steps
  per 5 minutes per client. The first step makes two checkout calls, later
  steps one (plus a cart read). The discount code can be entered with the
  details, and an unchanged code isn't re-sent. After a 429 the app waits
  for the store's `Retry-After` before calling Checkout MCP again (Shopify
  Support: retrying during the wait makes it longer; we saw 379 s grow to
  2,475 s).
- Token tier (optional): with `SHOPIFY_AGENT_CLIENT_ID` and
  `SHOPIFY_AGENT_CLIENT_SECRET` set, every store call sends a bearer token
  and the buyer's IP (`Shopify-Buyer-IP`) for higher rate limits; otherwise
  calls stay Anonymous. See docs/ucp-setup.md.
- Agent profile declares `dev.ucp.shopping.checkout` plus the fulfillment and
  discount extensions.
- Widget: `widget/agent-checkout.js`, loaded only when the shopper presses
  Checkout (each file stays under Theme Check's 10 KB). Admin panel:
  `app/components/CheckoutStep.tsx`.
- Personal data: the details go from the form to the store only. Never to
  the model, the logs, the database or browser storage.

Phase 3 (cart):

- `app/services/cart.server.ts`: `create_cart`, `get_cart`, `update_cart`
  (full replacement), `addToCart` (merges quantities, starts a new cart when
  the old one expired) and `setLineQuantity`. Store warnings (e.g. sold out)
  are passed to the shopper.
- `app/services/checkout.server.ts`: checkout hand-off. The cart's
  `continue_url` is only used when it's https on the shop's own domain.
- Agent tools `add_to_cart`, `update_cart_item`, `view_cart`,
  `go_to_checkout`. The browser keeps the cart ID; the server attaches it to
  tool calls and the model never sees it.
- "Take me to checkout": the storefront goes straight to the store's checkout.
  A message that only asks to check out skips the model (instant, no tokens);
  "add X and checkout" adds X first, then redirects.
- Rate-limit resilience: optional `LLM_FALLBACK_MODEL` is used at once when
  the main model returns 429; retries wait up to 10 s; tool definitions and
  search results sent to the model are kept compact.
- `POST /api/cart` (admin) and `POST /apps/agent/cart` → `/proxy/cart`
  (storefront): the "Add to cart" buttons and cart controls, no AI involved.
  Rate limited to 60 changes per 5 minutes per client.
- Widget source moved to `widget/agent-chat.js`; `npm run build:widget`
  writes the minified extension asset (Theme Check's 10 KB limit).

Phase 2:

- `app/services/ucp-client.server.ts`: JSON-RPC client for
  `https://{shop}/api/ucp/mcp`. Sends our agent profile on every call, uses
  timeouts, honours `Retry-After` once on 429, and maps failures to typed
  errors.
- `app/services/catalog.server.ts` / `ask.server.ts`: `search_catalog`,
  `get_product` and `ask_business`, mapped to the app's own types. Prices are
  converted from minor units (`app/lib/money.server.ts`).
- `app/lib/llm.server.ts`: provider-neutral OpenAI-compatible client
  (Gemini, Groq, Ollama…). Switching provider is a `.env` change.
- `app/lib/agent-orchestrator.server.ts`: bounded tool-calling loop
  (`search_products`, `get_product_details`, `ask_store`), with search-only
  mode when no model is configured or the model fails.
- `GET /api/ucp/agent-profile`: our public UCP 2026-08-25 profile
  (`app/lib/ucp-profile.server.ts`).
- `POST /api/chat`: admin test panel, authenticated with
  `authenticate.admin`.
- `POST /apps/agent/chat` → `/proxy/chat`: storefront endpoint through the app
  proxy, verified with `authenticate.public.appProxy`.
- Both chat routes: Zod validation, per-client rate limiting (20 messages per
  5 minutes), no message text in logs.
- `extensions/agent-chat`: theme app extension (app embed) with a vanilla JS
  chat bubble and product cards.

From Phase 1: env validation, redacting logger, HMAC-verified
`/api/webhooks/orders` (not subscribed yet), placeholder service for orders.

## What's intentionally deferred

- The UCP cart is separate from the theme's own cart: items the assistant
  adds appear in the theme's cart icon only after the shopper opens
  Checkout.
- Placing the order from the assistant (`complete_checkout`): needs the
  Token tier, a purchase permission from Shopify and payment credentials from
  a Shopify payment handler. The shopper pays on the store's checkout page.
- Order tools need the Token tier. Order tracking (Phase 5) will use order
  webhooks and Shopify's order status page unless we move to a higher tier.
- Managing Knowledge Base facts from the app.
- Direct (in-agent) checkout: needs Shopify's permission; payments always
  complete on Shopify checkout.
- PostgreSQL and a shared rate-limit store. SQLite and in-memory limits are
  fine for a single dev server.

## Project layout

```
app/
├── routes/        app UI routes, api.* and proxy.* resource routes, webhooks
├── services/      UCP client, catalog, ask, cart, checkout; order placeholder
├── lib/           env, logger, LLM client, orchestrator, chat handler, money
└── components/    ChatPanel.tsx, CheckoutStep.tsx (admin test panel, client)
extensions/
└── agent-chat/    theme app extension: storefront chat bubble (app embed)
widget/            readable source of the bubble's JavaScript (npm run build:widget):
                   agent-chat.js (bubble) and agent-checkout.js (checkout step)
scripts/           build-widget.mjs
docs/              architecture.md, ucp-setup.md
tests/             Vitest unit tests (no network)
```

## Template leftovers

Phase 2 removed the template's demo product webhook, `product-price-change`
event subscription, `demo_info` metafield and `example` metaobject, and the
`write_products` / `write_metaobject_definitions` scopes. `app.additional.tsx`
remains.

Template reference: <https://shopify.dev/docs/api/shopify-app-react-router>
