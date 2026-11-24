/**
 * Checkout creation and buyer handoff (PLACEHOLDER — Phase 4).
 *
 * Security rules for the implementation:
 *   - Require explicit buyer confirmation (items, total, currency) before
 *     creating a checkout.
 *   - Hand the buyer to Shopify checkout (the checkout's continue URL) to
 *     review and pay. This app never collects or handles card data.
 *   - Direct (in-agent) checkout stays disabled; ENABLE_DIRECT_CHECKOUT must
 *     remain false until a later phase explicitly implements it.
 *
 * TODO(phase 4): implement checkout creation from a cart via the UCP client.
 */
import { NotImplementedError } from "../lib/errors.server";

export interface CreateCheckoutInput {
  cartId: string;
  /** Must be true; set only after the buyer explicitly confirmed. */
  buyerConfirmed: boolean;
}

export interface CheckoutHandoff {
  checkoutId: string;
  /** Shopify-hosted URL where the buyer reviews and pays. */
  continueUrl: string;
}

export async function createCheckoutHandoff(
  _input: CreateCheckoutInput,
): Promise<CheckoutHandoff> {
  throw new NotImplementedError("checkout.createHandoff", "Phase 4");
}
