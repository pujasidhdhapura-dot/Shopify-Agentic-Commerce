import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_TOOLS,
  handleAgentTurn,
  isCheckoutRequest,
  MAX_TOOL_ROUNDS,
  searchQueryFrom,
  resetStoreCurrencyCache,
  toPlainText,
  wantsCheckout,
} from "../app/lib/agent-orchestrator.server";
import type {
  LlmClient,
  LlmCompletion,
  LlmMessage,
} from "../app/lib/llm.server";
import { LlmError } from "../app/lib/llm.server";
import { createUcpClient } from "../app/services/ucp-client.server";
import {
  CART_ID,
  fakeCartStore,
  rpcResult,
  ucpFetchByTool,
  ucpProduct,
} from "./helpers";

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
    // Compact on purpose (token budget): no description, and a single
    // variant becomes `variant_id`.
    expect(toolPayload.products[0]).toEqual({
      id: "gid://shopify/Product/1",
      title: "The Complete Snowboard",
      price: "₹699.95",
      variant_id: "gid://shopify/ProductVariant/11",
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

describe("handleAgentTurn — cart tools", () => {
  const ICE = "gid://shopify/ProductVariant/11";

  /** UCP client backed by the fake cart store plus a catalog search. */
  function cartSetup() {
    const store = fakeCartStore(SHOP);
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (body.params.name === "search_catalog") {
          return rpcResult({ products: [ucpProduct()] });
        }
        return store.fetch(url, init);
      },
    );
    const ucp = createUcpClient({
      shopDomain: SHOP,
      agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
      fetch: fetchMock as unknown as typeof fetch,
    });
    return { store, ucp };
  }

  it("adds to a new cart and returns the cart with a checkout link", async () => {
    const { ucp, store } = cartSetup();
    const { llm, calls } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("add_to_cart", { variant_id: ICE, quantity: 2 })],
      },
      { content: "Added 2 to your cart.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "add 2 ice boards" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.cart).toMatchObject({
      id: CART_ID,
      itemCount: 2,
      checkoutUrl: `https://${SHOP}/cart/c/abc123?key=xyz`,
    });
    expect(store.calls[0].tool).toBe("create_cart");

    // The model sees the cart contents but never the cart ID, key, line IDs or URL.
    const toolMessage = calls[1].find((m) => m.role === "tool");
    const content = String(toolMessage?.content);
    expect(JSON.parse(content).cart).toMatchObject({
      items: [{ variant_id: ICE, quantity: 2, line_total: "₹1,399.90" }],
      checkout_available: true,
    });
    expect(content).not.toContain("gid://shopify/Cart/");
    expect(content).not.toContain("key=");
    expect(content).not.toContain("CartLine");
    expect(content).not.toContain("https://");
  });

  it("uses the browser's cart ID for view_cart and update_cart_item", async () => {
    const { ucp, store } = cartSetup();
    // Existing cart from an earlier request.
    await store.fetch("x", {
      body: JSON.stringify({
        params: {
          name: "create_cart",
          arguments: {
            cart: { line_items: [{ item: { id: ICE }, quantity: 1 }] },
          },
        },
      }),
    });
    const { llm } = scriptedLlm([
      { content: null, toolCalls: [toolCall("view_cart", {})] },
      {
        content: null,
        toolCalls: [
          toolCall("update_cart_item", { variant_id: ICE, quantity: "3" }),
        ],
      },
      { content: "Your cart now has 3.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "make it 3", cartId: CART_ID },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.cart?.itemCount).toBe(3);
    expect(store.calls.slice(1).map((c) => c.tool)).toEqual([
      "get_cart",
      "get_cart",
      "update_cart",
    ]);
  });

  it("returns cart: null when the saved cart expired", async () => {
    const { ucp } = cartSetup();
    const { llm, calls } = scriptedLlm([
      { content: null, toolCalls: [toolCall("view_cart", {})] },
      { content: "Your cart expired.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "what's in my cart", cartId: CART_ID },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.cart).toBeNull();
    expect(String(calls[1].at(-1)?.content)).toContain("expired");
  });

  it("reports an empty cart without calling the store", async () => {
    const { ucp, store } = cartSetup();
    const { llm } = scriptedLlm([
      { content: null, toolCalls: [toolCall("view_cart", {})] },
      { content: "Your cart is empty.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "cart?" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(store.calls).toEqual([]);
    expect(reply).not.toHaveProperty("cart");
  });

  it("rejects bad quantities and variant IDs without calling the store", async () => {
    const { ucp, store } = cartSetup();
    const { llm, calls } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("add_to_cart", { variant_id: ICE, quantity: 50 }, "a"),
          toolCall(
            "add_to_cart",
            { variant_id: "gid://shopify/Product/1" },
            "b",
          ),
        ],
      },
      { content: "Sorry, I couldn't add that.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "add 50" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(store.calls).toEqual([]);
    const toolResults = calls[1].filter((m) => m.role === "tool");
    expect(String(toolResults[0].content)).toContain("quantity must be 1-10");
    expect(String(toolResults[1].content)).toContain("Unknown product variant");
    expect(reply).not.toHaveProperty("cart");
  });

  it("leaves the cart out of replies that didn't touch it", async () => {
    const { ucp } = cartSetup();
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [toolCall("search_products", { query: "snowboard" })],
      },
      { content: "Try The Complete Snowboard.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "snowboard", cartId: CART_ID },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply).not.toHaveProperty("cart");
  });

  it("keeps a cart change when the model fails afterwards", async () => {
    const { ucp } = cartSetup();
    const llm: LlmClient = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: null,
          toolCalls: [toolCall("add_to_cart", { variant_id: ICE })],
        })
        .mockRejectedValueOnce(new LlmError("rate limited", 429)),
    };
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "add the ice board" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.llmFailed).toBe(true);
    // Confirms the cart change instead of showing unrelated search results.
    expect(reply.message).toBe(
      "Your cart now has 1 × The Complete Snowboard - Ice (total ₹699.95).",
    );
    expect(reply.products).toEqual([]);
    expect(reply.cart?.itemCount).toBe(1);
    expect(reply).not.toHaveProperty("checkoutUrl");
  });
});

describe("checkout requests", () => {
  const ICE = "gid://shopify/ProductVariant/11";

  async function storeWithCart() {
    const store = fakeCartStore(SHOP);
    await store.fetch("x", {
      body: JSON.stringify({
        params: {
          name: "create_cart",
          arguments: {
            cart: { line_items: [{ item: { id: ICE }, quantity: 1 }] },
          },
        },
      }),
    });
    const ucp = createUcpClient({
      shopDomain: SHOP,
      agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
      fetch: store.fetch as unknown as typeof fetch,
    });
    return { store, ucp };
  }

  it.each([
    "checkout",
    "Check out",
    "take me to checkout",
    "proceed to checkout please",
    "I want to pay now",
    "go to payment",
    "buy now",
  ])("recognises %j", (message) => {
    expect(isCheckoutRequest(message)).toBe(true);
  });

  it.each([
    "add oxygen snowboard in to cart and proceed for the checkout",
    "what payment methods do you accept",
    "snowboard",
    "is checkout secure for international cards",
  ])("doesn't treat %j as checkout only", (message) => {
    expect(isCheckoutRequest(message)).toBe(false);
  });

  it("strips cart words from fallback searches", () => {
    expect(
      searchQueryFrom(
        "add oxygen snowboard in to cart and proceed for the checkout",
      ),
    ).toBe("oxygen snowboard");
    expect(searchQueryFrom("add to cart")).toBe("add to cart");
  });

  it("goes straight to checkout without calling the model", async () => {
    const { ucp } = await storeWithCart();
    const llm: LlmClient = { complete: vi.fn() };
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "take me to checkout", cartId: CART_ID },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(llm.complete).not.toHaveBeenCalled();
    expect(reply.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
    expect(reply.cart?.itemCount).toBe(1);
  });

  it("goes straight to checkout in search-only mode too", async () => {
    const { ucp } = await storeWithCart();
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "checkout", cartId: CART_ID },
      { shopDomain: SHOP, ucp, llm: null },
    );
    expect(reply.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
  });

  it("doesn't redirect without a cart (falls through to the agent)", async () => {
    const { ucp } = ucpWith({ search_catalog: () => ({ products: [] }) });
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "checkout" },
      { shopDomain: SHOP, ucp, llm: null },
    );
    expect(reply).not.toHaveProperty("checkoutUrl");
  });

  it("adds the item, then the go_to_checkout tool sends the checkout link", async () => {
    const { ucp } = await storeWithCart();
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("add_to_cart", {
            variant_id: "gid://shopify/ProductVariant/21",
          }),
        ],
      },
      { content: null, toolCalls: [toolCall("go_to_checkout", {})] },
      { content: "Added it. Taking you to checkout.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      {
        sessionId: "s1",
        message: "add the hydrogen board and proceed to checkout",
        cartId: CART_ID,
      },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.cart?.itemCount).toBe(2);
    expect(reply.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
  });

  it("go_to_checkout with an empty cart tells the model, no redirect", async () => {
    const { ucp } = ucpWith({});
    const { llm, calls } = scriptedLlm([
      { content: null, toolCalls: [toolCall("go_to_checkout", {})] },
      { content: "Your cart is empty.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      { sessionId: "s1", message: "let's pay for it" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(String(calls[1].at(-1)?.content)).toContain("empty");
    expect(reply).not.toHaveProperty("checkoutUrl");
  });

  it("keeps tool definitions small (sent with every model call)", () => {
    expect(JSON.stringify(AGENT_TOOLS).length).toBeLessThan(1800);
  });

  it.each([
    "add liquid snowboard to cart and take to me checkout",
    "add oxygen snowboard in to cart and proceed for the checkout",
    "can you take me to checkout?",
    "add it and check out now",
    "proceed to payment",
  ])("wantsCheckout(%j)", (message) => {
    expect(wantsCheckout(message)).toBe(true);
  });

  it.each([
    "is checkout secure?",
    "what payment methods do you accept",
    "add the liquid snowboard",
  ])("not wantsCheckout(%j)", (message) => {
    expect(wantsCheckout(message)).toBe(false);
  });

  it("redirects when the shopper asked for checkout even if the model forgot the tool", async () => {
    const { ucp } = await storeWithCart();
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("add_to_cart", {
            variant_id: "gid://shopify/ProductVariant/21",
          }),
        ],
      },
      { content: "Added! I've taken you to checkout.", toolCalls: [] },
    ]);
    const reply = await handleAgentTurn(
      {
        sessionId: "s1",
        message: "add liquid snowboard to cart and take to me checkout",
        cartId: CART_ID,
      },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
    expect(reply.cart?.itemCount).toBe(2);
  });

  it("still adds and redirects when the model fails after adding", async () => {
    const { ucp } = await storeWithCart();
    const llm: LlmClient = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: null,
          toolCalls: [
            toolCall("add_to_cart", {
              variant_id: "gid://shopify/ProductVariant/21",
            }),
          ],
        })
        .mockRejectedValueOnce(new LlmError("rate limited", 429)),
    };
    const reply = await handleAgentTurn(
      {
        sessionId: "s1",
        message: "add the hydrogen board and take me to checkout",
        cartId: CART_ID,
      },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(reply.llmFailed).toBe(true);
    expect(reply.cart?.itemCount).toBe(2);
    expect(reply.checkoutUrl).toBeDefined();
  });
});

describe("toPlainText", () => {
  it("removes single-asterisk emphasis but keeps maths and bullets", () => {
    expect(
      toPlainText("Your *The Collection Snowboard: Liquid* is added"),
    ).toBe("Your The Collection Snowboard: Liquid is added");
    expect(toPlainText("* first\n* second")).toBe("- first\n- second");
    expect(toPlainText("2 * 3 = 6")).toBe("2 * 3 = 6");
  });
});

describe("tool schemas", () => {
  it("let optional parameters be null (Groq rejects calls that don't match)", () => {
    const params = (name: string) =>
      AGENT_TOOLS.find((t) => t.function.name === name)!.function.parameters
        .properties as Record<string, { type: unknown }>;
    expect(params("search_products").min_price.type).toEqual([
      "number",
      "null",
    ]);
    expect(params("search_products").max_price.type).toEqual([
      "number",
      "null",
    ]);
    expect(params("add_to_cart").quantity.type).toEqual(["integer", "null"]);
    expect(params("ask_store").product_ids.type).toEqual(["array", "null"]);
  });

  it("treats null price filters as not given", async () => {
    const searches: Array<{ catalog: Record<string, unknown> }> = [];
    const { ucp } = ucpWith({
      search_catalog: (args) => {
        searches.push(args);
        return { products: [ucpProduct()] };
      },
    });
    const { llm } = scriptedLlm([
      {
        content: null,
        toolCalls: [
          toolCall("search_products", {
            query: "hydrogen board",
            min_price: null,
            max_price: null,
          }),
        ],
      },
      { content: "Found The Complete Snowboard.", toolCalls: [] },
    ]);
    await handleAgentTurn(
      { sessionId: "s1", message: "hydrogen board" },
      { shopDomain: SHOP, ucp, llm },
    );
    expect(searches[0].catalog.query).toBe("hydrogen board");
    expect(searches[0].catalog).not.toHaveProperty("filters");
  });
});
