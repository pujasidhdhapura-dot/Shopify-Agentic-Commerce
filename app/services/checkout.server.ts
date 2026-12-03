/**
 * Checkout through the store's UCP Checkout MCP tools (`create_checkout`,
 * `update_checkout`), dev.ucp.shopping.checkout 2026-08-25 with the
 * fulfillment and discount extensions. Anonymous tier.
 *
 * The assistant prepares the checkout (contact email, shipping address,
 * shipping option, discount code) and shows the store's totals and its
 * mandatory `checkout_summary` message. The shopper then pays on the store's
 * own checkout page (`continue_url`). This app never collects or handles
 * payment data, and never calls `complete_checkout`: that needs the Token
 * tier, a purchase permission and payment credentials (ENABLE_DIRECT_CHECKOUT
 * stays false).
 *
 * Behaviour confirmed on the dev store (2026-12-02):
 *   - `create_checkout {cart_id, line_items: []}` returns the cart's checkout:
 *     calling it again for the same cart returns the same checkout with the
 *     cart's current items. It ignores `buyer.email`, so the first step
 *     also needs update_checkout. Later steps send the checkout ID back and
 *     only call update_checkout (Shopify Support: create once, then update).
 *   - A new checkout is `incomplete` with error messages until it has a
 *     contact method and a delivery address.
 *   - `update_checkout` replaces the checkout (line items required), so every
 *     update sends the full details. A cart change clears buyer and address.
 *   - Region names are accepted ("Karnataka" is stored as "KA").
 *   - Shipping options come back in `fulfillment.methods[].groups[]`; a group
 *     is chosen by sending `{id, selected_option_id}`.
 *   - An unknown discount code is a `discount_code_invalid` warning.
 *   - `ready_for_complete` comes with a `checkout_summary` message that must
 *     be shown to the buyer.
 *
 * The cart and checkout IDs contain access keys, and the details are the
 * shopper's personal data: never log them and never show them to the model.
 */
import { randomUUID } from "node:crypto";
import { fromMinorUnits, type Money } from "../lib/money.server";
import { CartError, getCart, isCartId, type Cart } from "./cart.server";
import { UcpToolError, type UcpClient } from "./ucp-client.server";

// --- Store links ---------------------------------------------------------------

/**
 * `url` when it is an https link on the shop's own domain, else null. Guards
 * against sending shoppers to an unexpected site.
 */
export function storeUrl(
  url: string | null | undefined,
  shopDomain: string,
): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === shopDomain.toLowerCase()
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/** The checkout link for a cart, or null when the cart is empty or the URL isn't the store's. */
export function checkoutUrlFor(cart: Cart, shopDomain: string): string | null {
  return cart.lines.length === 0
    ? null
    : storeUrl(cart.continueUrl, shopDomain);
}

/** Cart as sent to the browser: the raw continue URL is replaced by the checked checkout link. */
export type CartView = Omit<Cart, "continueUrl"> & {
  checkoutUrl: string | null;
};

export function toCartView(cart: Cart, shopDomain: string): CartView {
  const { continueUrl: _continueUrl, ...rest } = cart;
  return { ...rest, checkoutUrl: checkoutUrlFor(cart, shopDomain) };
}

// --- Types -----------------------------------------------------------------------

/** Contact and shipping details typed by the shopper (validated by the request schema). */
export interface CheckoutDetails {
  email: string;
  phone?: string;
  firstName?: string;
  lastName: string;
  address1: string;
  address2?: string;
  city: string;
  region?: string;
  postalCode?: string;
  /** ISO 3166-1 alpha-2, e.g. "IN". */
  country: string;
}

export interface ShippingSelection {
  groupId: string;
  optionId: string;
}

export interface CheckoutInput {
  details: CheckoutDetails;
  /** Empty or missing clears any code. */
  discountCode?: string;
  shipping?: ShippingSelection[];
}

export type CheckoutStatus =
  | "incomplete"
  | "requires_escalation"
  | "ready_for_complete"
  | "complete_in_progress"
  | "completed"
  | "canceled";

export interface ShippingOption {
  id: string;
  title: string;
  description: string | null;
  price: Money | null;
}

export interface ShippingGroup {
  id: string;
  selectedOptionId: string | null;
  options: ShippingOption[];
}

/** Checkout as sent to the browser. No IDs with access keys, no personal data. */
export interface CheckoutView {
  status: CheckoutStatus;
  currency: string;
  lines: Array<{ title: string; quantity: number; total: Money | null }>;
  /** The store's totals in its order, with its labels (Subtotal, Shipping, Tax, Total…). */
  totals: Array<{ type: string; label: string; amount: Money }>;
  total: Money | null;
  discountCodes: string[];
  appliedDiscounts: Array<{
    title: string;
    code: string | null;
    amount: Money | null;
  }>;
  shippingGroups: ShippingGroup[];
  /** What still blocks the checkout (missing or invalid details). */
  errors: string[];
  /** Other notices the buyer must see (e.g. an invalid discount code). */
  warnings: string[];
  /** The store's purchase summary. MUST be shown to the buyer before paying. */
  summary: string | null;
  /** Store-hosted checkout page where the shopper pays. */
  checkoutUrl: string | null;
  expiresAt: string | null;
}

export type CheckoutErrorCode =
  | "cart_not_found"
  | "checkout_not_found"
  | "cart_empty"
  | "invalid_input"
  | "store_error";

export class CheckoutError extends Error {
  readonly code: CheckoutErrorCode;
  /**
   * The store's message codes and field paths (no values), safe to log, e.g.
   * "invalid_phone@$.buyer.phone_number".
   */
  readonly storeCodes: string[];
  constructor(
    code: CheckoutErrorCode,
    message: string,
    storeCodes: string[] = [],
  ) {
    super(message);
    this.name = "CheckoutError";
    this.code = code;
    this.storeCodes = storeCodes;
  }
}

// --- UCP response shapes (only the fields we read) ------------------------------------

interface UcpTotal {
  type?: string;
  amount?: number;
  display_text?: string;
}

interface UcpMessage {
  type?: string;
  code?: string;
  content?: string;
  content_type?: string;
}

interface UcpOption {
  id?: string;
  title?: string;
  description?: { plain?: string } | string;
  totals?: UcpTotal[];
}

interface UcpGroup {
  id?: string;
  selected_option_id?: string | null;
  options?: UcpOption[];
}

interface UcpCheckout {
  id?: string;
  status?: string;
  currency?: string;
  line_items?: Array<{
    id?: string;
    item?: { id?: string; title?: string };
    quantity?: number;
    totals?: UcpTotal[];
  }>;
  totals?: UcpTotal[];
  discounts?: {
    codes?: string[];
    applied?: Array<{ title?: string; code?: string; amount?: number }>;
  };
  fulfillment?: { methods?: Array<{ groups?: UcpGroup[] }> };
  messages?: UcpMessage[];
  continue_url?: string;
  expires_at?: string;
}

// --- Mapping --------------------------------------------------------------------

const STATUSES: readonly CheckoutStatus[] = [
  "incomplete",
  "requires_escalation",
  "ready_for_complete",
  "complete_in_progress",
  "completed",
  "canceled",
];

const SUMMARY_CODE = "checkout_summary";

function money(value: number | undefined, currency: string): Money | null {
  return typeof value === "number" && currency
    ? fromMinorUnits({ amount: value, currency })
    : null;
}

/** The summary is markdown with bold text; the widget shows plain text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .trim();
}

export function mapCheckout(
  raw: UcpCheckout | null | undefined,
  shopDomain: string,
): CheckoutView {
  if (!raw?.id) {
    const error = raw?.messages?.find((m) => m.type === "error")?.content;
    throw new CheckoutError(
      "store_error",
      error || "The store could not prepare the checkout.",
    );
  }
  const currency = raw.currency ?? "";
  const status = STATUSES.includes(raw.status as CheckoutStatus)
    ? (raw.status as CheckoutStatus)
    : "incomplete";
  const messages = raw.messages ?? [];
  const contentOf = (types: string[]) =>
    messages
      .filter((m) => types.includes(m.type ?? "") && m.code !== SUMMARY_CODE)
      .map((m) => plainText(m.content ?? ""))
      .filter(Boolean);
  const summary = messages.find((m) => m.code === SUMMARY_CODE)?.content;

  const totals = (raw.totals ?? [])
    .filter((t) => t.type && typeof t.amount === "number")
    .map((t) => ({
      type: t.type!,
      label: t.display_text || t.type!,
      // The store sends discounts as negative amounts (-2000); keep them
      // positive so the UI adds a single "−" (it showed "--₹20.00").
      amount: money(
        t.type!.includes("discount") ? Math.abs(t.amount!) : t.amount,
        currency,
      )!,
    }))
    .filter((t) => t.amount);

  const shippingGroups = (raw.fulfillment?.methods ?? [])
    .flatMap((method) => method.groups ?? [])
    .filter((group) => group.id)
    .map((group) => ({
      id: group.id!,
      selectedOptionId: group.selected_option_id ?? null,
      options: (group.options ?? [])
        .filter((option) => option.id)
        .map((option) => ({
          id: option.id!,
          title: option.title ?? "Shipping",
          description:
            (typeof option.description === "string"
              ? option.description
              : option.description?.plain) || null,
          price: money(
            option.totals?.find((t) => t.type === "total")?.amount,
            currency,
          ),
        })),
    }));

  return {
    status,
    currency,
    lines: (raw.line_items ?? []).map((line) => ({
      title: line.item?.title ?? "Item",
      quantity: line.quantity ?? 1,
      total: money(
        line.totals?.find((t) => t.type === "total")?.amount,
        currency,
      ),
    })),
    totals,
    total: totals.find((t) => t.type === "total")?.amount ?? null,
    discountCodes: raw.discounts?.codes ?? [],
    appliedDiscounts: (raw.discounts?.applied ?? []).map((d) => ({
      title: d.title ?? "Discount",
      code: d.code ?? null,
      amount: money(d.amount, currency),
    })),
    shippingGroups,
    errors: contentOf(["error"]),
    warnings: contentOf(["warning"]),
    summary: summary ? plainText(summary) : null,
    checkoutUrl: storeUrl(raw.continue_url, shopDomain),
    expiresAt: raw.expires_at ?? null,
  };
}

// --- Request building ---------------------------------------------------------------

function destination(details: CheckoutDetails) {
  return {
    ...(details.firstName ? { first_name: details.firstName } : {}),
    last_name: details.lastName,
    street_address: details.address1,
    ...(details.address2 ? { extended_address: details.address2 } : {}),
    address_locality: details.city,
    ...(details.region ? { address_region: details.region } : {}),
    ...(details.postalCode ? { postal_code: details.postalCode } : {}),
    address_country: details.country,
    ...(details.phone ? { phone_number: details.phone } : {}),
  };
}

/** The full update_checkout body (update replaces the checkout). */
/** A line to send in update_checkout: line IDs are the cart's line IDs. */
export interface CheckoutLine {
  id: string;
  variantId: string;
  quantity: number;
}

/** Lines of a checkout response. */
export function checkoutLines(checkout: UcpCheckout): CheckoutLine[] {
  return (checkout.line_items ?? [])
    .filter((line) => line.id && line.item?.id)
    .map((line) => ({
      id: line.id!,
      variantId: line.item!.id!,
      quantity: line.quantity ?? 1,
    }));
}

/**
 * The full update_checkout body (update replaces the checkout).
 * `knownGroupIds`, when given, drops shipping choices for groups the
 * checkout doesn't have; otherwise the store checks them.
 */
export function checkoutUpdate(
  lines: CheckoutLine[],
  input: CheckoutInput,
  knownGroupIds?: Set<string>,
): Record<string, unknown> {
  const groups = (input.shipping ?? [])
    .filter((s) => !knownGroupIds || knownGroupIds.has(s.groupId))
    .map((s) => ({ id: s.groupId, selected_option_id: s.optionId }));

  const { details } = input;
  return {
    line_items: lines.map((line) => ({
      id: line.id,
      item: { id: line.variantId },
      quantity: line.quantity,
    })),
    buyer: {
      email: details.email,
      ...(details.firstName ? { first_name: details.firstName } : {}),
      last_name: details.lastName,
      ...(details.phone ? { phone_number: details.phone } : {}),
    },
    discounts: { codes: input.discountCode ? [input.discountCode] : [] },
    fulfillment: {
      methods: [
        {
          type: "shipping",
          line_item_ids: lines.map((line) => line.id),
          destinations: [destination(details)],
          ...(groups.length ? { groups } : {}),
        },
      ],
    },
  };
}

// --- Operations --------------------------------------------------------------------

async function callCheckoutTool(
  client: UcpClient,
  tool: string,
  args: Record<string, unknown>,
): Promise<UcpCheckout> {
  try {
    return await client.callTool<UcpCheckout>(tool, args, {
      idempotencyKey: randomUUID(),
    });
  } catch (error) {
    if (error instanceof UcpToolError && error.messages.length > 0) {
      if (
        error.hasMessageCode("cart_not_found") ||
        error.hasMessageCode("not_found")
      ) {
        throw new CheckoutError("cart_not_found", CART_NOT_FOUND);
      }
      if (error.hasMessageCode("checkout_not_found")) {
        throw new CheckoutError(
          "checkout_not_found",
          "This checkout no longer exists.",
        );
      }
      const reason = error.messages.find((m) => m.content)?.content;
      if (reason) {
        throw new CheckoutError(
          "store_error",
          reason,
          error.messages.map(
            (m) => `${m.code ?? "unknown"}${m.path ? `@${m.path}` : ""}`,
          ),
        );
      }
    }
    throw error;
  }
}

const CART_NOT_FOUND = "This cart no longer exists.";

const CHECKOUT_ID_PATTERN =
  /^gid:\/\/shopify\/Checkout\/[A-Za-z0-9_-]+(\?key=[A-Za-z0-9_-]+)?$/;

/** Checkout IDs contain an access key: treat them like cart IDs. */
export const isCheckoutId = (value: string) =>
  value.length <= 512 && CHECKOUT_ID_PATTERN.test(value);

export interface PreparedCheckout {
  view: CheckoutView;
  /** Sent back with the next step so it only needs update_checkout. */
  checkoutId: string | null;
}

/**
 * Prepares the cart's checkout with the shopper's details, following
 * Shopify's guidance: create the checkout once, then only update it.
 *
 *   - First step (no checkoutId): create_checkout {cart_id} + update_checkout
 *     (create ignores the buyer email, confirmed 2026-12-02).
 *   - Later steps (checkoutId from the previous reply): get_cart (Cart MCP,
 *     looser limits) for the current items + update_checkout. One checkout
 *     call. Falls back to the first-step path on `checkout_not_found`.
 */
export async function prepareCheckout(
  client: UcpClient,
  cartId: string,
  input: CheckoutInput,
  shopDomain: string,
  checkoutId?: string | null,
): Promise<PreparedCheckout> {
  if (!isCartId(cartId)) {
    throw new CheckoutError("cart_not_found", CART_NOT_FOUND);
  }

  if (checkoutId && isCheckoutId(checkoutId)) {
    let cart: Cart;
    try {
      cart = await getCart(client, cartId);
    } catch (error) {
      if (error instanceof CartError && error.code === "cart_not_found") {
        throw new CheckoutError("cart_not_found", CART_NOT_FOUND);
      }
      throw error;
    }
    if (cart.lines.length === 0) {
      throw new CheckoutError("cart_empty", "Your cart is empty.");
    }
    const lines = cart.lines.map((line) => ({
      id: line.id,
      variantId: line.variantId,
      quantity: line.quantity,
    }));
    try {
      const updated = await callCheckoutTool(client, "update_checkout", {
        id: checkoutId,
        checkout: checkoutUpdate(lines, input),
      });
      return {
        view: mapCheckout(updated, shopDomain),
        checkoutId: updated?.id ?? checkoutId,
      };
    } catch (error) {
      if (!(
        error instanceof CheckoutError && error.code === "checkout_not_found"
      )) {
        throw error;
      }
      // Expired or replaced: start again from the cart below.
    }
  }

  const current = await callCheckoutTool(client, "create_checkout", {
    checkout: { cart_id: cartId, line_items: [] },
  });
  if (!current?.id) {
    return { view: mapCheckout(current, shopDomain), checkoutId: null };
  }
  const lines = checkoutLines(current);
  if (lines.length === 0) {
    throw new CheckoutError("cart_empty", "Your cart is empty.");
  }
  const groupIds = new Set(
    (current.fulfillment?.methods ?? [])
      .flatMap((m) => m.groups ?? [])
      .map((g) => g.id)
      .filter((id): id is string => Boolean(id)),
  );
  const updated = await callCheckoutTool(client, "update_checkout", {
    id: current.id,
    checkout: checkoutUpdate(lines, input, groupIds),
  });
  return {
    view: mapCheckout(updated, shopDomain),
    checkoutId: updated?.id ?? current.id,
  };
}
