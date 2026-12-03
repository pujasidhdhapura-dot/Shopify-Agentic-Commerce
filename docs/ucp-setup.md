# UCP and AI model setup

The agent talks to the store's own **UCP MCP endpoint** and, optionally, to
a free **OpenAI-compatible language model**. Nothing here needs a paid
service, API credentials from Shopify, or a Shopify enablement request.

## How the agent reaches the store

| Piece             | Value                                                                          |
| ----------------- | ------------------------------------------------------------------------------ |
| Store endpoint    | `https://{shop}.myshopify.com/api/ucp/mcp` (JSON-RPC 2.0, `tools/call`)        |
| Store profile     | `https://{shop}.myshopify.com/.well-known/ucp`                                 |
| Our agent profile | `{SHOPIFY_APP_URL}/api/ucp/agent-profile` (served by this app)                 |
| Auth tier         | **Token** when agent credentials are set (see below), otherwise **Anonymous**. |
| UCP version       | `2026-08-25`                                                                   |

Tools used: `search_catalog`, `get_product` (Storefront Catalog MCP),
`ask_business` (Ask MCP), `create_cart`, `get_cart`, `update_cart` (Cart
MCP) and `create_checkout`, `update_checkout` (Checkout MCP). Our profile
declares `dev.ucp.shopping.catalog.search`,
`dev.ucp.shopping.catalog.lookup`, `dev.shopify.catalog`,
`dev.ucp.shopping.cart`, `dev.ucp.shopping.checkout`,
`dev.ucp.shopping.fulfillment`, `dev.ucp.shopping.discount` and
`dev.ucp.common.ask`; see
`app/lib/ucp-profile.server.ts`. A tool whose capability isn't declared
returns "Tool not found". After changing the profile, Shopify may keep using
the cached old one for a few minutes.

Confirmed on 2026-11-30 (and by Shopify Support):

- The endpoint works on a **password-protected development store**.
- Dev stores are **not** in Shopify Catalog, so Shop MCP / Global Catalog
  can't find their products. That's why we call the store directly.
- Rate limits aren't published. The client honours `Retry-After` on 429.

### Token tier (higher rate limits)

1. In [Dev Dashboard](https://dev.shopify.com/dashboard/): **Agents → Agent
   identities → New identity**. (Shopify's tutorial still says "Catalogs →
   Get an API key"; it's the same credential.)
2. Put the client ID and secret in `.env` (never commit it, never put them
   in theme or extension code):

   ```bash
   SHOPIFY_AGENT_CLIENT_ID=...
   SHOPIFY_AGENT_CLIENT_SECRET=...
   ```

3. Restart `shopify app dev`.

The app exchanges them at `POST https://api.shopify.com/auth/access_token`
(`grant_type: client_credentials`) for a JWT that lasts about 60 minutes,
keeps it in memory and renews it 5 minutes before it expires (or after a
401). Every `tools/call` then sends `Authorization: Bearer …` and
`Shopify-Buyer-IP` (`app/services/agent-token.server.ts`,
`app/lib/buyer-ip.server.ts`).

- **Buyer IP:** the first address in `X-Forwarded-For`. Through the app
  proxy that is the shopper (confirmed by Shopify Support, 2026-12-03); in
  the admin test panel it is the staff member. It is checked to be a valid
  IPv4/IPv6 address and never logged or stored.
- **Fallbacks:** no credentials, no valid buyer IP, or the token endpoint
  unreachable → the call goes out on the Anonymous tier, as before. A
  Token-tier call without a buyer IP would fail with HTTP 422, so calls with
  no buyer present (e.g. future webhook jobs) must stay Anonymous or Signed.
- **All tools** on `/api/ucp/mcp` use the token (catalog, cart, checkout,
  ask), per Shopify Support.
- Shopify doesn't say whether Token-tier limits are per buyer, so the app
  remembers `Retry-After` per shop, MCP server **and buyer** (keyed by a hash
  of the IP) on the Token tier, and per shop and MCP server on Anonymous.
- Logs (`ucp.tool.called`, `ucp.rate_limited`) include `tier` so you can see
  which tier a call used.

Docs: [Storefront Catalog](https://shopify.dev/docs/agents/catalog/storefront-catalog),
[Ask MCP](https://shopify.dev/docs/agents/ask),
[Agent profiles](https://shopify.dev/docs/agents/profiles),
[Auth and rate limiting](https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting),
[Authenticate your agent](https://shopify.dev/docs/agents/get-started/authentication).

## Check the store from a terminal (optional)

```sh
npm install -g @shopify/ucp-cli
ucp discover --business https://<shop>.myshopify.com
ucp catalog search --business https://<shop>.myshopify.com --input '{"query":"snowboard"}'
```

The UCP CLI uses Shopify's sample profile, which doesn't declare `ask`, so
`ask_business` shows as "Tool not found" there. That's expected. Through the
app it works because our profile declares `dev.ucp.common.ask`.

## Check our agent profile

With `shopify app dev` running behind your tunnel:

```sh
curl https://<your-tunnel-domain>/api/ucp/agent-profile
```

Shopify fetches this URL on every request (it may cache it for a few
minutes). If you set `UCP_AGENT_PROFILE_URL`, it overrides the default.

## Carts

Confirmed on the dev store on 2026-12-01 (Anonymous tier):

- Line items reference variants:
  `{ "item": { "id": "gid://shopify/ProductVariant/…" }, "quantity": 1 }`.
- `update_cart` replaces **all** lines, so the app reads the cart first and
  sends the full list, keeping existing line IDs.
- Unavailable items are dropped and reported in `messages` (for example
  `merchandise_out_of_stock`, even when the catalog said the product was
  available). The app shows these warnings to the shopper.
- An unknown or expired cart returns an error result with code
  `cart_not_found`; the app then starts a new cart on the next add.
- Carts expire after about 30 days. `continue_url`
  (`https://{shop}/cart/c/…`) opens the cart in the store and leads to
  checkout.

## Checkouts

Confirmed on the dev store on 2026-12-02 (Anonymous tier; the profile
declares `dev.ucp.shopping.checkout`, `dev.ucp.shopping.fulfillment` and
`dev.ucp.shopping.discount`):

- `create_checkout` with `{ "cart_id": "…", "line_items": [] }` returns the
  cart's checkout. Calling it again returns the same checkout with the cart's
  current items. A new checkout is `incomplete` with errors
  `buyer_identity_contact_method_required` and `delivery_address_required`.
- `update_checkout` replaces the checkout: send `line_items` (with line IDs),
  `buyer.email`, `discounts.codes` and `fulfillment.methods[0]` with
  `type: "shipping"`, `line_item_ids` and a `destinations` address
  (`street_address`, `address_locality`, `address_region`, `postal_code`,
  `address_country`, names). Region names are accepted ("Karnataka" → `KA`).
  A cart change clears the buyer and address.
- With email and address the status becomes `ready_for_complete`, with
  shipping options in `fulfillment.methods[].groups[].options` (chosen with
  `{ id, selected_option_id }`), totals with display labels and a
  `checkout_summary` message that must be shown to the buyer.
- An unknown discount code is a `discount_code_invalid` warning.
- `complete_checkout` isn't used: the Anonymous tier doesn't allow it, and
  the shopper pays on the store's checkout page (`continue_url`).
- `create_checkout` accepts the address and discount codes but ignores
  `buyer.email` (2026-12-02), so the first step is `create_checkout` +
  `update_checkout`. Later steps call `update_checkout` with the checkout ID;
  an unknown ID returns `checkout_not_found`.
- The store's checkout settings decide required fields: this dev store
  requires a first name (`delivery_first_name_required`, "Enter a first
  name").
- Rate limits (Anonymous tier): about a dozen checkout calls in 20 seconds
  returned 429 with `Retry-After: 2475`. Shopify Support recommends the Token
  tier with `Shopify-Buyer-IP`, Cart MCP for browsing and line changes, one
  checkout per purchase, and no retries during `Retry-After`.
- After deploying a profile change, Shopify may serve the old profile for a
  few minutes ("Tool not found").

Try it from a terminal:

```sh
ucp cart create --business https://<shop>.myshopify.com \
  --set '/line_items=[{"item":{"id":"gid://shopify/ProductVariant/<id>"},"quantity":1}]'
```

To finish a test order on a dev store, enable Shopify's **Bogus Gateway**
(Settings → Payments) and pay with its test card numbers.

## Store answers for `ask_business`

`ask_business` answers from the store's policies, products and **Knowledge
Base**. Add facts (return window, shipping times, warranty…) in the admin:
**Sales channels → Agentic → Sources → Knowledge Base**. Facts are stored as
`shopify--knowledge-base-fact` metaobjects (max 1,000 per store); the app
keeps the `write_metaobjects` scope so a later phase can manage them.

## AI model (free options)

The app calls any OpenAI-compatible `POST {LLM_BASE_URL}/chat/completions`
with tool calling. Set three variables in `.env`:

| Provider                | `LLM_BASE_URL`                                            | `LLM_API_KEY`             | Notes                                                                 |
| ----------------------- | --------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------- |
| Gemini API free tier    | `https://generativelanguage.googleapis.com/v1beta/openai` | key from Google AI Studio | Recommended. Free-tier prompts may be used by Google: test data only. |
| Groq free tier          | `https://api.groq.com/openai/v1`                          | key from the Groq console | Fast backup option.                                                   |
| Ollama (local, offline) | `http://localhost:11434/v1`                               | leave empty               | Small models only on this laptop; slower, less reliable tool use.     |

`LLM_FALLBACK_MODEL` (optional) is a second model on the same provider,
used straight away when `LLM_MODEL` is rate limited (HTTP 429). On Groq's
free tier each model has its own quota (1,000 requests per day and 8,000
tokens per minute at the time of writing), so
`LLM_MODEL=openai/gpt-oss-120b` with `LLM_FALLBACK_MODEL=qwen/qwen3.8-27b`
roughly doubles capacity. A typical cart request uses about 4,000 tokens on
gpt-oss-120b and about 6,000 on qwen (it writes out its reasoning, which the
app strips from replies).

`LLM_MODEL` is the provider's model ID. Copy a current one that supports
tool/function calling from the provider's model list; model names change
often, so none is hardcoded.

With no `LLM_*` variables, the agent runs in **search-only mode**: the
shopper's message is sent straight to `search_catalog`. If the model fails
(rate limit, outage, bad key), the agent falls back to search-only for that
message.

## Secrets

- `.env` is git-ignored; only `.env.example` is tracked.
- `LLM_API_KEY` is read only in `*.server.ts`, sent only to `LLM_BASE_URL`,
  and redacted by the logger. Never put it in theme extension code.
- The agent profile is public by design and contains no secrets or keys.
