/**
 * Chat endpoints: the shared handler (validation, rate limiting, errors) and
 * both routes' authentication. Routes use a real `shopifyApp` instance with
 * an in-memory session store so Shopify's own signature checks run.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";
import {
  handleChatRequest,
  type ChatDeps,
} from "../app/lib/chat-handler.server";
import { createRateLimiter } from "../app/lib/rate-limit.server";
import { resetEnvCache } from "../app/lib/env.server";
import {
  createUcpClient,
  UcpRateLimitedError,
  type UcpClient,
} from "../app/services/ucp-client.server";
import { ucpFetchByTool, ucpProduct } from "./helpers";

const TEST_SECRET = "test-app-proxy-secret";
const SHOP = "dev-store.myshopify.com";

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

afterEach(() => resetEnvCache());

// --- Shared handler ---------------------------------------------------------

function depsWith(ucp: UcpClient, limit = 100): ChatDeps {
  return {
    ucp,
    llm: null,
    rateLimiter: createRateLimiter({ limit, windowMs: 60_000 }),
  };
}

function searchUcp(products = [ucpProduct()]) {
  return createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: ucpFetchByTool({
      search_catalog: () => ({ products }),
    }) as unknown as typeof fetch,
  });
}

function chatPost(body: string) {
  return new Request("https://app.example.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

describe("handleChatRequest", () => {
  it("returns the agent reply with a session ID and product cards", async () => {
    const response = await handleChatRequest({
      request: chatPost(JSON.stringify({ message: "snowboard" })),
      shopDomain: SHOP,
      clientKey: "k",
      deps: depsWith(searchUcp()),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ status: "ok", mode: "search_only" });
    expect(body.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.products[0].title).toBe("The Complete Snowboard");
  });

  it("keeps a valid session ID from the client", async () => {
    const sessionId = "0b7f4c2e-4a51-4c1e-9f0e-1d2c3b4a5f60";
    const response = await handleChatRequest({
      request: chatPost(JSON.stringify({ message: "hi", sessionId })),
      shopDomain: SHOP,
      clientKey: "k",
      deps: depsWith(searchUcp()),
    });
    expect((await response.json()).sessionId).toBe(sessionId);
  });

  it.each([
    ["empty string", { message: "" }, "message must not be empty"],
    ["whitespace only", { message: "   " }, "message must not be empty"],
    ["missing message", {}, "message is required"],
    ["non-string message", { message: 42 }, "message must be a string"],
    ["too long", { message: "x".repeat(4001) }, "at most 4000"],
    ["bad session ID", { message: "hi", sessionId: "abc" }, "UUID"],
    [
      "bad history role",
      { message: "hi", history: [{ role: "system", content: "x" }] },
      "Invalid enum value",
    ],
    [
      "bad cart ID",
      { message: "hi", cartId: "https://evil.example/cart" },
      "cartId must be",
    ],
    [
      "too much history",
      {
        message: "hi",
        history: Array.from({ length: 21 }, () => ({
          role: "user",
          content: "x",
        })),
      },
      "at most 20",
    ],
  ])("rejects %s", async (_label, payload, expected) => {
    const response = await handleChatRequest({
      request: chatPost(JSON.stringify(payload)),
      shopDomain: SHOP,
      clientKey: "k",
      deps: depsWith(searchUcp()),
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.message).toContain(expected);
  });

  it("rejects malformed JSON", async () => {
    const response = await handleChatRequest({
      request: chatPost("{not json"),
      shopDomain: SHOP,
      clientKey: "k",
      deps: depsWith(searchUcp()),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_json");
  });

  it("rate limits per shop and client", async () => {
    const deps = depsWith(searchUcp(), 1);
    const send = (clientKey: string) =>
      handleChatRequest({
        request: chatPost(JSON.stringify({ message: "hi" })),
        shopDomain: SHOP,
        clientKey,
        deps,
      });
    expect((await send("a")).status).toBe(200);
    const limited = await send("a");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect((await send("b")).status).toBe(200);
  });

  it("returns 503 when the store is unavailable", async () => {
    const ucp: UcpClient = {
      callTool: async () => {
        throw new UcpRateLimitedError(120_000);
      },
    };
    const response = await handleChatRequest({
      request: chatPost(JSON.stringify({ message: "hi" })),
      shopDomain: SHOP,
      clientKey: "k",
      deps: depsWith(ucp),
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
    await import("../app/routes/api.chat"));
  ({ action: proxyAction } = await import("../app/routes/proxy.chat"));
});

async function call(action: Action, request: Request): Promise<Response> {
  try {
    return await action({
      request,
      params: {},
      context: {},
    } as unknown as ActionFunctionArgs);
  } catch (thrown) {
    // Shopify's authenticate helpers reject by throwing a Response.
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

function signedProxyUrl(params: Record<string, string>, secret = TEST_SECRET) {
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("");
  const signature = createHmac("sha256", secret).update(message).digest("hex");
  const query = new URLSearchParams({ ...params, signature });
  return `https://app.example.test/proxy/chat?${query}`;
}

const proxyParams = () => ({
  shop: SHOP,
  logged_in_customer_id: "",
  path_prefix: "/apps/agent",
  timestamp: String(Math.floor(Date.now() / 1000)),
});

function proxyPost(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": "203.0.113.7",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/chat (admin)", () => {
  it("never reaches the agent without a session token (App Bridge bounce page)", async () => {
    const response = await call(
      adminAction,
      chatPost(JSON.stringify({ message: "hi" })),
    );
    expect(response.headers.get("Content-Type") ?? "").not.toContain(
      "application/json",
    );
    expect(await response.text()).toContain("app-bridge.js");
  });

  it("rejects an invalid session token (401)", async () => {
    const request = chatPost(JSON.stringify({ message: "hi" }));
    request.headers.set("Authorization", "Bearer not-a-valid-token");
    const response = await call(adminAction, request);
    expect(response.status).toBe(401);
  });

  it("rejects GET with 405", () => {
    const response = adminLoader();
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("POST /proxy/chat (storefront via app proxy)", () => {
  it("rejects unsigned requests (400)", async () => {
    const response = await call(
      proxyAction,
      proxyPost(`https://app.example.test/proxy/chat?shop=${SHOP}`, {
        message: "hi",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("rejects requests signed with the wrong secret (400)", async () => {
    const response = await call(
      proxyAction,
      proxyPost(signedProxyUrl(proxyParams(), "wrong-secret"), {
        message: "hi",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("answers correctly signed requests using the verified shop", async () => {
    vi.stubEnv("SHOPIFY_API_KEY", "test-client-id");
    vi.stubEnv("SHOPIFY_API_SECRET", TEST_SECRET);
    vi.stubEnv("SHOPIFY_APP_URL", "https://app.example.test");
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_MODEL", "");
    resetEnvCache();
    const fetchMock = ucpFetchByTool({
      search_catalog: () => ({ products: [ucpProduct()] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await call(
      proxyAction,
      proxyPost(signedProxyUrl(proxyParams()), { message: "snowboard" }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.products[0].title).toBe("The Complete Snowboard");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://${SHOP}/api/ucp/mcp`);
    expect(
      JSON.parse(String(init?.body)).params.arguments.meta["ucp-agent"],
    ).toEqual({ profile: "https://app.example.test/api/ucp/agent-profile" });
    vi.unstubAllGlobals();
  });
});
