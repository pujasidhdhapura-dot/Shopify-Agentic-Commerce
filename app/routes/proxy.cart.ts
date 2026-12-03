/**
 * POST /proxy/cart — "Add to cart" buttons and cart summary in the
 * storefront widget, reached through the app proxy:
 * https://{shop}/apps/agent/cart -> {app}/proxy/cart.
 *
 * `authenticate.public.appProxy` verifies Shopify's HMAC signature before
 * the `shop` parameter is trusted. The cart itself is anonymous: whoever
 * holds the cart ID (the shopper's browser) can change it, as with any
 * Shopify cart. See app/lib/cart-handler.server.ts.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import { handleCartRequest } from "../lib/cart-handler.server";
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

  return handleCartRequest({
    request,
    shopDomain: shop,
    clientKey: `ip:${clientIp}`,
    buyerIp: buyerIpFrom(request),
  });
};
