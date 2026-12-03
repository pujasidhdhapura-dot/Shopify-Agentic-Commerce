/**
 * Request schema for the chat endpoints (admin `/api/chat` and storefront
 * `/apps/agent/chat`). Lives in a `.server.ts` module so Zod stays out of the
 * client bundle.
 *
 * App proxies strip cookies, so the browser keeps the anonymous session ID
 * recent history and cart ID itself and sends them with each request. None
 * of them carries any authority beyond this shopper's own conversation and
 * cart.
 */
import { z } from "zod";
import {
  isCartId,
  isVariantId,
  MAX_LINE_QUANTITY,
} from "../services/cart.server";
import { isCheckoutId } from "../services/checkout.server";

export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_HISTORY_ITEMS = 20;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const cartIdSchema = z
  .string()
  .refine(isCartId, "cartId must be a gid://shopify/Cart/... ID");

const variantIdSchema = z
  .string()
  .refine(
    isVariantId,
    "variantId must be a gid://shopify/ProductVariant/... ID",
  );

export const chatRequestSchema = z.object({
  message: z
    .string({
      required_error: "message is required",
      invalid_type_error: "message must be a string",
    })
    .trim()
    .min(1, "message must not be empty")
    .max(
      MAX_MESSAGE_LENGTH,
      `message must be at most ${MAX_MESSAGE_LENGTH} characters`,
    ),
  sessionId: z
    .string()
    .regex(UUID_PATTERN, "sessionId must be a UUID")
    .optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(MAX_MESSAGE_LENGTH),
      }),
    )
    .max(
      MAX_HISTORY_ITEMS,
      `history must have at most ${MAX_HISTORY_ITEMS} items`,
    )
    .optional(),
  cartId: cartIdSchema.optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

/**
 * Request schema for the cart endpoints used by the "Add to cart" buttons
 * and the cart summary (admin `/api/cart`, storefront `/apps/agent/cart`).
 */
export const cartRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("get"), cartId: cartIdSchema }),
  z.object({
    action: z.literal("add"),
    cartId: cartIdSchema.optional(),
    variantId: variantIdSchema,
    quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY).default(1),
  }),
  z.object({
    action: z.literal("update"),
    cartId: cartIdSchema,
    lineId: z.string().min(1).max(512),
    /** 0 removes the line. */
    quantity: z.number().int().min(0).max(MAX_LINE_QUANTITY),
  }),
]);

export type CartRequest = z.infer<typeof cartRequestSchema>;

/**
 * Request schema for the checkout endpoints (admin `/api/checkout`,
 * storefront `/apps/agent/checkout`). The details are the shopper's personal
 * data: they go to the store only, never to the model or the logs.
 */
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || undefined);
const opaqueId = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/, "invalid ID");

export const checkoutDetailsSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(254),
  // The store wants E.164 (+ and country code): "9876543210" is rejected
  // as "Phone is invalid". Separators are removed before sending.
  phone: optionalText(24)
    .transform((value) => value?.replace(/[\s().-]/g, "") || undefined)
    .refine(
      (value) => !value || /^\+[1-9]\d{6,14}$/.test(value),
      "Phone must start with + and the country code, e.g. +91 98765 43210.",
    ),
  firstName: optionalText(60),
  lastName: text(60),
  address1: text(120),
  address2: optionalText(120),
  city: text(60),
  region: optionalText(60),
  postalCode: optionalText(20),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "country must be a 2-letter code"),
});

export const checkoutRequestSchema = z.object({
  cartId: cartIdSchema,
  /** From the previous step's reply: later steps only update the checkout. */
  checkoutId: z
    .string()
    .refine(isCheckoutId, "checkoutId must be a gid://shopify/Checkout/... ID")
    .optional(),
  details: checkoutDetailsSchema,
  discountCode: optionalText(100).refine(
    (value) => !value || !/\p{Cc}/u.test(value),
    "Invalid discount code.",
  ),
  shipping: z
    .array(z.object({ groupId: opaqueId, optionId: opaqueId }))
    .max(10)
    .optional(),
});

export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
