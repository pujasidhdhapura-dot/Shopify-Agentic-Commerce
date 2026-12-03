/**
 * POST /proxy/checkout — checkout step in the storefront widget, reached
 * through the app proxy: https://{shop}/apps/agent/checkout ->
 * {app}/proxy/checkout.
 *
 * `authenticate.public.appProxy` verifies Shopify's HMAC signature before
 * the `shop` parameter is trusted. See app/lib/checkout-handler.server.ts.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import { handleCheckoutRequest } from "../lib/checkout-handler.server";
import { chatError, methodNotAllowed } from "../lib/chat-handler.server";

export const loader = () => methodNotAllowed();

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return methodNotAllowed();

  await authenticate.public.appProxy(request);

  const shop = new URL(request.url).searchParams.get("shop");
  if (!shop) {
    return chatError(400, "invalid_request", "Missing shop.");
  }

  const clientIp =
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || "unknown";

  return handleCheckoutRequest({
    request,
    shopDomain: shop,
    clientKey: `ip:${clientIp}`,
    buyerIp: buyerIpFrom(request),
  });
};
