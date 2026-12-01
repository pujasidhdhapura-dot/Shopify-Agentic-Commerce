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
