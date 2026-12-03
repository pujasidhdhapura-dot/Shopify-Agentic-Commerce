/**
 * POST /api/cart — cart actions for the admin test panel (staff only).
 * Same authentication as /api/chat; see app/lib/cart-handler.server.ts.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import { handleCartRequest } from "../lib/cart-handler.server";
import { methodNotAllowed } from "../lib/chat-handler.server";

export const loader = () => methodNotAllowed();

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return methodNotAllowed();

  const { session } = await authenticate.admin(request);
  return handleCartRequest({
    request,
    shopDomain: session.shop,
    clientKey: `admin:${session.id}`,
    // Staff member's own IP: the admin panel acts for them as the buyer.
    buyerIp: buyerIpFrom(request),
  });
};
