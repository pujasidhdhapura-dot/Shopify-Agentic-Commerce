/**
 * Server-side environment validation.
 *
 * - Call `getEnv()` from server code (loaders, actions, services). Never import
 *   this module from client components; it is `.server.ts` so React Router
 *   keeps it out of the browser bundle.
 * - Error messages name the variables that are wrong and why, but NEVER
 *   include their values.
 *
 * Phase 1 only requires the variables the Shopify React Router template
 * needs. The UCP variables are optional until the UCP phases are implemented;
 * when present they are still validated for shape.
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

    // --- UCP (Phase 2+; optional in Phase 1) ---
    UCP_AGENT_PROFILE_URL: optionalHttpsUrl,
    UCP_CLIENT_ID: optionalString,
    UCP_CLIENT_SECRET: optionalString,
    UCP_TOKEN_ENDPOINT: optionalHttpsUrl,
    ENABLE_DIRECT_CHECKOUT: booleanFlag,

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

    const ucpCredentials = [env.UCP_CLIENT_ID, env.UCP_CLIENT_SECRET];
    const providedCount = ucpCredentials.filter(Boolean).length;
    if (providedCount === 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [env.UCP_CLIENT_ID ? "UCP_CLIENT_SECRET" : "UCP_CLIENT_ID"],
        message:
          "is required when the other UCP client credential is set (set both or neither)",
      });
    }
  });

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

/** True once all variables needed for UCP calls are present. */
export function isUcpConfigured(env: Env): boolean {
  return Boolean(
    env.UCP_AGENT_PROFILE_URL &&
    env.UCP_CLIENT_ID &&
    env.UCP_CLIENT_SECRET &&
    env.UCP_TOKEN_ENDPOINT,
  );
}
