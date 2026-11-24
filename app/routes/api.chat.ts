/**
 * POST /api/chat — agent chat endpoint (Phase 1 placeholder).
 *
 * Validates `{ "message": "<non-empty string>" }` and returns a structured
 * `not_implemented` reply. No LLM, UCP, MCP or Shopify API calls.
 *
 * TODO(phase 2+): add rate limiting and caller authentication before this
 * endpoint triggers paid LLM calls or commerce operations.
 */
import type { ActionFunctionArgs } from "react-router";
import { handleAgentTurn } from "../lib/agent-orchestrator.server";
import { getOrCreateAgentSession } from "../lib/session.server";
import { logger } from "../lib/logger.server";
import { chatRequestSchema } from "../lib/chat-request.server";

interface ChatErrorBody {
  status: "error";
  error: {
    code: "invalid_json" | "invalid_request" | "method_not_allowed";
    message: string;
  };
}

function errorResponse(
  httpStatus: number,
  code: ChatErrorBody["error"]["code"],
  message: string,
  init?: ResponseInit,
) {
  const body: ChatErrorBody = { status: "error", error: { code, message } };
  return Response.json(body, { ...init, status: httpStatus });
}

export const loader = () =>
  errorResponse(405, "method_not_allowed", "Use POST.", {
    headers: { Allow: "POST" },
  });

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return errorResponse(405, "method_not_allowed", "Use POST.", {
      headers: { Allow: "POST" },
    });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return errorResponse(
      400,
      "invalid_json",
      "Request body must be valid JSON.",
    );
  }

  const parsed = chatRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return errorResponse(
      400,
      "invalid_request",
      parsed.error.issues.map((issue) => issue.message).join("; "),
    );
  }

  const { session, headers } = getOrCreateAgentSession(request);

  try {
    const reply = await handleAgentTurn({
      sessionId: session.sessionId,
      message: parsed.data.message,
    });
    return Response.json(reply, { status: 200, headers });
  } catch (error) {
    logger.error("api.chat.failed", { sessionId: session.sessionId, error });
    return Response.json(
      {
        status: "error",
        error: { code: "internal_error", message: "Something went wrong." },
      },
      { status: 500, headers },
    );
  }
};
