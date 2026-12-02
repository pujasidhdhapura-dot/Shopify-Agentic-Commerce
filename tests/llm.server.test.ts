import { describe, expect, it, vi } from "vitest";
import {
  createLlmClient,
  LlmError,
  stripReasoning,
} from "../app/lib/llm.server";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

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

function client(
  fetchMock: unknown,
  sleep = vi.fn(async () => {}),
  fallbackModel?: string,
) {
  return {
    sleep,
    llm: createLlmClient({
      baseUrl: "https://llm.example.test/v1/",
      model: "test-model",
      fallbackModel,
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

  const modelsCalled = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(
      (call) => JSON.parse(String((call[1] as RequestInit).body)).model,
    );

  it("switches to the fallback model at once on 429", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(ok());
    const { llm, sleep } = client(fetchMock, undefined, "backup-model");
    const result = await llm.complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.model).toBe("backup-model");
    expect(modelsCalled(fetchMock)).toEqual(["test-model", "backup-model"]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("waits and retries the fallback model when both are rate limited", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(
        new Response("", { status: 429, headers: { "Retry-After": "7" } }),
      )
      .mockResolvedValueOnce(ok());
    const { llm, sleep } = client(fetchMock, undefined, "backup-model");
    await llm.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(modelsCalled(fetchMock)).toEqual([
      "test-model",
      "backup-model",
      "backup-model",
    ]);
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it("doesn't use the fallback model for server errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(ok());
    const { llm } = client(fetchMock, undefined, "backup-model");
    await llm.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(modelsCalled(fetchMock)).toEqual(["test-model", "test-model"]);
  });

  it("caps the Retry-After wait at 10 seconds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", { status: 429, headers: { "Retry-After": "60" } }),
      )
      .mockResolvedValueOnce(ok());
    const { llm, sleep } = client(fetchMock);
    await llm.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  it("removes <think> reasoning from replies", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "<think>The shopper wants…</think>\n\nHere you go.",
                },
              },
            ],
          }),
        ),
    );
    const { llm } = client(fetchMock);
    const result = await llm.complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("Here you go.");
    expect(stripReasoning("<think>unfinished")).toBe("");
    expect(stripReasoning("Plain answer")).toBe("Plain answer");
  });

  const toolUseFailed = () =>
    new Response(
      JSON.stringify({
        error: {
          message: "Tool call validation failed: … secret-ish generation",
          type: "invalid_request_error",
          code: "tool_use_failed",
          failed_generation: "{…}",
        },
      }),
      { status: 400 },
    );

  it("retries a tool_use_failed 400 once, on the fallback model", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(toolUseFailed())
      .mockResolvedValueOnce(ok());
    const { llm } = client(fetchMock, undefined, "backup-model");
    const result = await llm.complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.toolCalls).toHaveLength(1);
    expect(modelsCalled(fetchMock)).toEqual(["test-model", "backup-model"]);
  });

  it("reports the provider's error code, not its message", async () => {
    const fetchMock = vi.fn(async () => toolUseFailed());
    const { llm } = client(fetchMock);
    const error = (await llm
      .complete({ messages: [{ role: "user", content: "hi" }] })
      .catch((e: unknown) => e)) as LlmError;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(error.status).toBe(400);
    expect(error.code).toBe("tool_use_failed");
    expect(error.message).toBe("The language model returned HTTP 400");
  });

  it("doesn't retry other 400 errors", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: "model_decommissioned" } }),
          { status: 400 },
        ),
    );
    const { llm } = client(fetchMock, undefined, "backup-model");
    const error = (await llm
      .complete({ messages: [{ role: "user", content: "hi" }] })
      .catch((e: unknown) => e)) as LlmError;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error.code).toBe("model_decommissioned");
  });
});
