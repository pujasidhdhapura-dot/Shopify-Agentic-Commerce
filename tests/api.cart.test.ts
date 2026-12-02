/**
 * Cart endpoints used by the "Add to cart" buttons and the cart summary:
 * the shared handler and both routes' authentication (real `shopifyApp`
 * instance, so Shopify's own signature checks run).
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";
import {
  handleCartRequest,
  type CartDeps,
} from "../app/lib/cart-handler.server";
import { createRateLimiter } from "../app/lib/rate-limit.server";
import { resetEnvCache } from "../app/lib/env.server";
import {
  createUcpClient,
  UcpRateLimitedError,
  type UcpClient,
} from "../app/services/ucp-client.server";
import { CART_ID, fakeCartStore } from "./helpers";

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
});

function setup(limit = 100) {
  const store = fakeCartStore(SHOP);
  const ucp = createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: store.fetch as unknown as typeof fetch,
  });
  const deps: CartDeps = {
    ucp,
    rateLimiter: createRateLimiter({ limit, windowMs: 60_000 }),
  };
  const send = (body: unknown, clientKey = "k") =>
    handleCartRequest({
      request: new Request("https://app.example.test/api/cart", {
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

describe("handleCartRequest", () => {
  it("adds to a new cart and returns the cart view with a checkout link", async () => {
    const { send } = setup();
    const response = await send({ action: "add", variantId: ICE });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body.status).toBe("ok");
    expect(body.cart).toMatchObject({
      id: CART_ID,
      itemCount: 1,
      total: { formatted: "₹699.95" },
      checkoutUrl: `https://${SHOP}/cart/c/abc123?key=xyz`,
    });
    expect(body.cart).not.toHaveProperty("continueUrl");
  });

  it("gets and updates an existing cart", async () => {
    const { send } = setup();
    const added = await (await send({ action: "add", variantId: ICE })).json();
    const lineId = added.cart.lines[0].id;

    const updated = await (
      await send({ action: "update", cartId: CART_ID, lineId, quantity: 3 })
    ).json();
    expect(updated.cart.itemCount).toBe(3);

    const fetched = await (
      await send({ action: "get", cartId: CART_ID })
    ).json();
    expect(fetched.cart.lines[0].quantity).toBe(3);

    const removed = await (
      await send({ action: "update", cartId: CART_ID, lineId, quantity: 0 })
    ).json();
    expect(removed.cart.lines).toEqual([]);
    expect(removed.cart.checkoutUrl).toBeNull();
  });

  it("returns 404 cart_not_found for an expired cart", async () => {
    const { send } = setup();
    const response = await send({ action: "get", cartId: CART_ID });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("cart_not_found");
  });

  it("returns 422 for an item that isn't in the cart", async () => {
    const { send } = setup();
    await send({ action: "add", variantId: ICE });
    const response = await send({
      action: "update",
      cartId: CART_ID,
      lineId: "gid://shopify/CartLine/missing",
      quantity: 1,
    });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("cart_error");
  });

  it.each([
    ["unknown action", { action: "checkout", cartId: CART_ID }],
    [
      "product instead of variant",
      { action: "add", variantId: "gid://shopify/Product/1" },
    ],
    ["quantity too high", { action: "add", variantId: ICE, quantity: 11 }],
    ["fractional quantity", { action: "add", variantId: ICE, quantity: 1.5 }],
    ["bad cart ID", { action: "get", cartId: "https://evil.example" }],
    ["missing line ID", { action: "update", cartId: CART_ID, quantity: 1 }],
  ])("rejects %s (400)", async (_label, payload) => {
    const { send, store } = setup();
    const response = await send(payload);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_request");
    expect(store.calls).toEqual([]);
  });

  it("rejects malformed JSON", async () => {
    const { send } = setup();
    const response = await send("{nope");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_json");
  });

  it("rate limits per shop and client", async () => {
    const { send } = setup(1);
    expect((await send({ action: "add", variantId: ICE }, "a")).status).toBe(
      200,
    );
    const limited = await send({ action: "add", variantId: ICE }, "a");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
  });

  it("returns 503 when the store is unavailable", async () => {
    const ucp: UcpClient = {
      callTool: async () => {
        throw new UcpRateLimitedError(120_000);
      },
    };
    const response = await handleCartRequest({
      request: new Request("https://app.example.test/api/cart", {
        method: "POST",
        body: JSON.stringify({ action: "add", variantId: ICE }),
      }),
      shopDomain: SHOP,
      clientKey: "k",
      deps: {
        ucp,
        rateLimiter: createRateLimiter({ limit: 10, windowMs: 60_000 }),
      },
    });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("store_unavailable");
  });
});

// --- Routes -----------------------------------------------------------------

type Action = (args: ActionFunctionArgs) => Promise<Response>;
let adminAction: Action;
let adminLoader: () => Response;
let proxyAction: Action;

beforeAll(async () => {
  ({ action: adminAction, loader: adminLoader } =
    await import("../app/routes/api.cart"));
  ({ action: proxyAction } = await import("../app/routes/proxy.cart"));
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
  return `https://app.example.test/proxy/cart?${new URLSearchParams({ ...params, signature })}`;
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

describe("POST /api/cart (admin)", () => {
  it("never reaches the cart without a session token", async () => {
    const response = await call(
      adminAction,
      post("https://app.example.test/api/cart", {
        action: "add",
        variantId: ICE,
      }),
    );
    expect(await response.text()).toContain("app-bridge.js");
  });

  it("rejects GET with 405", () => {
    expect(adminLoader().status).toBe(405);
  });
});

describe("POST /proxy/cart (storefront via app proxy)", () => {
  it("rejects unsigned requests (400)", async () => {
    const response = await call(
      proxyAction,
      post(`https://app.example.test/proxy/cart?shop=${SHOP}`, {
        action: "add",
        variantId: ICE,
      }),
    );
    expect(response.status).toBe(400);
  });

  it("rejects requests signed with the wrong secret (400)", async () => {
    const response = await call(
      proxyAction,
      post(signedProxyUrl("wrong-secret"), { action: "add", variantId: ICE }),
    );
    expect(response.status).toBe(400);
  });

  it("adds to the cart on the verified shop's UCP endpoint", async () => {
    vi.stubEnv("SHOPIFY_API_KEY", "test-client-id");
    vi.stubEnv("SHOPIFY_API_SECRET", TEST_SECRET);
    vi.stubEnv("SHOPIFY_APP_URL", "https://app.example.test");
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_MODEL", "");
    resetEnvCache();
    const store = fakeCartStore(SHOP);
    vi.stubGlobal("fetch", store.fetch);

    const response = await call(
      proxyAction,
      post(signedProxyUrl(), { action: "add", variantId: ICE }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).cart.itemCount).toBe(1);
    const [url, init] = store.fetch.mock.calls[0];
    expect(url).toBe(`https://${SHOP}/api/ucp/mcp`);
    expect(
      JSON.parse(String(init?.body)).params.arguments.meta["ucp-agent"],
    ).toEqual({ profile: "https://app.example.test/api/ucp/agent-profile" });
  });
});
