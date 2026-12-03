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
export const CHECKOUT_ID = "gid://shopify/Checkout/chk123?key=checkoutkey";
export const SHIPPING_GROUP_ID =
  "gid://shopify/CartDeliveryGroup/g1?cart=abc123";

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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- UCP payloads
  let checkoutState: any = null;

  /** Checkout for the cart, mirroring the dev store's responses (2026-12-02). */
  function checkoutView() {
    const base = view();
    const subtotal = base.totals[0].amount;
    const state = checkoutState;
    const destination = state?.fulfillment?.methods?.[0]?.destinations?.[0];
    const email = state?.buyer?.email;
    const messages: unknown[] = [];
    if (!email) {
      messages.push({
        type: "error",
        code: "buyer_identity_contact_method_required",
        content: "Missing a valid contact method.",
      });
    }
    if (!destination) {
      messages.push({
        type: "error",
        code: "delivery_address_required",
        content: "Enter a shipping address",
      });
    }
    const codes: string[] = state?.discounts?.codes ?? [];
    const applied = codes
      .filter((code) => code.toUpperCase() === "SAVE10")
      .map((code) => ({
        code,
        title: "10% off",
        amount: Math.round(subtotal / 10),
      }));
    if (codes.length > applied.length) {
      messages.push({
        type: "warning",
        code: "discount_code_invalid",
        content: "Enter a valid discount code",
      });
    }
    const discount = applied.reduce((sum, d) => sum + d.amount, 0);
    const selected =
      state?.fulfillment?.methods?.[0]?.groups?.[0]?.selected_option_id ??
      "standard";
    const shipping = destination ? (selected === "express" ? 79900 : 37900) : 0;
    const ready = Boolean(email && destination);
    if (ready) {
      messages.push({
        type: "warning",
        code: "checkout_summary",
        presentation: "disclosure",
        content_type: "markdown",
        content: `**Pay to complete your purchase?** Shipping to ${destination.address_locality}.`,
      });
    }
    return {
      id: CHECKOUT_ID,
      status: ready ? "ready_for_complete" : "incomplete",
      currency: "INR",
      buyer: email ? { email } : {},
      line_items: base.line_items,
      discounts: { codes, applied },
      totals: [
        { type: "subtotal", amount: subtotal, display_text: "Subtotal" },
        ...(discount
          ? // Negative, as the live store sends it.
            [{ type: "discount", amount: -discount, display_text: "Discount" }]
          : []),
        ...(destination
          ? [
              {
                type: "fulfillment",
                amount: shipping,
                display_text: "Shipping",
              },
            ]
          : []),
        {
          type: "total",
          amount: subtotal - discount + shipping,
          display_text: "Total",
        },
      ],
      fulfillment: {
        methods: destination
          ? [
              {
                id: "c2hpcHBpbmc=",
                groups: [
                  {
                    id: SHIPPING_GROUP_ID,
                    selected_option_id: selected,
                    options: [
                      {
                        id: "standard",
                        title: "Standard",
                        description: { plain: "3 to 5 business days" },
                        totals: [{ type: "total", amount: 37900 }],
                      },
                      {
                        id: "express",
                        title: "Express",
                        totals: [{ type: "total", amount: 79900 }],
                      },
                    ],
                  },
                ],
              },
            ]
          : [],
      },
      payment: { instruments: [] },
      messages,
      continue_url: `https://${shopDomain}/cart/c/abc123?key=xyz`,
      expires_at: "2027-01-01T00:00:00Z",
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
          // A cart change clears the checkout's buyer and address (as on the store).
          checkoutState = null;
          return rpcResult(view(apply(args.cart.line_items)));
        case "create_checkout":
          if (!cart || args.checkout.cart_id !== cart.id) return notFound();
          return rpcResult(checkoutView());
        case "update_checkout":
          if (args.id !== CHECKOUT_ID) {
            return rpcToolError([
              {
                type: "error",
                code: "checkout_not_found",
                content: "The requested checkout does not exist",
              },
            ]);
          }
          if (!cart) return notFound();
          checkoutState = args.checkout;
          return rpcResult(checkoutView());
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
