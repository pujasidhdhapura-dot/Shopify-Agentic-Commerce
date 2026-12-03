import { describe, expect, it, vi } from "vitest";
import {
  createUcpClient,
  parseRetryAfter,
  toolGroup,
  UcpHttpError,
  UcpRateLimitedError,
  UcpToolError,
} from "../app/services/ucp-client.server";
import { logger } from "../app/lib/logger.server";
import { rpcResult } from "./helpers";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

const PROFILE = "https://app.example.test/api/ucp/agent-profile";

function client(fetchImpl: typeof fetch, extra = {}) {
  return createUcpClient({
    shopDomain: "dev-store.myshopify.com",
    agentProfileUrl: PROFILE,
    fetch: fetchImpl,
    sleep: async () => {},
    cooldowns: new Map(),
    ...extra,
  });
}

describe("createUcpClient", () => {
  it("posts a JSON-RPC tools/call with the agent profile and returns structuredContent", async () => {
    const fetchMock = vi.fn(async () => rpcResult({ products: [] }));
    const result = await client(fetchMock as typeof fetch).callTool(
      "search_catalog",
      { catalog: { query: "snowboard" } },
    );

    expect(result).toEqual({ products: [] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://dev-store.myshopify.com/api/ucp/mcp");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        name: "search_catalog",
        arguments: {
          catalog: { query: "snowboard" },
          meta: { "ucp-agent": { profile: PROFILE } },
        },
      },
    });
  });

  it("rejects shop domains with a protocol or path", () => {
    expect(() =>
      createUcpClient({
        shopDomain: "https://dev-store.myshopify.com",
        agentProfileUrl: PROFILE,
      }),
    ).toThrow(/bare domain/);
  });

  it("surfaces JSON-RPC errors as UcpToolError", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            error: {
              code: -32602,
              message: "Invalid params",
              data: "Tool not found: ask_business",
            },
          }),
        ),
    );
    const error = await client(fetchMock as typeof fetch)
      .callTool<never>("ask_business", {})
      .catch((e: unknown) => e as UcpHttpError & UcpRateLimitedError);
    expect(error).toBeInstanceOf(UcpToolError);
    expect(error).toMatchObject({
      tool: "ask_business",
      code: -32602,
      message: "ask_business: Invalid params (Tool not found: ask_business)",
    });
  });

  it("surfaces isError tool results", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              content: [{ type: "text", text: "bad id" }],
            },
          }),
        ),
    );
    await expect(
      client(fetchMock as typeof fetch).callTool("get_product", {}),
    ).rejects.toBeInstanceOf(UcpToolError);
  });

  it("keeps the business message codes from isError results", async () => {
    const structuredContent = {
      messages: [
        {
          type: "error",
          code: "cart_not_found",
          content: "The requested cart does not exist",
        },
      ],
    };
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              content: [
                { type: "text", text: JSON.stringify(structuredContent) },
              ],
            },
          }),
        ),
    );
    const error = await client(fetchMock as typeof fetch)
      .callTool("get_cart", { id: "x" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UcpToolError);
    expect((error as UcpToolError).hasMessageCode("cart_not_found")).toBe(true);
    expect((error as UcpToolError).message).toBe(
      "get_cart: The requested cart does not exist",
    );
  });

  it("treats redirects (e.g. a password page) and non-2xx as UcpHttpError", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { Location: "/password" } }),
    );
    const error = await client(fetchMock as typeof fetch)
      .callTool<never>("search_catalog", {})
      .catch((e: unknown) => e as UcpHttpError & UcpRateLimitedError);
    expect(error).toBeInstanceOf(UcpHttpError);
    expect(error.status).toBe(302);
  });

  it("retries once after a short Retry-After on 429", async () => {
    const sleep = vi.fn(async () => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
      )
      .mockResolvedValueOnce(rpcResult({ ok: true }));

    const result = await client(fetchMock as unknown as typeof fetch, {
      sleep,
    }).callTool("search_catalog", {});

    expect(result).toEqual({ ok: true });
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up on 429 when Retry-After is too long", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
    );
    const error = await client(fetchMock as typeof fetch)
      .callTool<never>("search_catalog", {})
      .catch((e: unknown) => e as UcpHttpError & UcpRateLimitedError);
    expect(error).toBeInstanceOf(UcpRateLimitedError);
    expect(error.retryAfterMs).toBe(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("logs the 429's request IDs for Shopify Support, without the request body", async () => {
    const warn = vi.spyOn(logger, "warn");
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 429,
          headers: {
            "Retry-After": "379",
            "x-request-id": "req-123",
            "cf-ray": "ray-456",
            date: "Wed, 02 Dec 2026 09:53:41 GMT",
            "x-dc": "gcp-asia-southeast1",
            "set-cookie": "secret=1",
          },
        }),
    );
    await client(fetchMock as typeof fetch)
      .callTool("create_checkout", {
        checkout: { cart_id: "gid://shopify/Cart/x?key=SECRET" },
      })
      .catch(() => undefined);
    expect(warn).toHaveBeenCalledWith("ucp.rate_limited", {
      tool: "create_checkout",
      tier: "anonymous",
      status: 429,
      retryAfter: "379",
      requestId: "req-123",
      cfRay: "ray-456",
      date: "Wed, 02 Dec 2026 09:53:41 GMT",
      dataCenter: "gcp-asia-southeast1",
      apiVersion: undefined,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET|secret=1/);
    warn.mockRestore();
  });

  it("stops calling the store until Retry-After has passed", async () => {
    let time = 1_000_000;
    const cooldowns = new Map<string, number>();
    const fetchMock = vi.fn(async () =>
      fetchMock.mock.calls.length === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": "379" } })
        : rpcResult({ id: "x" }),
    );
    const ucp = client(fetchMock as typeof fetch, {
      cooldowns,
      now: () => time,
    });

    await expect(ucp.callTool("create_checkout", {})).rejects.toBeInstanceOf(
      UcpRateLimitedError,
    );
    // Same MCP server (checkout) during the wait: no request, remaining time.
    time += 60_000;
    const blocked = (await ucp
      .callTool("update_checkout", {})
      .catch((e: unknown) => e)) as UcpRateLimitedError;
    expect(blocked).toBeInstanceOf(UcpRateLimitedError);
    expect(blocked.retryAfterMs).toBe(319_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Other servers (cart) aren't blocked.
    await ucp.callTool("get_cart", {});
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After the wait, checkout calls go through again.
    time += 320_000;
    await ucp.callTool("update_checkout", {});
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps waits separate per shop", async () => {
    const cooldowns = new Map<string, number>();
    const limited = vi.fn(
      async () =>
        new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
    );
    await client(limited as typeof fetch, { cooldowns })
      .callTool("create_checkout", {})
      .catch(() => undefined);
    const ok = vi.fn(async () => rpcResult({ id: "x" }));
    await createUcpClient({
      shopDomain: "other-store.myshopify.com",
      agentProfileUrl: PROFILE,
      fetch: ok as typeof fetch,
      cooldowns,
    }).callTool("create_checkout", {});
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("groups tools by MCP server", () => {
    expect(toolGroup("create_checkout")).toBe("checkout");
    expect(toolGroup("update_checkout")).toBe("checkout");
    expect(toolGroup("get_cart")).toBe("cart");
    expect(toolGroup("search_catalog")).toBe("catalog");
    expect(toolGroup("get_product")).toBe("catalog");
    expect(toolGroup("ask_business")).toBe("ask_business");
  });

  it("reports timeouts and network failures as UcpHttpError", async () => {
    const timeout = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(
      client(timeout as typeof fetch, { timeoutMs: 1234 }).callTool(
        "search_catalog",
        {},
      ),
    ).rejects.toThrow(/did not respond within 1234 ms/);

    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(
      client(offline as typeof fetch).callTool("search_catalog", {}),
    ).rejects.toThrow(/could not reach the store/);
  });
});

describe("createUcpClient Token tier", () => {
  const tokens = (token = "tok-1") => ({
    getToken: vi.fn(async () => token),
    invalidate: vi.fn(),
  });
  const headersOf = (fetchMock: ReturnType<typeof vi.fn>, call = 0) =>
    new Headers(
      (fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1]
        .headers as Record<string, string>,
    );

  it("sends the bearer token and Shopify-Buyer-IP on every call", async () => {
    const fetchMock = vi.fn(async () => rpcResult({}));
    const auth = { tokens: tokens(), buyerIp: "203.0.113.7" };
    await client(fetchMock as typeof fetch, { auth }).callTool("get_cart", {});
    const headers = headersOf(fetchMock);
    expect(headers.get("Authorization")).toBe("Bearer tok-1");
    expect(headers.get("Shopify-Buyer-IP")).toBe("203.0.113.7");
  });

  it("stays anonymous without a valid buyer IP", async () => {
    const fetchMock = vi.fn(async () => rpcResult({}));
    const auth = { tokens: tokens(), buyerIp: "unknown" };
    await client(fetchMock as typeof fetch, { auth }).callTool("get_cart", {});
    expect(headersOf(fetchMock).get("Authorization")).toBeNull();
    expect(auth.tokens.getToken).not.toHaveBeenCalled();
  });

  it("falls back to anonymous when no token can be fetched", async () => {
    const fetchMock = vi.fn(async () => rpcResult({}));
    const auth = {
      tokens: {
        getToken: vi.fn(async () => {
          throw new Error("down");
        }),
        invalidate: vi.fn(),
      },
      buyerIp: "203.0.113.7",
    };
    await client(fetchMock as typeof fetch, { auth }).callTool("get_cart", {});
    const headers = headersOf(fetchMock);
    expect(headers.get("Authorization")).toBeNull();
    expect(headers.get("Shopify-Buyer-IP")).toBeNull();
  });

  it("renews the token once after HTTP 401", async () => {
    const fetchMock = vi.fn(async () =>
      fetchMock.mock.calls.length === 1
        ? new Response(null, { status: 401 })
        : rpcResult({ ok: true }),
    );
    const auth = { tokens: tokens(), buyerIp: "203.0.113.7" };
    const result = await client(fetchMock as typeof fetch, { auth }).callTool(
      "get_cart",
      {},
    );
    expect(result).toEqual({ ok: true });
    expect(auth.tokens.invalidate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps Token-tier waits per buyer and never logs the IP", async () => {
    const cooldowns = new Map<string, number>();
    const warn = vi.spyOn(logger, "warn");
    const fetchMock = vi.fn(async () =>
      fetchMock.mock.calls.length === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": "300" } })
        : rpcResult({}),
    );
    const make = (buyerIp: string) =>
      client(fetchMock as typeof fetch, {
        cooldowns,
        auth: { tokens: tokens(), buyerIp },
      });

    await expect(
      make("203.0.113.7").callTool("update_checkout", {}),
    ).rejects.toBeInstanceOf(UcpRateLimitedError);
    // Same buyer: blocked without a request.
    await expect(
      make("203.0.113.7").callTool("update_checkout", {}),
    ).rejects.toBeInstanceOf(UcpRateLimitedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Another buyer: goes through.
    await make("198.51.100.2").callTool("update_checkout", {});
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect([...cooldowns.keys()].join()).not.toContain("203.0.113.7");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("203.0.113.7");
    expect(warn).toHaveBeenCalledWith(
      "ucp.rate_limited",
      expect.objectContaining({ tier: "token" }),
    );
    warn.mockRestore();
  });
});

describe("parseRetryAfter", () => {
  it("parses seconds and HTTP dates", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("garbage")).toBeUndefined();
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(parseRetryAfter("Mon, 30 Nov 2026 12:00:05 GMT", now)).toBe(5000);
  });
});
