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
Browser (Shopify admin iframe)            App server (Node, React Router)
──────────────────────────────            ─────────────────────────────────────────
app/routes/app._index.tsx  ──renders──▶  ChatPanel (client component)
ChatPanel ──fetch POST /api/chat──────▶  app/routes/api.chat.ts
                                            ├─ zod validation
                                            ├─ lib/session.server.ts (anon session id)
                                            └─ lib/agent-orchestrator.server.ts
                                                  └─ services/*.server.ts (Phase 2+)
                                                        └─ ucp-client / ucp-token
                                                             └─▶ Shopify UCP / MCP

Shopify ──webhook──▶  app/routes/api.webhooks.orders.ts (HMAC-verified)
UCP businesses ──GET──▶ app/routes/api.ucp.agent-profile.ts (placeholder)
```

- **Frontend**: `app/routes/app*.tsx` and `app/components/`. These render in the
  browser and must never import `*.server.ts` modules or read secrets.
- **Backend**: `*.server.ts` files. React Router keeps them out of the client
  bundle. All credentials, UCP calls and logging happen here.
- **Resource routes** (`api.*.ts`): JSON endpoints with no UI.

| Path                         | File                              | Phase 1 behaviour                                                 |
| ---------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `POST /api/chat`             | `routes/api.chat.ts`              | Validates `{ message }`, returns `not_implemented`                |
| `GET /api/ucp/agent-profile` | `routes/api.ucp.agent-profile.ts` | 501 `not_configured`                                              |
| `POST /api/webhooks/orders`  | `routes/api.webhooks.orders.ts`   | HMAC-verified via `authenticate.webhook`, then 200, no processing |

## Planned UCP / MCP integration

The integration follows Shopify's agent documentation:

- **Authentication**: client credentials from the Dev Dashboard (Catalogs
  section) are exchanged for a short-lived bearer token
  ([Authenticate your agent](https://shopify.dev/docs/agents/get-started/authentication)).
  This goes in `services/ucp-token.server.ts`.
- **Agent profile**: a JSON document hosted at a public HTTPS URL. Its URL is
  sent with requests so the merchant can negotiate capabilities
  ([Agent profiles](https://shopify.dev/docs/agents/profiles)). The profile is
  generated with the UCP CLI, not written by hand.
- **Tool calls**: `services/ucp-client.server.ts` calls only tools the merchant
  advertises, and builds payloads from the merchant's live input schema.
  No tool names or endpoint paths are hardcoded until they come from the
  official docs or from `ucp discover` output.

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
4. **Explicit buyer confirmation before checkout.** Checkout is created only
   after the buyer confirms items, total and currency. The buyer is then handed
   to Shopify checkout. `ENABLE_DIRECT_CHECKOUT` must stay `false`, and env
   validation rejects `true`.
5. **Verify every webhook.** All webhook routes use `authenticate.webhook`,
   which verifies the HMAC signature against the app's client secret.
6. **No buyer authentication yet.** The anonymous session ID carries no
   authority and must not be linked to buyer identity or payment data.

## Planned phases

| Phase        | Scope                                                                                | Main files                                                    |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| 1 (done)     | Foundation: app scaffold, env, logger, session, placeholder routes, tests, docs      | `lib/*`, `routes/api.*`                                       |
| 2            | Catalog discovery: UCP token, client, agent profile, product search                  | `ucp-token`, `ucp-client`, `catalog`, `api.ucp.agent-profile` |
| 3            | Cart creation and updates                                                            | `cart.server.ts`                                              |
| 4            | Checkout creation and handoff to Shopify checkout, after explicit buyer confirmation | `checkout.server.ts`                                          |
| 5            | Order tracking (UCP order status and order webhooks)                                 | `order.server.ts`, `api.webhooks.orders.ts`                   |
| 6 (optional) | Direct checkout, only if the merchant supports it and it is explicitly enabled       | `checkout.server.ts`, env flag                                |

### Before order webhooks can be subscribed (Phase 5)

Order webhook topics require the `read_orders` access scope. They also need
**protected customer data** access, which you request in the Dev Dashboard
(Apps → your app → Settings → Access requests → Protected customer data). After
that, add the subscription to `shopify.app.toml`, pointing `uri` at
`/api/webhooks/orders`. See
[Create a webhook subscription](https://shopify.dev/docs/apps/build/webhooks/get-started).
