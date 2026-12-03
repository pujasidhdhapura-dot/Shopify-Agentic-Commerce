/**
 * POST /api/chat — agent chat for the admin test panel (staff only).
 *
 * Authenticated with `authenticate.admin`: App Bridge adds the session token
 * to fetch requests made from the embedded app, so the shop comes from a
 * verified session, never from the request body.
 */
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { buyerIpFrom } from "../lib/buyer-ip.server";
import {
  handleChatRequest,
  methodNotAllowed,
} from "../lib/chat-handler.server";

export const loader = () => methodNotAllowed();

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return methodNotAllowed();

  const { session } = await authenticate.admin(request);
  return handleChatRequest({
    request,
    shopDomain: session.shop,
    clientKey: `admin:${session.id}`,
    // Staff member's own IP: the admin panel acts for them as the buyer.
    buyerIp: buyerIpFrom(request),
  });
};
