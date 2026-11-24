import { describe, expect, it } from "vitest";
import { loader } from "../app/routes/api.ucp.agent-profile";

describe("GET /api/ucp/agent-profile", () => {
  it("returns the not-configured placeholder", async () => {
    const response = loader();

    expect(response.status).toBe(501);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      status: "not_configured",
      message: "The UCP agent profile is not configured yet.",
      docs: "https://shopify.dev/docs/agents/profiles",
    });
  });
});
