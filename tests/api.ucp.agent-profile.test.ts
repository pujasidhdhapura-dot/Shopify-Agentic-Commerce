import { describe, expect, it } from "vitest";
import { loader } from "../app/routes/api.ucp.agent-profile";

describe("GET /api/ucp/agent-profile", () => {
  it("serves a UCP 2026-08-25 profile with the catalog, ask, cart and checkout capabilities", async () => {
    const response = loader();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");

    const body = await response.json();
    expect(body.ucp.version).toBe("2026-08-25");
    expect(Object.keys(body.ucp.services).sort()).toEqual([
      "dev.ucp.common",
      "dev.ucp.shopping",
    ]);
    for (const service of Object.values(body.ucp.services) as Array<
      Array<{ transport: string; version: string }>
    >) {
      expect(service[0].transport).toBe("mcp");
      expect(service[0].version).toBe("2026-08-25");
    }
    expect(Object.keys(body.ucp.capabilities).sort()).toEqual([
      "dev.shopify.catalog",
      "dev.ucp.common.ask",
      "dev.ucp.shopping.cart",
      "dev.ucp.shopping.catalog.lookup",
      "dev.ucp.shopping.catalog.search",
      "dev.ucp.shopping.checkout",
      "dev.ucp.shopping.discount",
      "dev.ucp.shopping.fulfillment",
    ]);
    // Extensions name the capabilities they extend, as in the store's profile.
    for (const name of [
      "dev.ucp.shopping.discount",
      "dev.ucp.shopping.fulfillment",
    ]) {
      expect(body.ucp.capabilities[name][0].extends).toEqual([
        "dev.ucp.shopping.checkout",
        "dev.ucp.shopping.cart",
      ]);
    }
    // No payment handlers: the shopper pays on the store's own checkout.
    expect(body.ucp.payment_handlers).toEqual({});
  });

  it("contains no secrets or signing keys", async () => {
    const text = JSON.stringify(await loader().json());
    expect(text).not.toMatch(/secret|token|private|signing_keys/i);
  });
});
