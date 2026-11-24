import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  isUcpConfigured,
  parseEnv,
} from "../app/lib/env.server";

const validEnv = {
  NODE_ENV: "test",
  SHOPIFY_API_KEY: "test-client-id",
  SHOPIFY_API_SECRET: "test-client-secret-value",
  SHOPIFY_APP_URL: "https://app.example.test",
  SCOPES: "write_products",
};

describe("parseEnv", () => {
  it("accepts a valid environment and applies defaults", () => {
    const env = parseEnv(validEnv);
    expect(env.SHOPIFY_API_KEY).toBe("test-client-id");
    expect(env.ENABLE_DIRECT_CHECKOUT).toBe(false);
    expect(isUcpConfigured(env)).toBe(false);
  });

  it("accepts optional UCP and project variables when well-formed", () => {
    const env = parseEnv({
      ...validEnv,
      SHOPIFY_DEV_STORE_DOMAIN: "my-dev-store.myshopify.com",
      UCP_AGENT_PROFILE_URL: "https://agent.example.test/profile.json",
      UCP_CLIENT_ID: "ucp-id",
      UCP_CLIENT_SECRET: "ucp-secret",
      UCP_TOKEN_ENDPOINT: "https://auth.example.test/token",
      ENABLE_DIRECT_CHECKOUT: "false",
      DATABASE_URL: "file:dev.sqlite",
    });
    expect(isUcpConfigured(env)).toBe(true);
  });

  it("treats empty strings as unset", () => {
    const env = parseEnv({
      ...validEnv,
      UCP_CLIENT_ID: "",
      UCP_CLIENT_SECRET: "",
    });
    expect(env.UCP_CLIENT_ID).toBeUndefined();
  });

  it("fails with a clear error naming every missing required variable", () => {
    const run = () => parseEnv({ NODE_ENV: "test" });
    expect(run).toThrow(EnvValidationError);
    try {
      run();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("SHOPIFY_API_KEY is required");
      expect(message).toContain("SHOPIFY_API_SECRET is required");
      expect(message).toContain("SHOPIFY_APP_URL is required");
      expect(message).toContain("shopify app dev");
    }
  });

  it("never includes secret values in the error message", () => {
    try {
      parseEnv({
        ...validEnv,
        SHOPIFY_APP_URL: "not-a-url",
        UCP_CLIENT_SECRET: "super-secret-ucp-value",
      });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("SHOPIFY_APP_URL must be a valid URL");
      expect(message).toContain("UCP_CLIENT_ID is required");
      expect(message).not.toContain("super-secret-ucp-value");
      expect(message).not.toContain("test-client-secret-value");
      expect(message).not.toContain("not-a-url");
    }
  });

  it("rejects ENABLE_DIRECT_CHECKOUT=true in this phase", () => {
    expect(() =>
      parseEnv({ ...validEnv, ENABLE_DIRECT_CHECKOUT: "true" }),
    ).toThrow(/ENABLE_DIRECT_CHECKOUT must be false/);
  });

  it("rejects malformed store domains and non-https UCP URLs", () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        SHOPIFY_DEV_STORE_DOMAIN: "https://shop.myshopify.com",
      }),
    ).toThrow(/SHOPIFY_DEV_STORE_DOMAIN/);
    expect(() =>
      parseEnv({
        ...validEnv,
        UCP_TOKEN_ENDPOINT: "http://auth.example.test/token",
      }),
    ).toThrow(/UCP_TOKEN_ENDPOINT must use https/);
  });
});
