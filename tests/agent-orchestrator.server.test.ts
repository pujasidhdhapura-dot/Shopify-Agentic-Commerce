import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleAgentTurn,
  MAX_TOOL_ROUNDS,
  resetStoreCurrencyCache,
  toPlainText,
} from "../app/lib/agent-orchestrator.server";
import type {
  LlmClient,
  LlmCompletion,
  LlmMessage,
} from "../app/lib/llm.server";
import { LlmError } from "../app/lib/llm.server";
import { createUcpClient } from "../app/services/ucp-client.server";
import { ucpFetchByTool, ucpProduct } from "./helpers";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

const SHOP = "dev-store.myshopify.com";

function ucpWith(handlers: Parameters<typeof ucpFetchByTool>[0]) {
  const fetchMock = ucpFetchByTool(handlers);
  return {
    fetchMock,
    ucp: createUcpClient({
      shopDomain: SHOP,
      agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
      fetch: fetchMock as unknown as typeof fetch,
    }),
  };
}

/** Scripted LLM: returns the given completions in order and records inputs. */
function scriptedLlm(completions: LlmCompletion[]) {
  const calls: LlmMessage[][] = [];
  const llm: LlmClient = {
    complete: vi.fn(async ({ messages }) => {
      calls.push(structuredClone(messages));
      const next = completions.shift();
      if (!next) throw new Error("no more scripted completions");
      return next;
    }),
  };
  return { llm, calls };
}

const toolCall = (name: string, args: unknown, id = `id-${name}`) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});

beforeEach(() => resetStoreCurrencyCache());

describe("handleAgentTurn — search-only mode", () => {
  it("searches with the buyer's message and returns product cards", async () => {
    const { ucp, fetchMock } = ucpWith({
      search_catalog: () => ({ products: [ucpProduct()] }),
    });
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "snowboard" },
      { shopDomain: SHOP, ucp, llm: null },
    );
    expect(reply.mode).toBe("search_only");
    expect(reply.message).toBe("Here is 1 product matching your search.");
    expect(reply.products[0].title).toBe("The Complete Snowboard");
    const args = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params
      .arguments;
    expect(args.catalog.query).toBe("snowboard");
  });

  it("says so when nothing matches", async () => {
    const { ucp } = ucpWith({ search_catalog: () => ({ products: [] }) });
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "gift card" },
      { shopDomain: SHOP, ucp, llm: null },
    );
    expect(reply.products).toEqual([]);
    expect(reply.message).toMatch(/couldn't find/);
  });
});

describe("handleAgentTurn — LLM mode", () => {
  it("runs a search tool call and returns the model's final answer with products", async () => {
    const { ucp } = ucpWith({
      search_catalog: () => ({ products: [ucpProduct()] }),
    });
    const { llm, calls } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("search_products", { query: "snowboard" })],
      },
      { content: "The Complete Snowboard is ₹699.95.", toolCalls: [] },
    ]);

    const reply = await handleAgentTurn(
      {
        sessionId: "s1",
        message: "I need a snowboard",
        history: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "Hello!" },
        ],
      },
      { shopDomain: SHOP, ucp, llm },
    );

    expect(reply).toMatchObject({
      status: "ok",
      mode: "llm",
      message: "The Complete Snowboard is ₹699.95.",
    });
    expect(reply.products.map((p) => p.id)).toEqual([
      "gid://shopify/Product/1",
    ]);

    // First call: system + history + user. Second call adds the tool round.
    expect(calls[0].map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    const toolMessage = calls[1].at(-1) as { role: string; content: string };
    expect(toolMessage.role).toBe("tool");
    const toolPayload = JSON.parse(toolMessage.content);
    expect(toolPayload.products[0]).toMatchObject({
      title: "The Complete Snowboard",
      price: "₹699.95",
      available: true,
    });
  });

  it("converts price filters using the store currency", async () => {
    const searches: unknown[] = [];
    const { ucp } = ucpWith({
      search_catalog: (args) => {
        searches.push(args.catalog);
        return { products: [ucpProduct()] };
      },
    });
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("search_products", { query: "snowboard", max_price: 5000 }),
        ],
      },
      { content: "Done", toolCalls: [] },
    ]);
    await handleAgentTurn(
      { sessionId: "s1", message: "snowboard under 5000" },
      { shopDomain: SHOP, ucp, llm },
    );
    // A one-product probe learns the currency, then the filtered search runs.
    expect(searches).toEqual([
      { query: "", pagination: { limit: 1 } },
      {
        query: "snowboard",
        pagination: { limit: 6 },
        filters: { price: { max: 500000 } },
      },
    ]);
  });

  it("answers store questions with ask_store and fills in missing tool call IDs", async () => {
    const { ucp } = ucpWith({
      ask_business: () => ({ answer: { plain: "Returns within 30 days." } }),
    });
    const { llm, calls } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("ask_store", { question: "returns?" }, "")],
      },
      { content: "You can return within 30 days.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "What's your return policy?" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.message).toBe("You can return within 30 days.");
    const assistant = calls[1].at(-2) as {
      tool_calls: Array<{ id: string }>;
    };
    const tool = calls[1].at(-1) as { tool_call_id: string; content: string };
    expect(assistant.tool_calls[0].id).toMatch(/^call_/);
    expect(tool.tool_call_id).toBe(assistant.tool_calls[0].id);
    expect(JSON.parse(tool.content)).toEqual({
      answer: "Returns within 30 days.",
    });
  });

  it("returns tool errors to the model instead of failing the turn", async () => {
    const { ucp } = ucpWith({
      get_product: () => {
        throw new Error("boom");
      },
    });
    const { llm, calls } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("get_product_details", { product_id: "not-a-gid" }),
          toolCall("unknown_tool", {}),
        ],
      },
      { content: "Sorry, I couldn't load that.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "details please" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.message).toBe("Sorry, I couldn't load that.");
    const toolContents = calls[1]
      .filter((m) => m.role === "tool")
      .map((m) => JSON.parse((m as { content: string }).content).error);
    expect(toolContents).toEqual([
      "product_id must be a gid://shopify/Product/... ID",
      "unknown tool unknown_tool",
    ]);
  });

  it("stops after the maximum number of tool rounds", async () => {
    const { ucp } = ucpWith({ search_catalog: () => ({ products: [] }) });
    const looping = Array.from({ length: MAX_TOOL_ROUNDS }, () => ({
      content: null,
      toolCalls: [toolCall("search_products", { query: "x" })],
    }));
    const { llm } = scriptedLlm([
      ...looping,
      { content: "Nothing found.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "x" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.message).toBe("Nothing found.");
    expect(llm.complete).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + 1);
  });

  it("falls back to plain search when the model fails", async () => {
    const { ucp } = ucpWith({
      search_catalog: () => ({ products: [ucpProduct()] }),
    });
    const llm: LlmClient = {
      complete: vi.fn(async () => {
        throw new LlmError("rate limited", 429);
      }),
    };
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "snowboard" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.mode).toBe("search_only");
    expect(reply.llmFailed).toBe(true);
    expect(reply.message).toMatch(/^The assistant is busy/);
    expect(reply.products).toHaveLength(1);
  });
});

describe("reply formatting", () => {
  it("shows cards only for products the reply names, in that order", async () => {
    const { ucp } = ucpWith({
      search_catalog: () => ({
        products: [
          ucpProduct({
            id: "gid://shopify/Product/9",
            title: "Selling Plans Ski Wax",
          }),
          ucpProduct({
            id: "gid://shopify/Product/2",
            title: "The Multi-managed Snowboard",
          }),
          ucpProduct(),
        ],
      }),
    });
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("search_products", { query: "snowboard" })],
      },
      {
        content:
          "Nothing under ₹500. Closest:\n- **The Complete Snowboard**: ₹699.95\n- **The Multi-managed Snowboard**: ₹629.95",
        toolCalls: [],
      },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "snowboard under 500" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.message).toBe(
      "Nothing under ₹500. Closest:\n- The Complete Snowboard: ₹699.95\n- The Multi-managed Snowboard: ₹629.95",
    );
    expect(reply.products.map((p) => p.title)).toEqual([
      "The Complete Snowboard",
      "The Multi-managed Snowboard",
    ]);
  });

  it("shows no cards when the reply names no products", async () => {
    const { ucp } = ucpWith({
      search_catalog: () => ({ products: [ucpProduct()] }),
    });
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("search_products", { query: "x" })],
      },
      { content: "Sorry, nothing matches.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "x" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.products).toEqual([]);
  });
});

describe("toPlainText", () => {
  it("removes Markdown emphasis and headings", () => {
    expect(toPlainText("## Hi\n* **Bold** and __under__\n\n\n\nend")).toBe(
      "Hi\n- Bold and under\n\nend",
    );
  });
});
