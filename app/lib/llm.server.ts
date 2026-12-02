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
 *
 * Rate limits: on HTTP 429 the client switches to `fallbackModel` (if set)
 * straight away. Providers such as Groq give each model its own quota. If
 * that is also busy, it waits for Retry-After (max 10 s) and tries once more.
 */
import type { FetchLike } from "../services/ucp-client.server";
import { parseRetryAfter } from "../services/ucp-client.server";
import { logger } from "./logger.server";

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
  /** The model that answered (differs from `model` after a fallback). */
  model?: string;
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
  /** Second model on the same provider, used when `model` returns 429. */
  fallbackModel?: string;
  apiKey?: string;
  timeoutMs?: number;
  temperature?: number;
  fetch?: FetchLike;
  /** Wait before the retry on 429/5xx without Retry-After (default 1500 ms, max 10000). */
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Statuses worth one retry: rate limit and transient server overload. */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_DELAY_MS = 10_000;

/**
 * Some reasoning models (e.g. Qwen 3 on Groq) put their reasoning in the
 * reply as <think>…</think>. Shoppers must never see it.
 */
export function stripReasoning(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .trim();
}

export class LlmError extends Error {
  readonly status: number | undefined;
  /** Provider's error code, e.g. "tool_use_failed" or "rate_limit_exceeded". */
  readonly code: string | undefined;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "LlmError";
    this.status = status;
    this.code = code;
  }
}

/**
 * The provider's short error code from an error body
 * (`{"error": {"code": "tool_use_failed", ...}}`). Only the code is kept:
 * the rest of the body can echo request content.
 */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.clone().json()) as {
      error?: { code?: unknown };
    };
    const code = body?.error?.code;
    return typeof code === "string" && /^[a-z0-9_.-]{1,64}$/i.test(code)
      ? code
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The model wrote a tool call that doesn't match the tool's schema (Groq
 * returns 400 `tool_use_failed`). Generation is random, so a second try
 * usually works.
 */
const TOOL_USE_FAILED = "tool_use_failed";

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
        messages,
        temperature: config.temperature ?? 0.3,
      };
      if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }

      const send = async (model: string): Promise<Response> => {
        try {
          return await doFetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify({ model, ...body }),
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

      let model = config.model;
      let response = await send(model);

      // Bad tool call from the model: try once more (on the fallback model
      // if there is one, since it may format tool calls better).
      if (
        response.status === 400 &&
        (await errorCode(response)) === TOOL_USE_FAILED
      ) {
        logger.warn("llm.tool_use_failed.retrying", { model });
        model = config.fallbackModel ?? model;
        response = await send(model);
      }

      // Rate limited: the fallback model has its own quota, try it at once.
      if (
        response.status === 429 &&
        config.fallbackModel &&
        config.fallbackModel !== model
      ) {
        logger.warn("llm.rate_limited.using_fallback_model", {
          model,
          fallbackModel: config.fallbackModel,
        });
        model = config.fallbackModel;
        response = await send(model);
      }

      // Still 429/5xx: free tiers often recover within seconds. Wait once.
      if (RETRYABLE_STATUSES.has(response.status)) {
        const wait = Math.min(
          parseRetryAfter(response.headers.get("Retry-After")) ??
            config.retryDelayMs ??
            1_500,
          MAX_RETRY_DELAY_MS,
        );
        await sleep(wait);
        response = await send(model);
      }

      if (!response.ok) {
        // Don't echo the provider's body: it can contain request details.
        // Only its short error code is kept, for the logs.
        throw new LlmError(
          response.status === 429
            ? "The language model is rate limiting requests (HTTP 429)"
            : `The language model returned HTTP ${response.status}`,
          response.status,
          await errorCode(response),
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
        model,
        content:
          typeof message.content === "string"
            ? stripReasoning(message.content) || null
            : null,
        toolCalls: (message.tool_calls ?? []).filter(
          (call) => call?.type === "function" && call.function?.name,
        ),
      };
    },
  };
}
