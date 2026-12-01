/**
 * GET /api/ucp/agent-profile — this agent's public UCP platform profile.
 *
 * Public on purpose: Shopify fetches it to negotiate capabilities. It holds
 * no secrets. The URL is what UCP_AGENT_PROFILE_URL points to (by default
 * `${SHOPIFY_APP_URL}/api/ucp/agent-profile`).
 */
import { AGENT_PROFILE } from "../lib/ucp-profile.server";

export const loader = () =>
  Response.json(AGENT_PROFILE, {
    status: 200,
    headers: {
      // Shopify may cache the profile; keep it short so edits apply quickly.
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
