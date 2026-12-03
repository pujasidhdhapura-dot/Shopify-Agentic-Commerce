/**
 * POST /proxy/chat — storefront chat widget endpoint, reached through the
 * app proxy: https://{shop}/apps/agent/chat -> {app}/proxy/chat.
 *
 * `authenticate.public.appProxy` verifies Shopify's HMAC `signature` and
 * rejects unsigned or tampered requests, so the `shop` parameter is trusted
 * only after it succeeds. The signature proves which store the request came
 * through, not who the shopper is: this route only reads public catalog data
 * and never changes store settings.
 *
 * Docs: https://shopify.dev/docs/apps/build/online-store/app-proxies/authenticate-app-proxies
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import {
  chatError,
  handleChatRequest,
  methodNotAllowed,
} from "../lib/chat-handler.server";

export const loader = () => methodNotAllowed();

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return methodNotAllowed();

  await authenticate.public.appProxy(request);

  const shop = new URL(request.url).searchParams.get("shop");
  if (!shop) {
    return chatError(400, "invalid_request", "Missing shop.");
  }

  // Shopify adds the shopper's IP as X-Forwarded-For.
  const clientIp =
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || "unknown";

  return handleChatRequest({
    request,
    shopDomain: shop,
    clientKey: `ip:${clientIp}`,
    buyerIp: buyerIpFrom(request),
  });
};
