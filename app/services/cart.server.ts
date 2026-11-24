/**
 * Cart creation and updates (PLACEHOLDER — Phase 3).
 *
 * TODO(phase 3): create and update carts via the UCP client. Cart updates in
 * UCP are full-replace, so always send the complete line-item list. Show the
 * buyer the cart contents and totals as returned by the merchant.
 */
import { NotImplementedError } from "../lib/errors.server";

export interface CartLineInput {
  /** Merchant variant ID, copied unchanged from a catalog result. */
  variantId: string;
  quantity: number;
}

export interface Cart {
  id: string;
  /** Raw UCP cart object, kept for later mapping. */
  raw: unknown;
}

export async function createCart(_lines: CartLineInput[]): Promise<Cart> {
  throw new NotImplementedError("cart.create", "Phase 3");
}

export async function updateCart(
  _cartId: string,
  _lines: CartLineInput[],
): Promise<Cart> {
  throw new NotImplementedError("cart.update", "Phase 3");
}
