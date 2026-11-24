/**
 * Agent orchestrator: the single entry point the chat API calls.
 *
 * Phase 1: returns a fixed `not_implemented` reply. It does NOT call an LLM,
 * UCP, MCP, or any Shopify API.
 *
 * TODO(phase 2+): route buyer intent to the services in `app/services/`:
 *   - catalog discovery  -> catalog.server.ts
 *   - cart build/update  -> cart.server.ts
 *   - checkout + handoff -> checkout.server.ts (requires explicit buyer
 *     confirmation before creating a checkout; buyer pays on Shopify checkout)
 *   - order tracking     -> order.server.ts
 */
import { logger } from "./logger.server";

export interface AgentTurnInput {
  sessionId: string;
  message: string;
}

export type AgentReplyStatus = "not_implemented";

export interface AgentReply {
  status: AgentReplyStatus;
  message: string;
}

export const NOT_IMPLEMENTED_REPLY: AgentReply = Object.freeze({
  status: "not_implemented",
  message: "Agentic commerce flow is not implemented yet.",
});

export async function handleAgentTurn(
  input: AgentTurnInput,
): Promise<AgentReply> {
  // Log metadata only. Never log the buyer's message text: it may contain
  // personal data.
  logger.info("agent.turn.received", {
    sessionId: input.sessionId,
    messageLength: input.message.length,
  });

  return { ...NOT_IMPLEMENTED_REPLY };
}
