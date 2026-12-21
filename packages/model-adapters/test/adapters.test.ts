import { afterEach, describe, expect, it, vi } from "vitest";
import { OllamaProvider, OpenAICompatibleProvider } from "../src/index.ts";

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(encoder.encode(ch));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("M2-1: Model adapter reliability & contracts", () => {
  it("OllamaProvider preserves assistant tool_calls (object args) and tool_name in /api/chat history", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ message: { content: "done" }, prompt_eval_count: 10, eval_count: 5 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const provider = new OllamaProvider({
      id: "ollama-test",
      kind: "ollama",
      label: "Ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen2.5-coder",
    });

    await provider.chat([
      { role: "user", content: "Read app.ts" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc1", name: "read_file", arguments: '{"path":"app.ts"}' }],
      },
      { role: "tool", content: "export const x = 1;", toolCallId: "tc1", name: "read_file" },
    ]);

    expect(capturedBody).not.toBeNull();
    const msgs = (capturedBody!.messages as Record<string, unknown>[]) ?? [];
    expect(msgs[1]?.tool_calls).toEqual([
      { function: { name: "read_file", arguments: { path: "app.ts" } } },
    ]);
    expect(msgs[2]?.tool_name).toBe("read_file");
  });

  it("OllamaProvider passes AbortSignal timeout on healthCheck and listModels", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ models: [{ name: "llama3" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const provider = new OllamaProvider({
      id: "ollama-test",
      kind: "ollama",
      label: "Ollama",
      baseUrl: "http://127.0.0.1:11434",
    });

    expect((await provider.healthCheck()).ok).toBe(true);
    expect((await provider.listModels())[0]?.id).toBe("llama3");
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeTruthy();
    expect(signals[1]).toBeTruthy();
  });

  it("OpenAICompatibleProvider flushes streamed tool calls at EOF without [DONE] or finish_reason", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_eof","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"src/index.ts\\"}"}}]}}]}\n\n',
      ]),
    );

    const provider = new OpenAICompatibleProvider({
      id: "oai-test",
      kind: "openai-compatible",
      label: "OAI",
      baseUrl: "https://example.test/v1",
      model: "gpt-test",
    });

    const chunks = [];
    for await (const ch of provider.stream([{ role: "user", content: "hi" }])) {
      chunks.push(ch);
    }

    const last = chunks[chunks.length - 1];
    expect(last?.finishReason).toBe("tool_calls");
    expect(last?.toolCalls).toEqual([
      { id: "call_eof", name: "read_file", arguments: '{"path":"src/index.ts"}' },
    ]);
  });

  it("OpenAICompatibleProvider.connect() throws when healthCheck fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));

    const provider = new OpenAICompatibleProvider({
      id: "oai-fail",
      kind: "openai-compatible",
      label: "OAI",
      baseUrl: "https://example.test/v1",
    });

    await expect(provider.connect()).rejects.toThrow(/HTTP 401/i);
  });
});
