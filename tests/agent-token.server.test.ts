import { describe, expect, it, vi } from "vitest";
import {
  AgentTokenError,
  createAgentTokenProvider,
  TOKEN_ENDPOINT,
} from "../app/services/agent-token.server";
import { buyerIpFrom } from "../app/lib/buyer-ip.server";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

/** Unsigned test JWT whose payload has `exp` (seconds). */
function jwt(expSeconds: number, tag = "a") {
  const enc = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc({ exp: expSeconds, tag })}.sig`;
}

const tokenResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("createAgentTokenProvider", () => {
  it("exchanges client credentials and reuses the token until shortly before exp", async () => {
    let time = 1_000_000_000_000;
    const tokens = [jwt(time / 1000 + 3600, "a"), jwt(time / 1000 + 7200, "b")];
    const fetchMock = vi.fn(async () =>
      tokenResponse({ access_token: tokens[fetchMock.mock.calls.length - 1] }),
    );
    const provider = createAgentTokenProvider({
      clientId: "id-1",
      clientSecret: "secret-1",
      fetch: fetchMock as typeof fetch,
      now: () => time,
    });

    expect(await provider.getToken()).toBe(tokens[0]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(TOKEN_ENDPOINT);
    expect(JSON.parse(String(init.body))).toEqual({
      client_id: "id-1",
      client_secret: "secret-1",
      grant_type: "client_credentials",
    });

    time += 50 * 60_000; // 50 min: still valid
    expect(await provider.getToken()).toBe(tokens[0]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    time += 6 * 60_000; // 56 min: inside the 5-minute renewal window
    expect(await provider.getToken()).toBe(tokens[1]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one request between concurrent callers and refetches after invalidate", async () => {
    const fetchMock = vi.fn(async () =>
      tokenResponse({ access_token: "opaque", expires_in: 3600 }),
    );
    const provider = createAgentTokenProvider({
      clientId: "id",
      clientSecret: "s",
      fetch: fetchMock as typeof fetch,
    });
    await Promise.all([provider.getToken(), provider.getToken()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    provider.invalidate();
    await provider.getToken();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails without leaking the secret", async () => {
    const provider = createAgentTokenProvider({
      clientId: "id",
      clientSecret: "super-secret-value",
      fetch: vi.fn(async () =>
        tokenResponse({ error: "invalid_client" }, 401),
      ) as typeof fetch,
    });
    const error = (await provider
      .getToken()
      .catch((e: unknown) => e)) as AgentTokenError;
    expect(error).toBeInstanceOf(AgentTokenError);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain("super-secret-value");
  });

  it("rejects responses without an access token", async () => {
    const provider = createAgentTokenProvider({
      clientId: "id",
      clientSecret: "s",
      fetch: vi.fn(async () => tokenResponse({})) as typeof fetch,
    });
    await expect(provider.getToken()).rejects.toThrow(/no access_token/);
  });
});

describe("buyerIpFrom", () => {
  const req = (xff?: string) =>
    new Request("https://app.test/proxy/chat", {
      headers: xff ? { "X-Forwarded-For": xff } : {},
    });

  it("takes the first X-Forwarded-For address when it is a valid IP", () => {
    expect(buyerIpFrom(req("203.0.113.7, 10.0.0.1"))).toBe("203.0.113.7");
    expect(buyerIpFrom(req("2001:db8::1"))).toBe("2001:db8::1");
  });

  it("returns undefined for missing or invalid values", () => {
    expect(buyerIpFrom(req())).toBeUndefined();
    expect(buyerIpFrom(req("unknown"))).toBeUndefined();
    expect(buyerIpFrom(req("203.0.113.7:443"))).toBeUndefined();
  });
});
