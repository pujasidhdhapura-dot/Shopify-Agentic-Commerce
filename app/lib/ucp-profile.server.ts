/**
 * This agent's UCP platform profile, served at GET /api/ucp/agent-profile.
 *
 * Shopify (the business) fetches this document from the URL sent in
 * `meta.ucp-agent.profile`, intersects its capabilities with the store's own
 * profile (`/.well-known/ucp`) and only exposes tools for the overlap. See
 * https://shopify.dev/docs/agents/profiles.
 *
 * Capability names, versions, spec and schema URLs are copied from the dev
 * store's published profile (UCP 2026-08-25). Only capabilities the app uses
 * are declared: catalog and ask (Phase 2), cart (Phase 3), checkout with the
 * fulfillment and discount extensions (Phase 4).
 *
 * This profile is unsigned (no signing keys), which places requests in the
 * Anonymous tier: catalog, cart, ask and create/get/update checkout work.
 * complete_checkout and the order tools need the Token tier and aren't used.
 */
export const UCP_VERSION = "2026-08-25";

const ucp = (path: string) => `https://ucp.dev/${UCP_VERSION}/${path}`;

export const AGENT_PROFILE = {
  ucp: {
    version: UCP_VERSION,
    services: {
      "dev.ucp.shopping": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/overview/"),
          transport: "mcp",
          schema: ucp("services/shopping/mcp.openrpc.json"),
        },
      ],
      "dev.ucp.common": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/overview/"),
          transport: "mcp",
          schema: ucp("services/common/mcp.openrpc.json"),
        },
      ],
    },
    capabilities: {
      "dev.ucp.shopping.catalog.search": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/catalog/"),
          schema: ucp("schemas/shopping/catalog_search.json"),
        },
      ],
      "dev.ucp.shopping.catalog.lookup": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/catalog/"),
          schema: ucp("schemas/shopping/catalog_lookup.json"),
        },
      ],
      "dev.shopify.catalog": [
        {
          version: UCP_VERSION,
          spec: "https://shopify.dev/docs/agents/catalog/storefront-catalog",
          schema: `https://shopify.dev/ucp/schemas/${UCP_VERSION}/shopify_catalog.json`,
          extends: [
            "dev.ucp.shopping.catalog.search",
            "dev.ucp.shopping.catalog.lookup",
          ],
        },
      ],
      "dev.ucp.shopping.cart": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/cart/"),
          schema: ucp("schemas/shopping/cart.json"),
        },
      ],
      "dev.ucp.shopping.checkout": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/checkout/"),
          schema: ucp("schemas/shopping/checkout.json"),
        },
      ],
      "dev.ucp.shopping.fulfillment": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/extensions/fulfillment/"),
          schema: ucp("schemas/shopping/fulfillment.json"),
          extends: ["dev.ucp.shopping.checkout", "dev.ucp.shopping.cart"],
        },
      ],
      "dev.ucp.shopping.discount": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/shopping/extensions/discount/"),
          schema: ucp("schemas/shopping/discount.json"),
          extends: ["dev.ucp.shopping.checkout", "dev.ucp.shopping.cart"],
        },
      ],
      "dev.ucp.common.ask": [
        {
          version: UCP_VERSION,
          spec: ucp("specification/common/ask/"),
          schema: ucp("schemas/common/ask.json"),
        },
      ],
    },
    payment_handlers: {},
  },
} as const;
