/**
 * Minimal client for a store's UCP MCP endpoint: `https://{shop}/api/ucp/mcp`.
 *
 * - Plain JSON-RPC 2.0 over HTTPS (`tools/call`), one request per tool call.
 * - Sends this agent's profile URL in `meta.ucp-agent.profile` on every call,
 *   as Shopify requires for capability negotiation.
 * - Unsigned, unauthenticated requests (Anonymous tier). Enough for catalog,
 *   cart, ask and create/get/update checkout; not for complete_checkout or
 *   orders.
 * - Rate limits aren't published: on HTTP 429 we honour `Retry-After` once if
 *   the wait is short, otherwise we fail with UcpRateLimitedError.
 *
 * Docs: https://shopify.dev/docs/agents/catalog/storefront-catalog,
 * https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting
 */
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.server";

export type FetchLike = typeof fetch;

export interface UcpClientConfig {
  /** `{shop}.myshopify.com` (or custom domain), without protocol. */
  shopDomain: string;
  agentProfileUrl: string;
  timeoutMs?: number;
  /** Longest Retry-After we'll wait inline before giving up. */
  maxRetryAfterMs?: number;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Where Retry-After waits are remembered. Defaults to one shared per process. */
  cooldowns?: Cooldowns;
  now?: () => number;
}

/**
 * Remembers until when the store asked us to stop calling (Retry-After on
 * HTTP 429), per shop and MCP server. Shopify Support (2026-12-02): retrying
 * during the wait made the wait grow (379 s, then 2,475 s), so calls in that
 * window fail at once without reaching the store.
 *
 * In memory: fine for one server process. Several instances would need a
 * shared store. With the Token tier, limits may be per buyer; then the key
 * should include the buyer.
 */
export type Cooldowns = Map<string, number>;

export const sharedCooldowns: Cooldowns = new Map();

/** Tools of the same MCP server share a limit (e.g. all checkout tools). */
export function toolGroup(tool: string): string {
  if (tool.endsWith("_checkout")) return "checkout";
  if (tool.endsWith("_cart")) return "cart";
  if (tool.endsWith("_catalog") || tool === "get_product") return "catalog";
  return tool;
}

/** Used when a 429 has no usable Retry-After. */
const DEFAULT_COOLDOWN_MS = 60_000;

export interface UcpClient {
  /**
   * Calls a tool and returns `result.structuredContent`. `meta.ucp-agent` is
   * added automatically; pass only the tool's own arguments.
   */
  callTool<T = unknown>(
    name: string,
    args: Record<string, unknown>,
    options?: CallToolOptions,
  ): Promise<T>;
}

export interface CallToolOptions {
  /**
   * Sent as `meta["idempotency-key"]` on state-changing checkout calls, as
   * the UCP CLI does. A retry after HTTP 429 reuses the same key.
   */
  idempotencyKey?: string;
}

export class UcpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UcpError";
  }
}

/** Network failure, timeout, or a non-2xx HTTP status. */
export class UcpHttpError extends UcpError {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "UcpHttpError";
    this.status = status;
  }
}

export class UcpRateLimitedError extends UcpError {
  readonly retryAfterMs: number | undefined;
  constructor(retryAfterMs: number | undefined) {
    super("The store is rate limiting requests. Try again shortly.");
    this.name = "UcpRateLimitedError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** A business message from a UCP result (`messages[]`). */
export interface UcpBusinessMessage {
  type?: string;
  code?: string;
  content?: string;
  /** JSONPath of the field the message is about, e.g. "$.buyer.phone_number". */
  path?: string;
}

/**
 * JSON-RPC error, or a tool result flagged `isError`. For the latter,
 * `messages` holds the business's messages (e.g. code `cart_not_found`).
 */
export class UcpToolError extends UcpError {
  readonly tool: string;
  readonly code: number | undefined;
  readonly messages: UcpBusinessMessage[];
  constructor(
    tool: string,
    message: string,
    code?: number,
    messages: UcpBusinessMessage[] = [],
  ) {
    super(`${tool}: ${message}`);
    this.name = "UcpToolError";
    this.tool = tool;
    this.code = code;
    this.messages = messages;
  }

  hasMessageCode(code: string): boolean {
    return this.messages.some((m) => m.code === code);
  }
}

/** Business messages from an error result's structured or text content. */
function errorMessages(result: NonNullable<JsonRpcResponse["result"]>) {
  let source: unknown = result.structuredContent;
  if (!source) {
    const text = result.content?.find((c) => c.type === "text")?.text;
    try {
      source = text ? JSON.parse(text) : undefined;
    } catch {
      source = undefined;
    }
  }
  const messages = (source as { messages?: unknown } | undefined)?.messages;
  return Array.isArray(messages)
    ? messages.filter(
        (m): m is UcpBusinessMessage => Boolean(m) && typeof m === "object",
      )
    : [];
}

const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i;

/** Parses Retry-After (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

interface JsonRpcResponse {
  result?: {
    structuredContent?: unknown;
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  error?: { code?: number; message?: string; data?: unknown };
}

/**
 * Logs what Shopify Support needs to trace a 429: tool, Retry-After and the
 * response's request IDs. Header values only from this fixed list; no
 * request body (cart IDs, shopper details) and no cookies.
 */
function logRateLimited(tool: string, response: Response) {
  const header = (name: string) => response.headers.get(name) ?? undefined;
  logger.warn("ucp.rate_limited", {
    tool,
    status: response.status,
    retryAfter: header("retry-after"),
    requestId: header("x-request-id"),
    cfRay: header("cf-ray"),
    date: header("date"),
    dataCenter: header("x-dc"),
    apiVersion: header("x-shopify-ucp-mcp-api-version"),
  });
}

export function createUcpClient(config: UcpClientConfig): UcpClient {
  if (!SHOP_DOMAIN_PATTERN.test(config.shopDomain)) {
    throw new UcpError("shopDomain must be a bare domain without protocol");
  }
  const endpoint = `https://${config.shopDomain}/api/ucp/mcp`;
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 10_000;
  const maxRetryAfterMs = config.maxRetryAfterMs ?? 5_000;
  const cooldowns = config.cooldowns ?? sharedCooldowns;
  const now = config.now ?? Date.now;
  const cooldownKey = (tool: string) =>
    `${config.shopDomain.toLowerCase()}:${toolGroup(tool)}`;

  /** Remembers the wait and returns the error to throw. */
  function rateLimited(tool: string, retryAfterMs: number | undefined) {
    const waitMs = retryAfterMs ?? DEFAULT_COOLDOWN_MS;
    const key = cooldownKey(tool);
    cooldowns.set(key, Math.max(cooldowns.get(key) ?? 0, now() + waitMs));
    return new UcpRateLimitedError(waitMs);
  }
  const sleep =
    config.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function post(tool: string, body: string): Promise<Response> {
    try {
      return await doFetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body,
        // A redirect here usually means the storefront is unreachable
        // (e.g. a password page); surface it instead of following it.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new UcpHttpError(
        timedOut
          ? `${tool}: the store did not respond within ${timeoutMs} ms`
          : `${tool}: could not reach the store`,
      );
    }
  }

  return {
    async callTool<T>(
      name: string,
      args: Record<string, unknown>,
      options?: CallToolOptions,
    ) {
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: {
          name,
          arguments: {
            ...args,
            meta: {
              "ucp-agent": { profile: config.agentProfileUrl },
              ...(options?.idempotencyKey
                ? { "idempotency-key": options.idempotencyKey }
                : {}),
            },
          },
        },
      });

      // Still inside the store's Retry-After window: don't call again.
      const blockedUntil = cooldowns.get(cooldownKey(name)) ?? 0;
      const remainingMs = blockedUntil - now();
      if (remainingMs > 0) {
        logger.debug("ucp.rate_limited.skipped", {
          tool: name,
          remainingMs,
        });
        throw new UcpRateLimitedError(remainingMs);
      }

      const started = Date.now();
      let response = await post(name, body);

      if (response.status === 429) {
        logRateLimited(name, response);
        const retryAfterMs = parseRetryAfter(
          response.headers.get("Retry-After"),
        );
        if (retryAfterMs === undefined || retryAfterMs > maxRetryAfterMs) {
          throw rateLimited(name, retryAfterMs);
        }
        logger.warn("ucp.rate_limited.retrying", { tool: name, retryAfterMs });
        await sleep(retryAfterMs);
        response = await post(name, body);
        if (response.status === 429) {
          logRateLimited(name, response);
          throw rateLimited(
            name,
            parseRetryAfter(response.headers.get("Retry-After")),
          );
        }
      }

      if (!response.ok) {
        throw new UcpHttpError(
          `${name}: the store returned HTTP ${response.status}`,
          response.status,
        );
      }

      let payload: JsonRpcResponse;
      try {
        payload = (await response.json()) as JsonRpcResponse;
      } catch {
        throw new UcpHttpError(`${name}: the store returned invalid JSON`);
      }

      logger.debug("ucp.tool.called", {
        shop: config.shopDomain,
        tool: name,
        durationMs: Date.now() - started,
      });

      if (payload.error) {
        const detail =
          typeof payload.error.data === "string"
            ? `${payload.error.message ?? "error"} (${payload.error.data})`
            : (payload.error.message ?? "unknown error");
        throw new UcpToolError(name, detail, payload.error.code);
      }

      const result = payload.result;
      if (!result) {
        throw new UcpToolError(name, "response had no result");
      }
      if (result.isError) {
        const messages = errorMessages(result);
        const text =
          messages.find((m) => m.content)?.content ??
          result.content?.find((c) => c.type === "text")?.text?.slice(0, 300);
        throw new UcpToolError(
          name,
          text ?? "the tool reported an error",
          undefined,
          messages,
        );
      }
      return result.structuredContent as T;
    },
  };
}
