/**
 * Shared POST handler for the cart endpoints behind the "Add to cart"
 * buttons and the cart summary. No language model is involved. Callers MUST
 * authenticate the request first and pass the verified shop domain:
 *   - /api/cart          (admin test panel)  -> authenticate.admin
 *   - /apps/agent/cart   (storefront widget) -> authenticate.public.appProxy
 *
 * Body: {action: "get", cartId}
 *     | {action: "add", cartId?, variantId, quantity?}
 *     | {action: "update", cartId, lineId, quantity}   (quantity 0 removes)
 * Reply: {status: "ok", cart: CartView}
 */
import { cartRequestSchema } from "./chat-request.server";
import {
  chatError,
  createChatDeps,
  methodNotAllowed,
} from "./chat-handler.server";
import { logger } from "./logger.server";
import { cartRateLimiter, type RateLimiter } from "./rate-limit.server";
import {
  addToCart,
  CartError,
  getCart,
  setLineQuantity,
  type Cart,
} from "../services/cart.server";
import { toCartView, type CartView } from "../services/checkout.server";
import { UcpError, type UcpClient } from "../services/ucp-client.server";

export interface CartSuccessBody {
  status: "ok";
  cart: CartView;
}

export interface CartDeps {
  ucp: UcpClient;
  rateLimiter: RateLimiter;
}

export interface HandleCartOptions {
  request: Request;
  /** Verified by the caller's Shopify authentication. */
  shopDomain: string;
  /** Rate-limit key, e.g. the shopper's IP or the staff user. */
  clientKey: string;
  /** Valid buyer IP for the Token tier (see buyer-ip.server.ts). Never logged. */
  buyerIp?: string;
  deps?: CartDeps;
}

export async function handleCartRequest({
  request,
  shopDomain,
  clientKey,
  buyerIp,
  deps,
}: HandleCartOptions): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return chatError(400, "invalid_json", "Request body must be valid JSON.");
  }

  const parsed = cartRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return chatError(
      400,
      "invalid_request",
      parsed.error.issues.map((issue) => issue.message).join("; "),
    );
  }

  const resolved = deps ?? {
    ucp: createChatDeps(shopDomain, buyerIp).ucp,
    rateLimiter: cartRateLimiter,
  };
  if (!resolved.rateLimiter.take(`${shopDomain}:${clientKey}`)) {
    return chatError(
      429,
      "rate_limited",
      "Too many cart changes. Please wait a minute and try again.",
      { headers: { "Retry-After": "60" } },
    );
  }

  const input = parsed.data;
  try {
    let cart: Cart;
    switch (input.action) {
      case "get":
        cart = await getCart(resolved.ucp, input.cartId);
        break;
      case "add":
        cart = await addToCart(
          resolved.ucp,
          input.cartId,
          input.variantId,
          input.quantity,
        );
        break;
      case "update":
        cart = await setLineQuantity(
          resolved.ucp,
          input.cartId,
          { lineId: input.lineId },
          input.quantity,
        );
        break;
    }
    const body: CartSuccessBody = {
      status: "ok",
      cart: toCartView(cart, shopDomain),
    };
    return Response.json(body, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof CartError) {
      return error.code === "cart_not_found"
        ? chatError(
            404,
            "cart_not_found",
            "Your cart expired. Please add the items again.",
          )
        : chatError(422, "cart_error", error.message);
    }
    if (error instanceof UcpError) {
      // Never log the cart ID: it contains the cart's access key.
      logger.warn("cart.store_unavailable", {
        shop: shopDomain,
        action: input.action,
        error,
      });
      return chatError(
        503,
        "store_unavailable",
        "The store is busy right now. Please try again in a moment.",
      );
    }
    logger.error("cart.failed", {
      shop: shopDomain,
      action: input.action,
      error,
    });
    return chatError(500, "internal_error", "Something went wrong.");
  }
}
