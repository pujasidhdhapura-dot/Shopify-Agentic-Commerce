import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  isAgentTokenConfigured,
  isLlmConfigured,
  parseEnv,
  resolveAgentProfileUrl,
} from "../app/lib/env.server";

const validEnv = {
  NODE_ENV: "test",
  SHOPIFY_API_KEY: "test-client-id",
  SHOPIFY_API_SECRET: "test-client-secret-value",
  SHOPIFY_APP_URL: "https://app.example.test",
  SCOPES: "write_app_proxy",
};

describe("parseEnv", () => {
  it("accepts a valid environment and applies defaults", () => {
    const env = parseEnv(validEnv);
    expect(env.SHOPIFY_API_KEY).toBe("test-client-id");
    expect(env.ENABLE_DIRECT_CHECKOUT).toBe(false);
    expect(env.UCP_REQUEST_TIMEOUT_MS).toBe(10000);
    expect(isLlmConfigured(env)).toBe(false);
  });

  it("derives the agent profile URL from SHOPIFY_APP_URL by default", () => {
    expect(resolveAgentProfileUrl(parseEnv(validEnv))).toBe(
      "https://app.example.test/api/ucp/agent-profile",
    );
    expect(
      resolveAgentProfileUrl(
        parseEnv({
          ...validEnv,
          UCP_AGENT_PROFILE_URL: "https://agent.example.test/profile.json",
        }),
      ),
    ).toBe("https://agent.example.test/profile.json");
  });

  it("accepts a hosted LLM with an API key", () => {
    const env = parseEnv({
      ...validEnv,
      SHOPIFY_DEV_STORE_DOMAIN: "my-dev-store.myshopify.com",
      LLM_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
      LLM_API_KEY: "llm-key",
      LLM_MODEL: "some-model",
    });
    expect(isLlmConfigured(env)).toBe(true);
  });

  it("accepts a local http LLM without an API key", () => {
    const env = parseEnv({
      ...validEnv,
      LLM_BASE_URL: "http://localhost:11434/v1",
      LLM_MODEL: "local-model",
    });
    expect(isLlmConfigured(env)).toBe(true);
  });

  it("treats empty strings as unset", () => {
    const env = parseEnv({ ...validEnv, LLM_BASE_URL: "", LLM_MODEL: "" });
    expect(env.LLM_BASE_URL).toBeUndefined();
    expect(isLlmConfigured(env)).toBe(false);
  });

  it("requires LLM_BASE_URL and LLM_MODEL together", () => {
    expect(() =>
      parseEnv({ ...validEnv, LLM_BASE_URL: "https://llm.example.test/v1" }),
    ).toThrow(/LLM_MODEL is required/);
    expect(() => parseEnv({ ...validEnv, LLM_MODEL: "m" })).toThrow(
      /LLM_BASE_URL is required/,
    );
  });

  it("requires both agent credentials together and keeps them optional", () => {
    expect(isAgentTokenConfigured(parseEnv(validEnv))).toBe(false);
    expect(
      isAgentTokenConfigured(
        parseEnv({
          ...validEnv,
          SHOPIFY_AGENT_CLIENT_ID: "agent-id",
          SHOPIFY_AGENT_CLIENT_SECRET: "agent-secret",
        }),
      ),
    ).toBe(true);
    expect(() =>
      parseEnv({ ...validEnv, SHOPIFY_AGENT_CLIENT_ID: "agent-id" }),
    ).toThrow(/SHOPIFY_AGENT_CLIENT_SECRET is required/);
    expect(() =>
      parseEnv({ ...validEnv, SHOPIFY_AGENT_CLIENT_SECRET: "agent-secret" }),
    ).toThrow(/SHOPIFY_AGENT_CLIENT_ID is required/);
  });

  it("rejects remote http LLM URLs", () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        LLM_BASE_URL: "http://llm.example.test/v1",
        LLM_MODEL: "m",
      }),
    ).toThrow(/LLM_BASE_URL must use https/);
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
        LLM_API_KEY: "super-secret-llm-key",
        LLM_BASE_URL: "https://llm.example.test/v1",
      });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("SHOPIFY_APP_URL must be a valid URL");
      expect(message).toContain("LLM_MODEL is required");
      expect(message).not.toContain("super-secret-llm-key");
      expect(message).not.toContain("test-client-secret-value");
      expect(message).not.toContain("not-a-url");
    }
  });

  it("rejects ENABLE_DIRECT_CHECKOUT=true", () => {
    expect(() =>
      parseEnv({ ...validEnv, ENABLE_DIRECT_CHECKOUT: "true" }),
    ).toThrow(/ENABLE_DIRECT_CHECKOUT must be false/);
  });

  it("rejects malformed store domains, non-https profile URLs and bad timeouts", () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        SHOPIFY_DEV_STORE_DOMAIN: "https://shop.myshopify.com",
      }),
    ).toThrow(/SHOPIFY_DEV_STORE_DOMAIN/);
    expect(() =>
      parseEnv({
        ...validEnv,
        UCP_AGENT_PROFILE_URL: "http://agent.example.test/profile.json",
      }),
    ).toThrow(/UCP_AGENT_PROFILE_URL must use https/);
    expect(() =>
      parseEnv({ ...validEnv, UCP_REQUEST_TIMEOUT_MS: "50" }),
    ).toThrow(/UCP_REQUEST_TIMEOUT_MS must be at least 1000/);
  });
});
