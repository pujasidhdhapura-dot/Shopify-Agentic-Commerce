/**
 * Checkout endpoints used by the widget's checkout step: the shared handler
 * and both routes' authentication (real `shopifyApp` instance, so Shopify's
 * own signature checks run).
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";
import {
  handleCheckoutRequest,
  type CheckoutDeps,
} from "../app/lib/checkout-handler.server";
import { createRateLimiter } from "../app/lib/rate-limit.server";
import { resetEnvCache } from "../app/lib/env.server";
import * as loggerModule from "../app/lib/logger.server";
import { addToCart } from "../app/services/cart.server";
import {
  createUcpClient,
  UcpRateLimitedError,
  type UcpClient,
} from "../app/services/ucp-client.server";
import { CART_ID, CHECKOUT_ID, fakeCartStore } from "./helpers";

const TEST_SECRET = "test-app-proxy-secret";
const SHOP = "dev-store.myshopify.com";
const ICE = "gid://shopify/ProductVariant/11";

vi.mock("../app/shopify.server", async () => {
  await import("@shopify/shopify-app-react-router/adapters/node");
  const { shopifyApp, ApiVersion } =
    await import("@shopify/shopify-app-react-router/server");
  const app = shopifyApp({
    apiKey: "test-client-id",
    apiSecretKey: TEST_SECRET,
    apiVersion: ApiVersion.July26,
    appUrl: "https://app.example.test",
    scopes: [],
    sessionStorage: {
      storeSession: async () => true,
      loadSession: async () => undefined,
      deleteSession: async () => true,
      deleteSessions: async () => true,
      findSessionsByShop: async () => [],
    },
    isTesting: true,
    logger: { level: 0 },
  });
  return { authenticate: app.authenticate };
});

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

afterEach(() => {
  resetEnvCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const DETAILS = {
  email: "test.buyer@example.com",
  lastName: "Buyer",
  address1: "1 MG Road",
  city: "Bengaluru",
  region: "KA",
  postalCode: "560001",
  country: "in",
};

async function setup(limit = 100) {
  const store = fakeCartStore(SHOP);
  const ucp = createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: store.fetch as unknown as typeof fetch,
  });
  await addToCart(ucp, null, ICE, 1);
  store.calls.length = 0;
  const deps: CheckoutDeps = {
    ucp,
    rateLimiter: createRateLimiter({ limit, windowMs: 60_000 }),
  };
  const send = (body: unknown, clientKey = "k") =>
    handleCheckoutRequest({
      request: new Request("https://app.example.test/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      shopDomain: SHOP,
      clientKey,
      deps,
    });
  return { store, send };
}

describe("handleCheckoutRequest", () => {
  it("prepares the checkout and returns the review without IDs", async () => {
    const { send, store } = await setup();
    const response = await send({
      cartId: CART_ID,
      details: DETAILS,
      discountCode: " SAVE10 ",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body.status).toBe("ok");
    expect(body.checkout).toMatchObject({
      status: "ready_for_complete",
      discountCodes: ["SAVE10"],
      checkoutUrl: `https://${SHOP}/cart/c/abc123?key=xyz`,
    });
    // The review has no IDs; the checkout ID comes back once, for the next step.
    expect(JSON.stringify(body.checkout)).not.toMatch(/checkoutkey|secretkey/);
    expect(body.checkoutId).toBe(CHECKOUT_ID);
    expect(JSON.stringify(body)).not.toContain("secretkey");
    // Country is normalised; empty optional fields are dropped.
    const update = store.calls.at(-1)!.args.checkout as {
      fulfillment: { methods: Array<{ destinations: unknown[] }> };
    };
    expect(update.fulfillment.methods[0].destinations[0]).toMatchObject({
      address_country: "IN",
    });
  });

  it("never logs the shopper's details or IDs", async () => {
    const lines: string[] = [];
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(loggerModule.logger, level).mockImplementation(
        (...args: unknown[]) => {
          lines.push(JSON.stringify(args));
        },
      );
    }
    const ucp: UcpClient = {
      callTool: async () => {
        throw new UcpRateLimitedError(120_000);
      },
    };
    const response = await handleCheckoutRequest({
      request: new Request("https://app.example.test/api/checkout", {
        method: "POST",
        body: JSON.stringify({ cartId: CART_ID, details: DETAILS }),
      }),
      shopDomain: SHOP,
      clientKey: "k",
      deps: { ucp, rateLimiter: createRateLimiter({ limit: 9, windowMs: 1 }) },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("120");
    const error = (await response.json()).error;
    expect(error.code).toBe("store_unavailable");
    expect(error.message).toContain("about 2 minutes");
    expect(lines.length).toBeGreaterThan(0);
    const logged = lines.join("\n");
    for (const secret of ["test.buyer", "MG Road", "560001", "secretkey"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("returns 404 for an expired cart", async () => {
    const { send, store } = await setup();
    store.expire();
    const expired = await send({ cartId: CART_ID, details: DETAILS });
    expect(expired.status).toBe(404);
    expect((await expired.json()).error.code).toBe("cart_not_found");
  });

  it.each([
    ["missing details", { cartId: CART_ID }],
    ["bad email", { cartId: CART_ID, details: { ...DETAILS, email: "nope" } }],
    ["missing city", { cartId: CART_ID, details: { ...DETAILS, city: " " } }],
    [
      "bad country",
      { cartId: CART_ID, details: { ...DETAILS, country: "India" } },
    ],
    [
      "bad phone",
      { cartId: CART_ID, details: { ...DETAILS, phone: "call me" } },
    ],
    [
      "phone without country code (the store rejects it)",
      { cartId: CART_ID, details: { ...DETAILS, phone: "9876543210" } },
    ],
    ["bad cart ID", { cartId: "https://evil.example", details: DETAILS }],
    [
      "control characters in the code",
      { cartId: CART_ID, details: DETAILS, discountCode: "A\u0000B" },
    ],
    [
      "too many shipping choices",
      {
        cartId: CART_ID,
        details: DETAILS,
        shipping: Array.from({ length: 11 }, () => ({
          groupId: "g",
          optionId: "o",
        })),
      },
    ],
  ])("rejects %s (400) without calling the store", async (_label, payload) => {
    const { send, store } = await setup();
    const response = await send(payload);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.message).not.toContain("test.buyer");
    expect(store.calls).toEqual([]);
  });

  it("sends the phone in E.164 without separators", async () => {
    const { send, store } = await setup();
    const response = await send({
      cartId: CART_ID,
      details: { ...DETAILS, phone: "+91 98765-43210" },
    });
    expect(response.status).toBe(200);
    const update = store.calls.at(-1)!.args.checkout as {
      buyer: { phone_number?: string };
    };
    expect(update.buyer.phone_number).toBe("+919876543210");
  });

  it("explains the phone format", async () => {
    const { send } = await setup();
    const response = await send({
      cartId: CART_ID,
      details: { ...DETAILS, phone: "9876543210" },
    });
    expect((await response.json()).error.message).toContain("+91");
  });

  it("only updates the checkout on later steps", async () => {
    const { send, store } = await setup();
    const first = await (
      await send({ cartId: CART_ID, details: DETAILS })
    ).json();
    store.calls.length = 0;
    const next = await send({
      cartId: CART_ID,
      checkoutId: first.checkoutId,
      details: DETAILS,
      discountCode: "SAVE10",
    });
    expect(next.status).toBe(200);
    expect((await next.json()).checkout.appliedDiscounts).toHaveLength(1);
    // One checkout call; the items come from Cart MCP.
    expect(store.calls.map((c) => c.tool)).toEqual([
      "get_cart",
      "update_checkout",
    ]);
  });

  it("rejects a checkout ID that isn't one", async () => {
    const { send, store } = await setup();
    const response = await send({
      cartId: CART_ID,
      checkoutId: "https://evil.example",
      details: DETAILS,
    });
    expect(response.status).toBe(400);
    expect(store.calls).toEqual([]);
  });

  it("rejects malformed JSON", async () => {
    const { send } = await setup();
    const response = await send("{nope");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_json");
  });

  it("rate limits per shop and client", async () => {
    const { send } = await setup(1);
    const body = { cartId: CART_ID, details: DETAILS };
    expect((await send(body, "a")).status).toBe(200);
    const limited = await send(body, "a");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
  });
});

// --- Routes -----------------------------------------------------------------

type Action = (args: ActionFunctionArgs) => Promise<Response>;
let adminAction: Action;
let adminLoader: () => Response;
let proxyAction: Action;

beforeAll(async () => {
  ({ action: adminAction, loader: adminLoader } =
    await import("../app/routes/api.checkout"));
  ({ action: proxyAction } = await import("../app/routes/proxy.checkout"));
});

async function call(action: Action, request: Request): Promise<Response> {
  try {
    return await action({
      request,
      params: {},
      context: {},
    } as unknown as ActionFunctionArgs);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

function signedProxyUrl(secret = TEST_SECRET) {
  const params: Record<string, string> = {
    shop: SHOP,
    logged_in_customer_id: "",
    path_prefix: "/apps/agent",
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("");
  const signature = createHmac("sha256", secret).update(message).digest("hex");
  return `https://app.example.test/proxy/checkout?${new URLSearchParams({ ...params, signature })}`;
}

const post = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": "203.0.113.7",
    },
    body: JSON.stringify(body),
  });

describe("POST /api/checkout (admin)", () => {
  it("never reaches the cart without a session token", async () => {
    const response = await call(
      adminAction,
      post("https://app.example.test/api/checkout", {
        cartId: CART_ID,
        details: DETAILS,
      }),
    );
    expect(await response.text()).toContain("app-bridge.js");
  });

  it("rejects GET with 405", () => {
    expect(adminLoader().status).toBe(405);
  });
});

describe("POST /proxy/checkout (storefront via app proxy)", () => {
  it("rejects unsigned requests (400)", async () => {
    const response = await call(
      proxyAction,
      post(`https://app.example.test/proxy/checkout?shop=${SHOP}`, {
        action: "add",
        variantId: ICE,
      }),
    );
    expect(response.status).toBe(400);
  });

  it("rejects requests signed with the wrong secret (400)", async () => {
    const response = await call(
      proxyAction,
      post(signedProxyUrl("wrong-secret"), {
        cartId: CART_ID,
        details: DETAILS,
      }),
    );
    expect(response.status).toBe(400);
  });

  it("prepares the checkout on the verified shop's UCP endpoint", async () => {
    vi.stubEnv("SHOPIFY_API_KEY", "test-client-id");
    vi.stubEnv("SHOPIFY_API_SECRET", TEST_SECRET);
    vi.stubEnv("SHOPIFY_APP_URL", "https://app.example.test");
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_MODEL", "");
    resetEnvCache();
    const store = fakeCartStore(SHOP);
    vi.stubGlobal("fetch", store.fetch);
    const ucp = createUcpClient({
      shopDomain: SHOP,
      agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
      fetch: store.fetch as unknown as typeof fetch,
    });
    await addToCart(ucp, null, ICE, 1);

    const response = await call(
      proxyAction,
      post(signedProxyUrl(), { cartId: CART_ID, details: DETAILS }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).checkout.status).toBe("ready_for_complete");
    const urls = store.fetch.mock.calls.map(([url]) => String(url));
    expect(new Set(urls)).toEqual(new Set([`https://${SHOP}/api/ucp/mcp`]));
  });
});
