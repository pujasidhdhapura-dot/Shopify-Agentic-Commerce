# Agentic Commerce Agent

A private **custom Shopify app** and agent backend for a development store. It
is the foundation for an AI shopping agent that will eventually:

1. Search the dev store catalog.
2. Build and update a cart.
3. Create a checkout.
4. Hand the buyer to Shopify checkout to approve payment.
5. Track order status after purchase.

**Current status: Phase 1 (foundation).** None of the commerce steps above are
implemented yet. See [What's implemented](#whats-implemented-phase-1) and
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
| UCP CLI (Phase 2+)                                              | latest                                                  | `ucp --version`   |
| Shopify Partner / Dev Dashboard account and a development store |                                                         |                   |

Install the Shopify CLI if it's missing: `npm install -g @shopify/cli@latest`.

## Setup

```sh
git clone https://github.com/pujasidhdhapura-dot/Shopify-Agentic-Commerce.git
cd Shopify-Agentic-Commerce
git checkout agentic_commerce_development
npm install
cp .env.example .env        # optional in Phase 1; never commit .env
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

| Command             | What it does                          |
| ------------------- | ------------------------------------- |
| `npm run dev`       | Shopify dev server with tunnel        |
| `npm run typecheck` | React Router typegen + `tsc --noEmit` |
| `npm run lint`      | ESLint                                |
| `npm test`          | Vitest unit tests (no network)        |
| `npm run build`     | Production build                      |
| `npm run verify`    | typecheck → lint → test → build       |

## Adding UCP credentials later

Follow [docs/ucp-setup.md](docs/ucp-setup.md). In short:

1. `npm install -g @shopify/ucp-cli`, then `ucp doctor`.
2. Create the agent profile with `ucp profile init --name agent` and host it at
   a public HTTPS URL.
3. Get the Catalog API client ID and secret from the Dev Dashboard (Catalogs).
4. Fill `UCP_AGENT_PROFILE_URL`, `UCP_CLIENT_ID`, `UCP_CLIENT_SECRET` and
   `UCP_TOKEN_ENDPOINT` in `.env`.

## What's implemented (Phase 1)

- Shopify React Router custom app scaffold. The home page shows the agent chat
  panel instead of the template's product-generation demo.
- `app/lib/env.server.ts`: Zod env validation with actionable errors that
  never include values. `ENABLE_DIRECT_CHECKOUT=true` is rejected.
- `app/lib/logger.server.ts`: structured JSON logging with redaction of
  secrets and buyer PII.
- `app/lib/session.server.ts`: anonymous, stable session ID cookie. This is
  not authentication.
- `POST /api/chat`: Zod-validated `{ message }` that returns
  `{ status: "not_implemented", ... }`.
- `GET /api/ucp/agent-profile`: placeholder (`501 not_configured`).
- `POST /api/webhooks/orders`: HMAC-verified via `authenticate.webhook`. Not
  subscribed to any topic yet, and doesn't process anything.
- `app/components/ChatPanel.tsx`: message list, input, submit, loading and
  error states.
- `app/services/*`: typed placeholders that throw `NotImplementedError`.
- Unit tests for env, logger, agent profile, chat API and webhook auth.

## What's intentionally deferred

- UCP token exchange, UCP/MCP client and a real agent profile (Phase 2).
- Catalog search (Phase 2), cart (Phase 3), checkout creation and handoff
  (Phase 4), order tracking and order webhook subscription (Phase 5).
- Direct checkout (optional, later). Payments are always completed on Shopify
  checkout.
- LLM integration, buyer authentication, rate limiting on `/api/chat`.
- PostgreSQL. SQLite stays for local development.

## Project layout

```
app/
├── routes/        app UI routes + api.* resource routes + template webhooks
├── services/      UCP + commerce placeholders (*.server.ts)
├── lib/           env, logger, session, orchestrator, errors (*.server.ts)
└── components/    ChatPanel.tsx (client)
docs/              architecture.md, ucp-setup.md
tests/             Vitest unit tests
```

## Template leftovers

The template still includes demo configuration you may remove later:
`app.additional.tsx`, the `webhooks.products.update` route, the
`product-price-change` event subscription, the `demo_info` product metafield
and the `example` metaobject in `shopify.app.toml`. Removing them changes the
app configuration that `shopify app dev` syncs, so do it deliberately.

Template reference: <https://shopify.dev/docs/api/shopify-app-react-router>
