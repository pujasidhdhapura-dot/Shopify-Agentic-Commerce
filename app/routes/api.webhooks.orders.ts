/**
 * POST /api/webhooks/orders — order webhook receiver (Phase 1 placeholder).
 *
 * Authenticity is verified with `authenticate.webhook`, Shopify's documented
 * approach for the React Router template. It validates the HMAC signature
 * against the app's client secret and throws a Response before this handler
 * continues:
 *   - 405 for non-POST requests
 *   - 400 when the Shopify webhook headers are missing
 *   - 401 when the HMAC signature is invalid
 *
 * This route is NOT subscribed to any topic yet. Order topics need the
 * `read_orders` scope and protected customer data access (configured in the
 * Dev Dashboard). See docs/architecture.md.
 *
 * TODO(phase 5): subscribe order topics in shopify.app.toml and handle the
 * order lifecycle (store order status for tracking). Respond quickly and do
 * heavy work asynchronously; deduplicate deliveries by webhook ID.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { logger } from "../lib/logger.server";

export const loader = () =>
  new Response(null, { status: 405, headers: { Allow: "POST" } });

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, webhookId } = await authenticate.webhook(request);

  // Do not log the payload: order payloads contain buyer personal data.
  logger.info("webhook.orders.received", { shop, topic, webhookId });

  return new Response(null, { status: 200 });
};
