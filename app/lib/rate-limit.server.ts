/**
 * Small in-memory fixed-window rate limiter for the chat endpoints, so one
 * client can't burn through the free LLM quota or the store's UCP limits.
 *
 * In-memory is fine for a single dev server; use a shared store (e.g. Redis)
 * if the app ever runs on more than one instance.
 */
export interface RateLimiter {
  /** Returns true if the request is allowed. */
  take(key: string, now?: number): boolean;
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
}): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  const maxKeys = options.maxKeys ?? 10_000;

  return {
    take(key, now = Date.now()) {
      const current = windows.get(key);
      if (!current || now - current.start >= options.windowMs) {
        if (windows.size >= maxKeys) {
          // Drop expired entries; if still full, drop the oldest.
          for (const [k, w] of windows) {
            if (now - w.start >= options.windowMs) windows.delete(k);
          }
          if (windows.size >= maxKeys) {
            const oldest = windows.keys().next().value;
            if (oldest !== undefined) windows.delete(oldest);
          }
        }
        windows.set(key, { start: now, count: 1 });
        return true;
      }
      if (current.count >= options.limit) return false;
      current.count += 1;
      return true;
    },
  };
}

/** 20 messages per 5 minutes per client. */
export const chatRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 5 * 60 * 1000,
});

/** Cart button clicks: 60 per 5 minutes per client. No LLM cost. */
export const cartRateLimiter = createRateLimiter({
  limit: 60,
  windowMs: 5 * 60 * 1000,
});

/**
 * Checkout steps: 20 per 5 minutes per client. Each step makes three store
 * calls, and Shopify limits Checkout MCP more strictly than Cart MCP.
 */
export const checkoutRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 5 * 60 * 1000,
});
