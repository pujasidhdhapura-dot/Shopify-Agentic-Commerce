/**
 * Uses a real `shopifyApp` instance (with an in-memory session store instead
 * of Prisma) so Shopify's own HMAC validation runs. No network calls.
 */
import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";

const TEST_SECRET = "test-webhook-client-secret";

vi.mock("../app/shopify.server", async () => {
  await import("@shopify/shopify-app-react-router/adapters/node");
  const { shopifyApp, ApiVersion } =
    await import("@shopify/shopify-app-react-router/server");
  const sessionStorage = {
    storeSession: async () => true,
    loadSession: async () => undefined,
    deleteSession: async () => true,
    deleteSessions: async () => true,
    findSessionsByShop: async () => [],
  };
  const app = shopifyApp({
    apiKey: "test-client-id",
    apiSecretKey: TEST_SECRET,
    apiVersion: ApiVersion.July26,
    appUrl: "https://app.example.test",
    scopes: [],
    sessionStorage,
    isTesting: true,
    logger: { level: 0 },
  });
  return { authenticate: app.authenticate };
});

vi.mock("../app/lib/logger.server", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../app/lib/logger.server")>();
  return { ...original, logger: original.createLogger({ sink: () => {} }) };
});

let action: (args: ActionFunctionArgs) => Promise<Response>;

beforeAll(async () => {
  ({ action } = await import("../app/routes/api.webhooks.orders"));
});

const body = JSON.stringify({ id: 1234567890 });

function shopifyHeaders(hmac: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Shopify-Hmac-Sha256": hmac,
    "X-Shopify-Topic": "orders/create",
    "X-Shopify-Shop-Domain": "test-shop.myshopify.com",
    "X-Shopify-API-Version": "2026-07",
    "X-Shopify-Webhook-Id": "b54557e4-bdd9-4b37-8a5f-bf7d70bcd043",
  };
}

async function callAction(init: RequestInit): Promise<Response> {
  const request = new Request(
    "https://app.example.test/api/webhooks/orders",
    init,
  );
  try {
    return await action({
      request,
      params: {},
      context: {},
    } as ActionFunctionArgs);
  } catch (thrown) {
    // authenticate.webhook rejects by throwing a Response.
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

const sign = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(payload, "utf8").digest("base64");

describe("POST /api/webhooks/orders", () => {
  it("rejects requests without Shopify webhook headers", async () => {
    const response = await callAction({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(response.status).toBe(400);
  });

  it("rejects requests with an invalid HMAC signature (401)", async () => {
    const response = await callAction({
      method: "POST",
      headers: shopifyHeaders(sign(body, "wrong-secret")),
      body,
    });
    expect(response.status).toBe(401);
  });

  it("rejects a valid signature when the body was tampered with (401)", async () => {
    const response = await callAction({
      method: "POST",
      headers: shopifyHeaders(sign(body, TEST_SECRET)),
      body: JSON.stringify({ id: 1 }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects non-POST requests (405)", async () => {
    const response = await callAction({ method: "PUT", body });
    expect(response.status).toBe(405);
  });

  it("accepts a correctly signed request without processing it (200)", async () => {
    const response = await callAction({
      method: "POST",
      headers: shopifyHeaders(sign(body, TEST_SECRET)),
      body,
    });
    expect(response.status).toBe(200);
  });
});
