/**
 * UCP / MCP client (PLACEHOLDER — Phase 2).
 *
 * Planned behaviour:
 *   - Authenticate with a bearer token from `ucp-token.server.ts`.
 *   - Send the agent profile URL (env: UCP_AGENT_PROFILE_URL) on every request
 *     that requires capability negotiation, as described in
 *     https://shopify.dev/docs/agents/profiles.
 *   - Call only tools that the merchant advertises (discover first) and use
 *     the merchant's live input schema for payloads.
 *
 * TODO(phase 2): implement against Shopify's documented MCP endpoints. Do not
 * hardcode endpoint paths or tool names here until they are taken from the
 * official docs / `ucp discover` output.
 */
import { NotImplementedError } from "../lib/errors.server";
import type { UcpTokenProvider } from "./ucp-token.server";

export interface UcpClientConfig {
  agentProfileUrl: string;
  tokenProvider: UcpTokenProvider;
}

/** Raw tool invocation. Argument and result shapes are defined by the merchant's schema. */
export interface UcpToolCall {
  /** Tool name exactly as advertised by the merchant (never hardcoded). */
  tool: string;
  arguments: Record<string, unknown>;
}

export interface UcpClient {
  callTool(call: UcpToolCall): Promise<unknown>;
}

export function createUcpClient(_config: UcpClientConfig): UcpClient {
  return {
    async callTool() {
      throw new NotImplementedError("ucp.client.callTool", "Phase 2");
    },
  };
}
