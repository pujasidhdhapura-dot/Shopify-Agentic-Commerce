/**
 * Carts through the store's UCP Cart MCP tools (`create_cart`, `get_cart`,
 * `update_cart`), dev.ucp.shopping.cart 2026-08-25. Anonymous tier.
 *
 * Behaviour confirmed on the dev store (2026-12-01):
 *   - Line items reference variants: `{item: {id: "gid://shopify/ProductVariant/…"}, quantity}`.
 *   - `update_cart` REPLACES all line items, so we always read the cart first
 *     and send the complete list (keeping existing line IDs).
 *   - Unavailable items are dropped from `line_items` and reported in
 *     `messages` (e.g. `merchandise_out_of_stock`). These warnings must be
 *     shown to the buyer.
 *   - An unknown or expired cart comes back as an error result (`isError`)
 *     with a `cart_not_found` message; we turn it into CartError.
 *   - `continue_url` (https://{shop}/cart/c/…) hands the cart to the store's
 *     own checkout. See checkout.server.ts.
 *
 * The cart ID contains an access key. It belongs to the shopper's browser
 * and to tool calls only: never log it and never show it to the model.
 */
import { fromMinorUnits, type Money } from "../lib/money.server";
import { UcpToolError, type UcpClient } from "./ucp-client.server";

export const MAX_LINE_QUANTITY = 10;
export const MAX_CART_LINES = 20;

const VARIANT_ID_PATTERN = /^gid:\/\/shopify\/ProductVariant\/\d+$/;
const CART_ID_PATTERN =
  /^gid:\/\/shopify\/Cart\/[A-Za-z0-9_-]+(\?key=[A-Za-z0-9_-]+)?$/;

export const isVariantId = (value: string) => VARIANT_ID_PATTERN.test(value);
export const isCartId = (value: string) =>
  value.length <= 512 && CART_ID_PATTERN.test(value);

export interface CartLine {
  /** gid://shopify/CartLine/… */
  id: string;
  variantId: string;
  title: string;
  quantity: number;
  imageUrl: string | null;
  unitPrice: Money | null;
  total: Money | null;
}

export interface Cart {
  id: string;
  currency: string;
  lines: CartLine[];
  /** Total item count (sum of quantities). */
  itemCount: number;
  subtotal: Money | null;
  total: Money | null;
  /** Store warnings the buyer must see (sold out, quantity limits…). */
  warnings: string[];
  /** Store-hosted cart page that leads to checkout. */
  continueUrl: string | null;
  expiresAt: string | null;
}

export type CartErrorCode = "cart_not_found" | "invalid_input" | "store_error";

export class CartError extends Error {
  readonly code: CartErrorCode;
  constructor(code: CartErrorCode, message: string) {
    super(message);
    this.name = "CartError";
    this.code = code;
  }
}

// --- UCP response shapes (only the fields we read) ---------------------------

interface UcpTotal {
  type?: string;
  amount?: number;
}

interface UcpLineItem {
  id?: string;
  item?: { id?: string; title?: string; price?: number; image_url?: string };
  quantity?: number;
  totals?: UcpTotal[];
}

interface UcpMessage {
  type?: string;
  code?: string;
  content?: string;
}

interface UcpCart {
  id?: string;
  currency?: string;
  line_items?: UcpLineItem[];
  totals?: UcpTotal[];
  messages?: UcpMessage[];
  continue_url?: string;
  expires_at?: string;
}

// --- Mapping ----------------------------------------------------------------

function amount(
  value: number | undefined,
  currency: string | undefined,
): Money | null {
  return typeof value === "number" && currency
    ? fromMinorUnits({ amount: value, currency })
    : null;
}

const totalOf = (totals: UcpTotal[] | undefined, type: string) =>
  totals?.find((t) => t.type === type)?.amount;

export function mapCart(raw: UcpCart | null | undefined): Cart {
  const messages = raw?.messages ?? [];
  if (!raw?.id) {
    const notFound = messages.find((m) => m.code === "cart_not_found");
    if (notFound) {
      throw new CartError("cart_not_found", NOT_FOUND_MESSAGE);
    }
    const error = messages.find((m) => m.type === "error");
    throw new CartError(
      "store_error",
      error?.content || "The store could not update the cart.",
    );
  }

  const currency = raw.currency ?? "";
  const lines = (raw.line_items ?? [])
    .filter((line) => line.id && line.item?.id)
    .map((line) => ({
      id: line.id!,
      variantId: line.item!.id!,
      title: line.item?.title ?? "Item",
      quantity: line.quantity ?? 1,
      imageUrl: line.item?.image_url ?? null,
      unitPrice: amount(line.item?.price, currency),
      total: amount(totalOf(line.totals, "total"), currency),
    }));

  return {
    id: raw.id,
    currency,
    lines,
    itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    subtotal: amount(totalOf(raw.totals, "subtotal"), currency),
    total: amount(totalOf(raw.totals, "total"), currency),
    warnings: messages
      .filter((m) => m.type === "warning" || m.type === "error")
      .map((m) => m.content ?? "")
      .filter(Boolean),
    continueUrl: raw.continue_url ?? null,
    expiresAt: raw.expires_at ?? null,
  };
}

// --- Low-level operations ----------------------------------------------------

export interface CartLineInput {
  /** Existing line ID, when keeping a line. */
  lineId?: string;
  variantId: string;
  quantity: number;
}

function toUcpLines(lines: CartLineInput[]) {
  if (lines.length > MAX_CART_LINES) {
    throw new CartError(
      "invalid_input",
      `A cart can have at most ${MAX_CART_LINES} different items.`,
    );
  }
  return lines.map((line) => {
    if (!isVariantId(line.variantId)) {
      throw new CartError("invalid_input", "Unknown product variant.");
    }
    if (
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > MAX_LINE_QUANTITY
    ) {
      throw new CartError(
        "invalid_input",
        `Quantity must be between 1 and ${MAX_LINE_QUANTITY}.`,
      );
    }
    return {
      ...(line.lineId ? { id: line.lineId } : {}),
      item: { id: line.variantId },
      quantity: line.quantity,
    };
  });
}

function checkCartId(cartId: string) {
  if (!isCartId(cartId)) {
    throw new CartError("cart_not_found", NOT_FOUND_MESSAGE);
  }
}

const NOT_FOUND_MESSAGE = "This cart no longer exists.";

/** Calls a cart tool, mapping the store's cart errors to CartError. */
async function callCartTool(
  client: UcpClient,
  tool: string,
  args: Record<string, unknown>,
): Promise<Cart> {
  try {
    return mapCart(await client.callTool<UcpCart>(tool, args));
  } catch (error) {
    if (error instanceof UcpToolError && error.messages.length > 0) {
      if (error.hasMessageCode("cart_not_found")) {
        throw new CartError("cart_not_found", NOT_FOUND_MESSAGE);
      }
      // The store rejected the request with a readable reason (e.g. an
      // invalid variant): show it instead of "store unavailable".
      const reason = error.messages.find((m) => m.content)?.content;
      if (reason) throw new CartError("store_error", reason);
    }
    throw error;
  }
}

export async function createCart(
  client: UcpClient,
  lines: CartLineInput[],
): Promise<Cart> {
  return callCartTool(client, "create_cart", {
    cart: { line_items: toUcpLines(lines) },
  });
}

export async function getCart(
  client: UcpClient,
  cartId: string,
): Promise<Cart> {
  checkCartId(cartId);
  return callCartTool(client, "get_cart", { id: cartId });
}

/** Replaces all lines (UCP update is full replacement). */
export async function setCartLines(
  client: UcpClient,
  cartId: string,
  lines: CartLineInput[],
): Promise<Cart> {
  checkCartId(cartId);
  return callCartTool(client, "update_cart", {
    id: cartId,
    cart: { line_items: toUcpLines(lines) },
  });
}

// --- Shopper actions ----------------------------------------------------------

const keepLines = (cart: Cart): CartLineInput[] =>
  cart.lines.map((line) => ({
    lineId: line.id,
    variantId: line.variantId,
    quantity: line.quantity,
  }));

/**
 * Adds `quantity` of a variant. Creates a cart when there is none or the old
 * one expired. Adding a variant already in the cart increases its quantity.
 */
export async function addToCart(
  client: UcpClient,
  cartId: string | null | undefined,
  variantId: string,
  quantity = 1,
): Promise<Cart> {
  if (!isVariantId(variantId)) {
    throw new CartError("invalid_input", "Unknown product variant.");
  }

  let current: Cart | null = null;
  if (cartId) {
    try {
      current = await getCart(client, cartId);
    } catch (error) {
      if (!(error instanceof CartError && error.code === "cart_not_found")) {
        throw error;
      }
    }
  }

  if (!current) return createCart(client, [{ variantId, quantity }]);

  const lines = keepLines(current);
  const existing = lines.find((line) => line.variantId === variantId);
  if (existing) {
    existing.quantity = Math.min(
      existing.quantity + quantity,
      MAX_LINE_QUANTITY,
    );
  } else {
    lines.push({ variantId, quantity });
  }
  return setCartLines(client, current.id, lines);
}

/**
 * Sets the quantity of a line, found by line ID or variant ID. Quantity 0
 * removes it.
 */
export async function setLineQuantity(
  client: UcpClient,
  cartId: string,
  target: { lineId?: string; variantId?: string },
  quantity: number,
): Promise<Cart> {
  const current = await getCart(client, cartId);
  const lines = keepLines(current);
  const index = lines.findIndex(
    (line) =>
      (target.lineId && line.lineId === target.lineId) ||
      (target.variantId && line.variantId === target.variantId),
  );
  if (index < 0) {
    throw new CartError("invalid_input", "That item isn't in the cart.");
  }
  if (quantity <= 0) lines.splice(index, 1);
  else lines[index].quantity = quantity;
  return setCartLines(client, current.id, lines);
}
