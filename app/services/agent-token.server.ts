/**
 * Token tier for the store's UCP MCP endpoint: exchanges this agent's Dev
 * Dashboard credentials (Agents -> Agent identities) for a bearer token.
 *
 *   POST https://api.shopify.com/auth/access_token
 *   {client_id, client_secret, grant_type: "client_credentials"}
 *   -> {access_token}  (a JWT; `exp` says when it expires, about 60 minutes)
 *
 * The token is kept in memory and renewed shortly before it expires, or at
 * once after the store rejects it (HTTP 401). The client secret and the
 * token are never logged and never included in error messages.
 *
 * Docs: https://shopify.dev/docs/agents/get-started/authentication,
 * https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#token
 */
import { logger } from "../lib/logger.server";
import type { FetchLike } from "./ucp-client.server";

export const TOKEN_ENDPOINT = "https://api.shopify.com/auth/access_token";

/** Renew this long before `exp`, so a call never carries an expiring token. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Used when neither `expires_in` nor the JWT's `exp` can be read. */
const FALLBACK_LIFETIME_MS = 50 * 60_000;

export interface AgentTokenProvider {
  /** A valid bearer token; fetches a new one when needed. */
  getToken(): Promise<string>;
  /** Forget the current token (e.g. after HTTP 401). */
  invalidate(): void;
}

export interface AgentTokenConfig {
  clientId: string;
  clientSecret: string;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

export class AgentTokenError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "AgentTokenError";
    this.status = status;
  }
}

/** Reads `exp` (seconds) from a JWT's payload without verifying it. */
function jwtExpiryMs(token: string): number | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const { exp } = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { exp?: unknown };
    return typeof exp === "number" && Number.isFinite(exp)
      ? exp * 1000
      : undefined;
  } catch {
    return undefined;
  }
}

export function createAgentTokenProvider(
  config: AgentTokenConfig,
): AgentTokenProvider {
  const doFetch = config.fetch ?? fetch;
  const now = config.now ?? Date.now;
  const timeoutMs = config.timeoutMs ?? 10_000;

  let token: string | undefined;
  let renewAt = 0;
  // One request at a time: concurrent callers share it.
  let pending: Promise<string> | undefined;

  async function fetchToken(): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          grant_type: "client_credentials",
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AgentTokenError("could not reach the token endpoint");
    }
    if (!response.ok) {
      throw new AgentTokenError(
        `token endpoint returned HTTP ${response.status}`,
        response.status,
      );
    }
    let body: { access_token?: unknown; expires_in?: unknown };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new AgentTokenError("token endpoint returned invalid JSON");
    }
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new AgentTokenError("token endpoint returned no access_token");
    }

    const issuedAt = now();
    const expiresAt =
      typeof body.expires_in === "number" && body.expires_in > 0
        ? issuedAt + body.expires_in * 1000
        : (jwtExpiryMs(body.access_token) ?? issuedAt + FALLBACK_LIFETIME_MS);
    // Short-lived tokens: renew halfway rather than never using them.
    const lifetime = expiresAt - issuedAt;
    renewAt = expiresAt - Math.min(RENEW_BEFORE_MS, Math.max(0, lifetime / 2));
    token = body.access_token;
    logger.info("ucp.token.issued", {
      expiresInS: Math.round(lifetime / 1000),
    });
    return token;
  }

  return {
    getToken() {
      if (token && now() < renewAt) return Promise.resolve(token);
      pending ??= fetchToken().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    invalidate() {
      token = undefined;
      renewAt = 0;
    },
  };
}

let shared: { key: string; provider: AgentTokenProvider } | undefined;

/** One provider per process, so every request reuses the same token. */
export function sharedAgentTokenProvider(
  clientId: string,
  clientSecret: string,
): AgentTokenProvider {
  const key = `${clientId}:${clientSecret}`;
  if (shared?.key !== key) {
    shared = {
      key,
      provider: createAgentTokenProvider({ clientId, clientSecret }),
    };
  }
  return shared.provider;
}
