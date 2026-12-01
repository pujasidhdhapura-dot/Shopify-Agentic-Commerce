/**
 * Store questions (policies, shipping, returns, services) through Ask MCP's
 * `ask_business` tool. Answers come from the store's Knowledge Base (Sales
 * channels → Agentic → Sources → Knowledge Base), policies and products.
 *
 * Requires the agent profile to declare `dev.ucp.common.ask`. Docs:
 * https://shopify.dev/docs/agents/ask
 */
import type { UcpClient } from "./ucp-client.server";

export interface AskInput {
  question: string;
  /** Up to 10 Product / ProductVariant / Collection / Cart GIDs to ground the answer. */
  ids?: string[];
  context?: { language?: string; currency?: string; address_country?: string };
}

export interface AskResult {
  answer: string;
}

const MAX_QUESTION_LENGTH = 10_000;
const MAX_IDS = 10;

interface UcpAskResponse {
  answer?: { plain?: string };
}

export async function askBusiness(
  client: UcpClient,
  input: AskInput,
): Promise<AskResult> {
  const ask: Record<string, unknown> = {
    query: input.question.slice(0, MAX_QUESTION_LENGTH),
  };
  const ids = (input.ids ?? []).filter((id) => id.startsWith("gid://shopify/"));
  if (ids.length > 0) ask.ids = ids.slice(0, MAX_IDS);
  if (input.context && Object.keys(input.context).length > 0) {
    ask.context = input.context;
  }

  const response = await client.callTool<UcpAskResponse>("ask_business", {
    ask,
  });
  return { answer: response?.answer?.plain?.trim() ?? "" };
}
