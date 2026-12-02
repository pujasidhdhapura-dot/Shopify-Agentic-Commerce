/**
 * Checkout handoff (Phase 3).
 *
 * This app's unsigned agent profile is in UCP's Anonymous tier, which has no
 * checkout tools. The shopper finishes on the store's own checkout instead:
 * the cart's `continue_url` (https://{shop}/cart/c/…) opens the cart in the
 * store, and the shopper reviews and pays there. This app never collects or
 * handles payment data.
 *
 * In-agent checkout (create_checkout / complete_checkout) needs a signed or
 * token tier and stays disabled: ENABLE_DIRECT_CHECKOUT must remain false.
 */
import type { Cart } from "./cart.server";

/**
 * The checkout link for a cart, or null when the cart is empty or the URL
 * doesn't point to the store itself (https only). Guards against sending
 * shoppers to an unexpected site.
 */
export function checkoutUrlFor(cart: Cart, shopDomain: string): string | null {
  if (cart.lines.length === 0 || !cart.continueUrl) return null;
  try {
    const url = new URL(cart.continueUrl);
    return url.protocol === "https:" &&
      url.hostname.toLowerCase() === shopDomain.toLowerCase()
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** Cart as sent to the browser: the raw continue URL is replaced by the checked checkout link. */
export type CartView = Omit<Cart, "continueUrl"> & {
  checkoutUrl: string | null;
};

export function toCartView(cart: Cart, shopDomain: string): CartView {
  const { continueUrl: _continueUrl, ...rest } = cart;
  return { ...rest, checkoutUrl: checkoutUrlFor(cart, shopDomain) };
}
