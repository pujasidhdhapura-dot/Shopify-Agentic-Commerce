/**
 * Shared POST handler for both chat entry points. Callers MUST authenticate
 * the request first and pass the verified shop domain:
 *   - /api/chat          (admin test panel)  -> authenticate.admin
 *   - /apps/agent/chat   (storefront widget) -> authenticate.public.appProxy
 */
import { randomUUID } from "node:crypto";
import { chatRequestSchema } from "./chat-request.server";
import { handleAgentTurn, type AgentReply } from "./agent-orchestrator.server";
import {
  getEnv,
  isAgentTokenConfigured,
  isLlmConfigured,
  resolveAgentProfileUrl,
} from "./env.server";
import { createLlmClient, type LlmClient } from "./llm.server";
import { logger } from "./logger.server";
import { chatRateLimiter, type RateLimiter } from "./rate-limit.server";
import {
  createUcpClient,
  UcpError,
  type UcpClient,
} from "../services/ucp-client.server";
import { sharedAgentTokenProvider } from "../services/agent-token.server";

export type ChatErrorCode =
  | "cart_not_found"
  | "cart_error"
  | "cart_empty"
  | "checkout_error"
  | "invalid_json"
  | "invalid_request"
  | "method_not_allowed"
  | "rate_limited"
  | "store_unavailable"
  | "internal_error";

export interface ChatSuccessBody extends AgentReply {
  sessionId: string;
}

export interface ChatErrorBody {
  status: "error";
  error: { code: ChatErrorCode; message: string };
}

export function chatError(
  httpStatus: number,
  code: ChatErrorCode,
  message: string,
  init?: ResponseInit,
): Response {
  const body: ChatErrorBody = { status: "error", error: { code, message } };
  return Response.json(body, {
    ...init,
    status: httpStatus,
    headers: { "Cache-Control": "no-store", ...init?.headers },
  });
}

export const methodNotAllowed = () =>
  chatError(405, "method_not_allowed", "Use POST.", {
    headers: { Allow: "POST" },
  });

export interface ChatDeps {
  ucp: UcpClient;
  llm: LlmClient | null;
  rateLimiter: RateLimiter;
}

/**
 * Builds real clients from the validated environment. With agent
 * credentials and a valid buyer IP, store calls use the Token tier;
 * otherwise the Anonymous tier.
 */
export function createChatDeps(shopDomain: string, buyerIp?: string): ChatDeps {
  const env = getEnv();
  return {
    ucp: createUcpClient({
      shopDomain,
      agentProfileUrl: resolveAgentProfileUrl(env),
      timeoutMs: env.UCP_REQUEST_TIMEOUT_MS,
      auth:
        buyerIp && isAgentTokenConfigured(env)
          ? {
              tokens: sharedAgentTokenProvider(
                env.SHOPIFY_AGENT_CLIENT_ID!,
                env.SHOPIFY_AGENT_CLIENT_SECRET!,
              ),
              buyerIp,
            }
          : undefined,
    }),
    llm: isLlmConfigured(env)
      ? createLlmClient({
          baseUrl: env.LLM_BASE_URL!,
          model: env.LLM_MODEL!,
          fallbackModel: env.LLM_FALLBACK_MODEL,
          apiKey: env.LLM_API_KEY,
        })
      : null,
    rateLimiter: chatRateLimiter,
  };
}

export interface HandleChatOptions {
  request: Request;
  /** Verified by the caller's Shopify authentication. */
  shopDomain: string;
  /** Rate-limit key, e.g. the shopper's IP or the staff user. */
  clientKey: string;
  /** Valid buyer IP for the Token tier (see buyer-ip.server.ts). Never logged. */
  buyerIp?: string;
  deps?: ChatDeps;
}

export async function handleChatRequest({
  request,
  shopDomain,
  clientKey,
  buyerIp,
  deps,
}: HandleChatOptions): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return chatError(400, "invalid_json", "Request body must be valid JSON.");
  }

  const parsed = chatRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return chatError(
      400,
      "invalid_request",
      parsed.error.issues.map((issue) => issue.message).join("; "),
    );
  }

  const resolved = deps ?? createChatDeps(shopDomain, buyerIp);
  if (!resolved.rateLimiter.take(`${shopDomain}:${clientKey}`)) {
    return chatError(
      429,
      "rate_limited",
      "Too many messages. Please wait a few minutes and try again.",
      { headers: { "Retry-After": "60" } },
    );
  }

  const sessionId = parsed.data.sessionId ?? randomUUID();

  try {
    const reply = await handleAgentTurn(
      {
        sessionId,
        message: parsed.data.message,
        history: parsed.data.history,
        cartId: parsed.data.cartId,
      },
      { shopDomain, ucp: resolved.ucp, llm: resolved.llm },
    );
    const body: ChatSuccessBody = { ...reply, sessionId };
    return Response.json(body, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof UcpError) {
      logger.warn("chat.store_unavailable", {
        sessionId,
        shop: shopDomain,
        error,
      });
      return chatError(
        503,
        "store_unavailable",
        "The store is busy right now. Please try again in a moment.",
      );
    }
    logger.error("chat.failed", { sessionId, shop: shopDomain, error });
    return chatError(500, "internal_error", "Something went wrong.");
  }
}
