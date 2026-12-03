/**
 * POST /api/checkout — checkout step for the admin test panel (staff only).
 * Same authentication as /api/chat; see app/lib/checkout-handler.server.ts.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import { handleCheckoutRequest } from "../lib/checkout-handler.server";
import { methodNotAllowed } from "../lib/chat-handler.server";

export const loader = () => methodNotAllowed();

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return methodNotAllowed();

  const { session } = await authenticate.admin(request);
  return handleCheckoutRequest({
    request,
    shopDomain: session.shop,
    clientKey: `admin:${session.id}`,
    // Staff member's own IP: the admin panel acts for them as the buyer.
    buyerIp: buyerIpFrom(request),
  });
};
