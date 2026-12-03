/**
 * Shared POST handler for the checkout endpoints behind the widget's
 * checkout step. No language model is involved. Callers MUST authenticate
 * the request first and pass the verified shop domain:
 *   - /api/checkout          (admin test panel)  -> authenticate.admin
 *   - /apps/agent/checkout   (storefront widget) -> authenticate.public.appProxy
 *
 * Body: {cartId, checkoutId?, details: {email, lastName, address1, city,
 *        country, …}, discountCode?, shipping?: [{groupId, optionId}]}
 * Reply: {status: "ok", checkout: CheckoutView, checkoutId}
 *
 * The body holds the shopper's personal data and the cart's access key:
 * nothing from it is logged, stored or sent anywhere but the store.
 */
import { checkoutRequestSchema } from "./chat-request.server";
import {
  chatError,
  createChatDeps,
  methodNotAllowed,
} from "./chat-handler.server";
import { logger } from "./logger.server";
import { checkoutRateLimiter, type RateLimiter } from "./rate-limit.server";
import {
  CheckoutError,
  prepareCheckout,
  type CheckoutView,
} from "../services/checkout.server";
import { CartError } from "../services/cart.server";
import {
  UcpError,
  UcpRateLimitedError,
  type UcpClient,
} from "../services/ucp-client.server";

export interface CheckoutSuccessBody {
  status: "ok";
  checkout: CheckoutView;
  /**
   * Contains the checkout's access key, like the cart ID: the browser keeps
   * it for the step and sends it back; never logged or shown to the model.
   */
  checkoutId: string | null;
}

export interface CheckoutDeps {
  ucp: UcpClient;
  rateLimiter: RateLimiter;
}

export interface HandleCheckoutOptions {
  request: Request;
  /** Verified by the caller's Shopify authentication. */
  shopDomain: string;
  /** Rate-limit key, e.g. the shopper's IP or the staff user. */
  clientKey: string;
  /** Valid buyer IP for the Token tier (see buyer-ip.server.ts). Never logged. */
  buyerIp?: string;
  deps?: CheckoutDeps;
}

export async function handleCheckoutRequest({
  request,
  shopDomain,
  clientKey,
  buyerIp,
  deps,
}: HandleCheckoutOptions): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return chatError(400, "invalid_json", "Request body must be valid JSON.");
  }

  const parsed = checkoutRequestSchema.safeParse(payload);
  if (!parsed.success) {
    // Zod messages name the field and the rule, never the value typed.
    return chatError(
      400,
      "invalid_request",
      parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
        .join("; "),
    );
  }

  const resolved = deps ?? {
    ucp: createChatDeps(shopDomain, buyerIp).ucp,
    rateLimiter: checkoutRateLimiter,
  };
  if (!resolved.rateLimiter.take(`${shopDomain}:${clientKey}`)) {
    return chatError(
      429,
      "rate_limited",
      "Too many checkout updates. Please wait a minute and try again.",
      { headers: { "Retry-After": "60" } },
    );
  }

  const { cartId, checkoutId, ...input } = parsed.data;
  try {
    const prepared = await prepareCheckout(
      resolved.ucp,
      cartId,
      input,
      shopDomain,
      checkoutId,
    );
    const body: CheckoutSuccessBody = {
      status: "ok",
      checkout: prepared.view,
      checkoutId: prepared.checkoutId,
    };
    return Response.json(body, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof CheckoutError) {
      switch (error.code) {
        case "cart_not_found":
          return chatError(
            404,
            "cart_not_found",
            "Your cart expired. Please add the items again.",
          );
        case "cart_empty":
          return chatError(422, "cart_empty", "Your cart is empty.");
        default:
          // Codes and field paths only: never the values the shopper typed.
          logger.warn("checkout.rejected_by_store", {
            shop: shopDomain,
            storeCodes: error.storeCodes,
          });
          return chatError(422, "checkout_error", error.message);
      }
    }
    if (error instanceof CartError) {
      return chatError(422, "checkout_error", error.message);
    }
    if (error instanceof UcpError) {
      const retryAfterMs =
        error instanceof UcpRateLimitedError ? error.retryAfterMs : undefined;
      // Log the error type only: no IDs (access keys) and no shopper details.
      logger.warn("checkout.store_unavailable", {
        shop: shopDomain,
        errorName: error.name,
        status: "status" in error ? error.status : undefined,
        retryAfterMs,
      });
      const retryAfterSeconds = Math.min(
        Math.max(Math.ceil((retryAfterMs ?? 60_000) / 1000), 1),
        3600,
      );
      return chatError(
        503,
        "store_unavailable",
        retryAfterSeconds > 90
          ? `The store is busy right now. Please try again in about ${Math.ceil(retryAfterSeconds / 60)} minutes.`
          : "The store is busy right now. Please try again in a minute.",
        { headers: { "Retry-After": String(retryAfterSeconds) } },
      );
    }
    logger.error("checkout.failed", {
      shop: shopDomain,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return chatError(500, "internal_error", "Something went wrong.");
  }
}
