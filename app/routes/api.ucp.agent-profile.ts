/**
 * GET /api/ucp/agent-profile — public UCP agent profile (Phase 1 placeholder).
 *
 * Returns 501 with a "not configured" message. It deliberately does NOT
 * return a UCP profile document.
 *
 * TODO(phase 2): serve (or redirect to) a real agent profile that follows
 * Shopify's documented UCP agent-profile format:
 *   https://shopify.dev/docs/agents/profiles
 *   https://shopify.dev/docs/agents/get-started/profile
 * Generate the document with `ucp profile init` / `ucp profile show` rather
 * than hand-writing capability identifiers. The profile must be reachable at
 * a public HTTPS URL, which is what UCP_AGENT_PROFILE_URL points to.
 */
export const AGENT_PROFILE_NOT_CONFIGURED = {
  status: "not_configured",
  message: "The UCP agent profile is not configured yet.",
  docs: "https://shopify.dev/docs/agents/profiles",
} as const;

export const loader = () =>
  Response.json(AGENT_PROFILE_NOT_CONFIGURED, {
    status: 501,
    headers: { "Cache-Control": "no-store" },
  });
