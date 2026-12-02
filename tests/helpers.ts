import { vi } from "vitest";

/** A UCP product as returned by search_catalog (fields we read). */
export function ucpProduct(overrides: Record<string, unknown> = {}) {
  return {
    id: "gid://shopify/Product/1",
    title: "The Complete Snowboard",
    handle: "the-complete-snowboard",
    description: { html: "<p>Great <b>board</b> &amp; more</p>" },
    price_range: {
      min: { amount: 69995, currency: "INR" },
      max: { amount: 69995, currency: "INR" },
    },
    variants: [
      {
        id: "gid://shopify/ProductVariant/11",
        title: "Ice",
        price: { amount: 69995, currency: "INR" },
        availability: { available: true },
      },
    ],
    media: [
      {
        type: "image",
        url: "https://cdn.shopify.com/a.jpg",
        alt_text: "Board",
      },
    ],
    tags: ["Winter"],
    ...overrides,
  };
}

/** JSON-RPC success envelope for a tools/call result. */
export function rpcResult(structuredContent: unknown, status = 200) {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: "1", result: { structuredContent } }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

/** Routes fetch calls by tool name to canned structured content. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test handlers read arbitrary tool args
type ToolHandler = (args: any) => unknown;

export function ucpFetchByTool(handlers: Record<string, ToolHandler>) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const handler = handlers[body.params.name];
    if (!handler) throw new Error(`unexpected tool ${body.params.name}`);
    return rpcResult(handler(body.params.arguments));
  });
}

export const silentLogger = async (
  importOriginal: () => Promise<typeof import("../app/lib/logger.server")>,
) => {
  const original = await importOriginal();
  return { ...original, logger: original.createLogger({ sink: () => {} }) };
};

/** JSON-RPC envelope for an `isError` tool result (e.g. cart_not_found). */
export function rpcToolError(messages: unknown[]) {
  const structuredContent = { messages };
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      result: {
        isError: true,
        structuredContent,
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

export const CART_ID = "gid://shopify/Cart/abc123?key=secretkey";

const VARIANTS: Record<string, { title: string; price: number }> = {
  "gid://shopify/ProductVariant/11": {
    title: "The Complete Snowboard - Ice",
    price: 69995,
  },
  "gid://shopify/ProductVariant/12": {
    title: "The Complete Snowboard - Dawn",
    price: 69995,
  },
  "gid://shopify/ProductVariant/21": {
    title: "The Collection Snowboard: Hydrogen",
    price: 60000,
  },
};
/** Variant the fake store reports as sold out. */
export const SOLD_OUT_VARIANT = "gid://shopify/ProductVariant/99";

/**
 * In-memory fake of the store's UCP cart tools, mirroring what the dev store
 * returned on 2026-12-01: full-replacement updates, sold-out items dropped
 * with a warning, unknown carts as an isError `cart_not_found` result.
 * Use with `ucpFetchByTool`-style routing via `fetch`.
 */
export function fakeCartStore(shopDomain = "dev-store.myshopify.com") {
  let cart: {
    id: string;
    lines: Array<{ id: string; variantId: string; quantity: number }>;
  } | null = null;
  let lineSeq = 0;
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- UCP payloads
  function apply(lineItems: any[]) {
    const warnings: unknown[] = [];
    const lines = [];
    for (const li of lineItems) {
      const variantId = li.item.id;
      if (variantId === SOLD_OUT_VARIANT) {
        warnings.push({
          type: "warning",
          code: "merchandise_out_of_stock",
          content: "The product 'Sold Out Board' is already sold out.",
        });
        continue;
      }
      lines.push({
        id: li.id ?? `gid://shopify/CartLine/${++lineSeq}?cart=abc123`,
        variantId,
        quantity: li.quantity,
      });
    }
    cart!.lines = lines;
    return warnings;
  }

  function view(messages: unknown[] = []) {
    const lineItems = cart!.lines.map((l) => {
      const v = VARIANTS[l.variantId] ?? { title: "Unknown", price: 100 };
      const total = v.price * l.quantity;
      return {
        id: l.id,
        item: {
          id: l.variantId,
          title: v.title,
          price: v.price,
          image_url: "https://cdn.shopify.com/x.jpg",
        },
        quantity: l.quantity,
        totals: [
          { type: "subtotal", amount: total },
          { type: "total", amount: total },
        ],
      };
    });
    const total = lineItems.reduce((s, l) => s + l.totals[1].amount, 0);
    return {
      id: cart!.id,
      currency: "INR",
      line_items: lineItems,
      totals: [
        { type: "subtotal", amount: total },
        { type: "total", amount: total },
      ],
      messages,
      continue_url: `https://${shopDomain}/cart/c/abc123?key=xyz`,
    };
  }

  const notFound = () =>
    rpcToolError([
      {
        type: "error",
        code: "cart_not_found",
        content: "The requested cart does not exist",
      },
    ]);

  const fetch = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const tool = body.params.name as string;
      const args = body.params.arguments;
      calls.push({ tool, args });
      switch (tool) {
        case "create_cart":
          cart = { id: CART_ID, lines: [] };
          return rpcResult(view(apply(args.cart.line_items)));
        case "get_cart":
          if (!cart || args.id !== cart.id) return notFound();
          return rpcResult(view());
        case "update_cart":
          if (!cart || args.id !== cart.id) return notFound();
          return rpcResult(view(apply(args.cart.line_items)));
        default:
          throw new Error(`unexpected tool ${tool}`);
      }
    },
  );

  return {
    fetch,
    calls,
    get cart() {
      return cart;
    },
    /** Simulates the cart expiring on the store. */
    expire() {
      cart = null;
    },
  };
}
