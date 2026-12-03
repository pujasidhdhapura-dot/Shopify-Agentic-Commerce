/**
 * Server-side environment validation.
 *
 * - Call `getEnv()` from server code (loaders, actions, services). Never import
 *   this module from client components; it is `.server.ts` so React Router
 *   keeps it out of the browser bundle.
 * - Error messages name the variables that are wrong and why, but NEVER
 *   include their values.
 *
 * Only the variables the Shopify React Router template needs are required.
 * The agent works without an LLM (it then searches with the buyer's message
 * as-is), so the LLM_* variables are optional but must be set together.
 */
import { z } from "zod";

/** Treat empty strings (common in .env files) as "not set". */
const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const optionalHttpsUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .url("must be a valid URL")
    .refine((value) => value.startsWith("https://"), "must use https://")
    .optional(),
);

const booleanFlag = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"], {
      errorMap: () => ({ message: 'must be "true" or "false"' }),
    })
    .default("false")
    .transform((value) => value === "true"),
);

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),

    // --- Shopify React Router template (injected by `shopify app dev`) ---
    SHOPIFY_API_KEY: z
      .string({ required_error: "is required (the app's client ID)" })
      .min(1, "is required (the app's client ID)"),
    SHOPIFY_API_SECRET: z
      .string({ required_error: "is required (the app's client secret)" })
      .min(1, "is required (the app's client secret)"),
    SHOPIFY_APP_URL: z
      .string({ required_error: "is required (the public app URL)" })
      .url("must be a valid URL"),
    SCOPES: optionalString,
    SHOP_CUSTOM_DOMAIN: optionalString,

    // --- Project configuration ---
    SHOPIFY_DEV_STORE_DOMAIN: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(
          /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/,
          "must be a *.myshopify.com domain without protocol",
        )
        .optional(),
    ),
    DATABASE_URL: optionalString,
    LOG_LEVEL: z.preprocess(
      emptyToUndefined,
      z.enum(["debug", "info", "warn", "error"]).optional(),
    ),

    // --- UCP (store's own /api/ucp/mcp endpoint) ---
    // Public HTTPS URL of this agent's UCP profile. Defaults to the profile
    // this app serves at `${SHOPIFY_APP_URL}/api/ucp/agent-profile`.
    UCP_AGENT_PROFILE_URL: optionalHttpsUrl,
    UCP_REQUEST_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ invalid_type_error: "must be a number" })
        .int("must be a whole number")
        .min(1000, "must be at least 1000")
        .max(60000, "must be at most 60000")
        .default(10000),
    ),
    ENABLE_DIRECT_CHECKOUT: booleanFlag,
    // Token tier: Dev Dashboard -> Agents -> Agent identities. Both or neither.
    SHOPIFY_AGENT_CLIENT_ID: optionalString,
    SHOPIFY_AGENT_CLIENT_SECRET: optionalString,

    // --- LLM (any OpenAI-compatible chat completions API) ---
    // e.g. Gemini: https://generativelanguage.googleapis.com/v1beta/openai
    //      Ollama: http://localhost:11434/v1
    LLM_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.string().url("must be a valid URL").optional(),
    ),
    LLM_API_KEY: optionalString,
    LLM_MODEL: optionalString,
    /** Optional second model, tried when LLM_MODEL is rate limited (429). */
    LLM_FALLBACK_MODEL: optionalString,

    // Shopify signs webhooks with the app's client secret (SHOPIFY_API_SECRET),
    // and `authenticate.webhook` uses that. This is reserved for non-Shopify
    // webhook sources and is not used in Phase 1.
    WEBHOOK_SECRET: optionalString,
  })
  .superRefine((env, ctx) => {
    if (env.ENABLE_DIRECT_CHECKOUT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENABLE_DIRECT_CHECKOUT"],
        message:
          "must be false: direct checkout is not implemented. Buyers are handed off to Shopify checkout.",
      });
    }

    if (
      Boolean(env.SHOPIFY_AGENT_CLIENT_ID) !==
      Boolean(env.SHOPIFY_AGENT_CLIENT_SECRET)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [
          env.SHOPIFY_AGENT_CLIENT_ID
            ? "SHOPIFY_AGENT_CLIENT_SECRET"
            : "SHOPIFY_AGENT_CLIENT_ID",
        ],
        message:
          "is required when the other agent credential is set (set SHOPIFY_AGENT_CLIENT_ID and SHOPIFY_AGENT_CLIENT_SECRET together, or neither)",
      });
    }

    // LLM_API_KEY stays optional: local servers such as Ollama need none.
    if (Boolean(env.LLM_BASE_URL) !== Boolean(env.LLM_MODEL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [env.LLM_BASE_URL ? "LLM_MODEL" : "LLM_BASE_URL"],
        message:
          "is required when the other LLM setting is set (set LLM_BASE_URL and LLM_MODEL together, or neither)",
      });
    }
    if (
      env.LLM_BASE_URL &&
      !env.LLM_BASE_URL.startsWith("https://") &&
      !isLocalhostUrl(env.LLM_BASE_URL)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["LLM_BASE_URL"],
        message: "must use https:// (http:// is allowed only for localhost)",
      });
    }
  });

function isLocalhostUrl(value: string): boolean {
  try {
    const { hostname } = new URL(value);
    return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  readonly issues: ReadonlyArray<{ variable: string; problem: string }>;

  constructor(issues: ReadonlyArray<{ variable: string; problem: string }>) {
    const lines = issues.map(
      ({ variable, problem }) => `  - ${variable} ${problem}`,
    );
    super(
      [
        "Invalid environment configuration:",
        ...lines,
        "Fix: run the app with `shopify app dev` (it injects the SHOPIFY_* variables),",
        "and copy .env.example to .env for the project-specific variables.",
      ].join("\n"),
    );
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

/** Validates an environment object. Pure; safe to call in tests. */
export function parseEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  const issues = result.error.issues.map((issue) => ({
    variable: issue.path.join(".") || "(root)",
    problem: issue.message,
  }));
  throw new EnvValidationError(issues);
}

let cachedEnv: Env | undefined;

/** Validated, cached process environment. Throws EnvValidationError. */
export function getEnv(): Env {
  cachedEnv ??= parseEnv(process.env);
  return cachedEnv;
}

/** Test helper: clears the cached environment. */
export function resetEnvCache(): void {
  cachedEnv = undefined;
}

/** True when an LLM is configured; otherwise the agent runs in search-only mode. */
export function isLlmConfigured(env: Env): boolean {
  return Boolean(env.LLM_BASE_URL && env.LLM_MODEL);
}

/** True when Dev Dashboard agent credentials are set (Token tier). */
export function isAgentTokenConfigured(env: Env): boolean {
  return Boolean(
    env.SHOPIFY_AGENT_CLIENT_ID && env.SHOPIFY_AGENT_CLIENT_SECRET,
  );
}

/** The agent profile URL sent on every UCP request. */
export function resolveAgentProfileUrl(env: Env): string {
  if (env.UCP_AGENT_PROFILE_URL) return env.UCP_AGENT_PROFILE_URL;
  return new URL("/api/ucp/agent-profile", env.SHOPIFY_APP_URL).toString();
}
