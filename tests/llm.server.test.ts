import { describe, expect, it, vi } from "vitest";
import { createLlmClient, LlmError } from "../app/lib/llm.server";

const ok = () =>
  new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "search_products", arguments: "{}" },
              },
            ],
          },
        },
      ],
    }),
  );

function client(fetchMock: unknown, sleep = vi.fn(async () => {})) {
  return {
    sleep,
    llm: createLlmClient({
      baseUrl: "https://llm.example.test/v1/",
      model: "test-model",
      apiKey: "secret-key",
      fetch: fetchMock as typeof fetch,
      sleep,
    }),
  };
}

describe("createLlmClient", () => {
  it("posts an OpenAI-compatible request with tools and returns tool calls", async () => {
    const fetchMock = vi.fn(async () => ok());
    const { llm } = client(fetchMock);
    const result = await llm.complete({
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: {
            name: "search_products",
            description: "",
            parameters: {},
          },
        },
      ],
    });
    expect(result.toolCalls[0].function.name).toBe("search_products");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://llm.example.test/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret-key",
    );
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "test-model", tool_choice: "auto" });
  });

  it.each([429, 503])("retries once after HTTP %i", async (status) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status }))
      .mockResolvedValueOnce(ok());
    const { llm, sleep } = client(fetchMock);
    const result = await llm.complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.toolCalls).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1500);
  });

  it("fails with the status after a second 503, without echoing the body", async () => {
    const fetchMock = vi.fn(
      async () => new Response("secret-ish details", { status: 503 }),
    );
    const { llm } = client(fetchMock);
    const error = (await llm
      .complete({ messages: [{ role: "user", content: "hi" }] })
      .catch((e: unknown) => e)) as LlmError;
    expect(error).toBeInstanceOf(LlmError);
    expect(error.status).toBe(503);
    expect(error.message).toBe("The language model returned HTTP 503");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry client errors such as a bad model ID", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
    const { llm } = client(fetchMock);
    await expect(
      llm.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow("HTTP 404");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
