/**
 * The buyer's IP address for the Token tier's `Shopify-Buyer-IP` header.
 *
 * Shopify's app proxy (storefront) and the admin both reach this app with
 * the client's address first in `X-Forwarded-For`; Shopify Support confirmed
 * (2026-12-03) that this is the right value for the storefront. In the admin
 * test panel it is the staff member's own address.
 *
 * Returns undefined unless it is a valid IPv4/IPv6 address; the UCP client
 * then uses the Anonymous tier. Never log the returned value.
 */
import { isIP } from "node:net";

export function buyerIpFrom(request: Request): string | undefined {
  const first = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  return first && isIP(first) ? first : undefined;
}
