/**
 * Order tracking (PLACEHOLDER — Phase 5).
 *
 * TODO(phase 5): read order status via the UCP client and/or the order
 * webhooks received at /api/webhooks/orders. Read-only; never invent
 * fulfillment, return, or refund details that the response doesn't contain.
 */
import { NotImplementedError } from "../lib/errors.server";

export interface OrderStatus {
  orderId: string;
  /** Raw UCP order object, kept for later mapping. */
  raw: unknown;
}

export async function getOrderStatus(_orderId: string): Promise<OrderStatus> {
  throw new NotImplementedError("order.getStatus", "Phase 5");
}
