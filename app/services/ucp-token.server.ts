/**
 * UCP access-token provider (PLACEHOLDER — Phase 2).
 *
 * Planned behaviour, per Shopify's "Authenticate your agent" guide
 * (https://shopify.dev/docs/agents/get-started/authentication):
 *   - Client ID / secret come from the Catalogs section of the Dev Dashboard
 *     (env: UCP_CLIENT_ID, UCP_CLIENT_SECRET).
 *   - They are exchanged at the documented token endpoint (env:
 *     UCP_TOKEN_ENDPOINT) for a short-lived bearer token.
 *
 * TODO(phase 2): implement the documented token exchange, cache the token
 * in memory until shortly before expiry, and never log the token or secret.
 */
import { NotImplementedError } from "../lib/errors.server";

export interface UcpAccessToken {
  /** Opaque bearer token. Never log or send to the browser. */
  accessToken: string;
  /** When the token stops being valid (derived from the documented response). */
  expiresAt: Date;
}

export interface UcpTokenProvider {
  getAccessToken(): Promise<UcpAccessToken>;
}

export function createUcpTokenProvider(): UcpTokenProvider {
  return {
    async getAccessToken() {
      throw new NotImplementedError("ucp.token.getAccessToken", "Phase 2");
    },
  };
}
