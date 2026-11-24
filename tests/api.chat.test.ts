import { describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";
import { action, loader } from "../app/routes/api.chat";
import { AGENT_SESSION_COOKIE } from "../app/lib/session.server";

// Keep test output clean; the logger is exercised in its own test file.
vi.mock("../app/lib/logger.server", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../app/lib/logger.server")>();
  return { ...original, logger: original.createLogger({ sink: () => {} }) };
});

function post(body: string, headers: Record<string, string> = {}) {
  const request = new Request("https://app.example.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
  return action({ request, params: {}, context: {} } as ActionFunctionArgs);
}

describe("POST /api/chat", () => {
  it("accepts a valid message and returns the placeholder reply", async () => {
    const response = await post(
      JSON.stringify({ message: "Find me a snowboard" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "not_implemented",
      message: "Agentic commerce flow is not implemented yet.",
    });
    expect(response.headers.get("Set-Cookie")).toContain(
      `${AGENT_SESSION_COOKIE}=`,
    );
  });

  it("reuses an existing anonymous session", async () => {
    const sessionId = "0b7f4c2e-4a51-4c1e-9f0e-1d2c3b4a5f60";
    const response = await post(JSON.stringify({ message: "hi" }), {
      Cookie: `${AGENT_SESSION_COOKIE}=${sessionId}`,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });

  it.each([
    ["empty string", { message: "" }, "message must not be empty"],
    ["whitespace only", { message: "   " }, "message must not be empty"],
    ["missing message", {}, "message is required"],
    ["non-string message", { message: 42 }, "message must be a string"],
    ["too long", { message: "x".repeat(4001) }, "at most 4000"],
  ])("rejects %s", async (_label, payload, expected) => {
    const response = await post(JSON.stringify(payload));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.status).toBe("error");
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.message).toContain(expected);
  });

  it("rejects malformed JSON", async () => {
    const response = await post("{not json");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("invalid_json");
  });

  it("rejects GET with 405", async () => {
    const response = loader();
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});
