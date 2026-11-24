import { describe, expect, it } from "vitest";
import { createLogger, redact, REDACTED } from "../app/lib/logger.server";

function captureLogger() {
  const lines: string[] = [];
  const log = createLogger({
    level: "debug",
    sink: (_level, line) => lines.push(line),
  });
  return { log, lines, last: () => JSON.parse(lines.at(-1)!) };
}

describe("redact", () => {
  it("redacts secret keys regardless of casing or separators", () => {
    const result = redact({
      token: "t1",
      accessToken: "t2",
      access_token: "t3",
      clientSecret: "s1",
      apiKey: "k1",
      "X-Api-Key": "k2",
      password: "p1",
      authorization: "Bearer abc",
      cookie: "a=b",
      "set-cookie": "c=d",
    }) as Record<string, unknown>;

    for (const value of Object.values(result)) {
      expect(value).toBe(REDACTED);
    }
  });

  it("redacts nested values and buyer personal data", () => {
    const result = redact({
      request: { headers: { Authorization: "Bearer abc.def" } },
      buyer: {
        email: "buyer@example.com",
        phone: "+15555550100",
        country: "US",
      },
      items: [{ refreshToken: "r1", quantity: 2 }],
    }) as {
      request: { headers: Record<string, unknown> };
      buyer: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
    };

    expect(result.request.headers.Authorization).toBe(REDACTED);
    expect(result.buyer.email).toBe(REDACTED);
    expect(result.buyer.phone).toBe(REDACTED);
    expect(result.buyer.country).toBe("US");
    expect(result.items[0].refreshToken).toBe(REDACTED);
    expect(result.items[0].quantity).toBe(2);
  });

  it("masks bearer tokens inside free-text strings", () => {
    expect(redact("upstream said: Bearer eyJhbGciOi.payload.sig")).toBe(
      `upstream said: Bearer ${REDACTED}`,
    );
  });

  it("handles circular references", () => {
    const value: Record<string, unknown> = { name: "loop" };
    value.self = value;
    expect(redact(value)).toEqual({ name: "loop", self: "[Circular]" });
  });
});

describe("createLogger", () => {
  it("writes structured JSON with secrets redacted and non-secrets visible", () => {
    const { log, last, lines } = captureLogger();
    log.info("ucp.token.fetched", {
      clientId: "public-client-id",
      clientSecret: "very-secret",
      accessToken: "eyJ.secret.token",
      shop: "dev-store.myshopify.com",
      durationMs: 42,
    });

    const entry = last();
    expect(entry.level).toBe("info");
    expect(entry.message).toBe("ucp.token.fetched");
    expect(typeof entry.timestamp).toBe("string");
    expect(entry.clientSecret).toBe(REDACTED);
    expect(entry.accessToken).toBe(REDACTED);
    expect(entry.clientId).toBe("public-client-id");
    expect(entry.shop).toBe("dev-store.myshopify.com");
    expect(entry.durationMs).toBe(42);
    expect(lines.join("\n")).not.toContain("very-secret");
    expect(lines.join("\n")).not.toContain("eyJ.secret.token");
  });

  it("redacts child-logger bindings and error messages", () => {
    const { log, last } = captureLogger();
    log
      .child({ requestId: "req-1", apiKey: "k" })
      .error("failed", { error: new Error("401 with Bearer abc123") });

    const entry = last();
    expect(entry.requestId).toBe("req-1");
    expect(entry.apiKey).toBe(REDACTED);
    expect(entry.error).toEqual({
      name: "Error",
      message: `401 with Bearer ${REDACTED}`,
    });
  });

  it("respects the minimum level", () => {
    const lines: string[] = [];
    const log = createLogger({
      level: "warn",
      sink: (_l, line) => lines.push(line),
    });
    log.info("hidden");
    log.warn("shown");
    expect(lines).toHaveLength(1);
  });
});
