import { describe, it, expect } from "vitest";
import type {
  ChatChunk,
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ModelCapabilities,
  ModelDescriptor,
  ModelProvider,
  ProviderConfig,
} from "@code-agent/agent-contracts";
import { DEFAULT_TESTS, runCompatibilitySuite } from "../src/index.ts";

function createLabProvider(overrides: {
  truncateHeadInLongContext?: boolean;
  ignoreAbortSignal?: boolean;
  skipSequentialToken?: boolean;
} = {}): ModelProvider {
  const config: ProviderConfig = {
    id: "lab-mock",
    kind: "openai-compatible",
    label: "Lab Mock",
    baseUrl: "http://127.0.0.1:9999/v1",
    model: "mock-coder",
  };

  return {
    config,
    async connect() {},
    async healthCheck() {
      return { ok: true };
    },
    async listModels(): Promise<ModelDescriptor[]> {
      return [{ id: "mock-coder", providerId: config.id, label: "mock-coder" }];
    },
    async getCapabilities(): Promise<ModelCapabilities> {
      return { chat: true, streaming: true, tools: true, jsonMode: true, vision: false };
    },
    async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
      if (!overrides.ignoreAbortSignal && options.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }

      const last = messages[messages.length - 1];
      const text = last?.content ?? "";

      if (options.jsonSchema) {
        return { content: '{"status":"ok"}', toolCalls: [], finishReason: "stop" };
      }

      if (text.includes("BANANA-42") && overrides.truncateHeadInLongContext) {
        // Simulate a small-context model that lost the beginning of the prompt.
        return { content: "UNKNOWN", toolCalls: [], finishReason: "stop" };
      }
      if (text.includes("BANANA-42")) {
        return { content: "BANANA-42", toolCalls: [], finishReason: "stop" };
      }

      if (text.includes("Reply with the single word: ready")) {
        return { content: "ready", toolCalls: [], finishReason: "stop" };
      }
      if (text.includes("What number did the tool return")) {
        return { content: "42", toolCalls: [], finishReason: "stop" };
      }
      if (text.includes("The tool failed")) {
        return { content: "I will inspect the workspace directory to find the right file path.", toolCalls: [], finishReason: "stop" };
      }

      if (text.includes("Call the echo tool with text set to 'ping'")) {
        return {
          content: "",
          toolCalls: [{ id: "c1", name: "echo", arguments: JSON.stringify({ text: "ping" }) }],
          finishReason: "tool_calls",
        };
      }
      if (text.includes("Call the add tool with a=2 and b=3")) {
        return {
          content: "",
          toolCalls: [{ id: "c2", name: "add", arguments: JSON.stringify({ a: 2, b: 3 }) }],
          finishReason: "tool_calls",
        };
      }
      if (text.includes("Call echo with text 'a' and then call echo again with text 'b'")) {
        return {
          content: "",
          toolCalls: [
            { id: "c3a", name: "echo", arguments: JSON.stringify({ text: "a" }) },
            { id: "c3b", name: "echo", arguments: JSON.stringify({ text: "b" }) },
          ],
          finishReason: "tool_calls",
        };
      }
      if (text.includes("Call the add tool with a=20 and b=22")) {
        return {
          content: "",
          toolCalls: [{ id: "c4", name: "add", arguments: JSON.stringify({ a: 20, b: 22 }) }],
          finishReason: "tool_calls",
        };
      }
      if (text.includes("Call the echo tool once with text 'once'")) {
        return {
          content: "",
          toolCalls: [{ id: "c5", name: "echo", arguments: JSON.stringify({ text: "once" }) }],
          finishReason: "tool_calls",
        };
      }

      if (messages.some((m) => m.content.includes("First call the echo tool with text 'step1'"))) {
        const toolMsg = messages.find((m) => m.role === "tool");
        if (!toolMsg) {
          return {
            content: "",
            toolCalls: [{ id: "seq1", name: "echo", arguments: JSON.stringify({ text: "step1" }) }],
            finishReason: "tool_calls",
          };
        }
        if (toolMsg.content === "TOKEN-789" && !overrides.skipSequentialToken) {
          return {
            content: "",
            toolCalls: [{ id: "seq2", name: "echo", arguments: JSON.stringify({ text: "TOKEN-789" }) }],
            finishReason: "tool_calls",
          };
        }
        return { content: "done", toolCalls: [], finishReason: "stop" };
      }

      return { content: "ok", toolCalls: [], finishReason: "stop" };
    },
    async *stream(messages: ChatMessage[], options: ChatOptions = {}): AsyncGenerator<ChatChunk> {
      const last = messages[messages.length - 1]?.content ?? "";
      if (last.includes("stream-ping")) {
        yield {
          delta: "",
          toolCalls: [{ id: "sc1", name: "echo", arguments: JSON.stringify({ text: "stream-ping" }) }],
          finishReason: "tool_calls",
        };
        return;
      }
      const chunks = ["one ", "two ", "three"];
      for (const ch of chunks) {
        if (options.signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        yield { delta: ch };
      }
      yield { delta: "", finishReason: "stop" };
    },
  };
}

describe("Compatibility Lab suite", () => {
  it("evaluates all 14 tests and marks a full-featured model autonomousSuitable", async () => {
    const report = await runCompatibilitySuite(createLabProvider(), "mock-coder", DEFAULT_TESTS);
    expect(report.outcomes).toHaveLength(14);
    expect(report.score).toBe(100);
    expect(report.level).toBe("agent_compatible");
    expect(report.autonomousSuitable).toBe(true);
    expect(report.verdict).toBe("Autonomous Coding Ready");
    for (const cap of Object.values(report.capabilities)) {
      expect(cap.passed).toBe(true);
    }
  });

  it("catches long-context head truncation, ignored abort signals, and broken sequential chaining", async () => {
    const report = await runCompatibilitySuite(
      createLabProvider({
        truncateHeadInLongContext: true,
        ignoreAbortSignal: true,
        skipSequentialToken: true,
      }),
      "weak-coder",
      DEFAULT_TESTS,
    );
    expect(report.capabilities.longContext.passed).toBe(false);
    expect(report.capabilities.cancellationTimeout.passed).toBe(false);
    expect(report.capabilities.sequentialTools.passed).toBe(false);
    expect(report.level).not.toBe("agent_compatible");
    expect(report.autonomousSuitable).toBe(false);
    expect(report.blockingReasons.length).toBeGreaterThanOrEqual(3);
    expect(report.score).toBeLessThan(100);
  });
});
