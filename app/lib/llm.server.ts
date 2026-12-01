/**
 * Provider-neutral LLM client for any OpenAI-compatible
 * `POST {LLM_BASE_URL}/chat/completions` endpoint with tool calling.
 *
 * Works with free development options such as the Gemini API free tier
 * (https://generativelanguage.googleapis.com/v1beta/openai), Groq, or a local
 * Ollama server (http://localhost:11434/v1). Switching provider is a `.env`
 * change only.
 *
 * The API key is sent as a Bearer token and never logged.
 */
import type { FetchLike } from "../services/ucp-client.server";
import { parseRetryAfter } from "../services/ucp-client.server";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type LlmMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface LlmToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmCompletion {
  content: string | null;
  toolCalls: LlmToolCall[];
}

export interface LlmClient {
  complete(input: {
    messages: LlmMessage[];
    tools?: LlmToolDefinition[];
  }): Promise<LlmCompletion>;
}

export interface LlmClientConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  temperature?: number;
  fetch?: FetchLike;
  /** Wait before the single retry on 429/5xx (default 1500 ms, max 5000). */
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Statuses worth one retry: rate limit and transient server overload. */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_DELAY_MS = 5_000;

export class LlmError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: LlmToolCall[];
    };
  }>;
}

export function createLlmClient(config: LlmClientConfig): LlmClient {
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 30_000;
  const sleep =
    config.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    async complete({ messages, tools }) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

      const body: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: config.temperature ?? 0.3,
      };
      if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }

      const send = async (): Promise<Response> => {
        try {
          return await doFetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          const timedOut =
            error instanceof Error &&
            (error.name === "TimeoutError" || error.name === "AbortError");
          throw new LlmError(
            timedOut
              ? `The language model did not respond within ${timeoutMs} ms`
              : "Could not reach the language model",
          );
        }
      };

      let response = await send();
      // Free tiers often return 429/503 briefly: retry once after a short wait.
      if (RETRYABLE_STATUSES.has(response.status)) {
        const wait = Math.min(
          parseRetryAfter(response.headers.get("Retry-After")) ??
            config.retryDelayMs ??
            1_500,
          MAX_RETRY_DELAY_MS,
        );
        await sleep(wait);
        response = await send();
      }

      if (!response.ok) {
        // Don't echo the provider's body: it can contain request details.
        throw new LlmError(
          response.status === 429
            ? "The language model is rate limiting requests (HTTP 429)"
            : `The language model returned HTTP ${response.status}`,
          response.status,
        );
      }

      let payload: ChatCompletionResponse;
      try {
        payload = (await response.json()) as ChatCompletionResponse;
      } catch {
        throw new LlmError("The language model returned invalid JSON");
      }

      const message = payload.choices?.[0]?.message;
      if (!message) throw new LlmError("The language model returned no reply");

      return {
        content: message.content ?? null,
        toolCalls: (message.tool_calls ?? []).filter(
          (call) => call?.type === "function" && call.function?.name,
        ),
      };
    },
  };
}
