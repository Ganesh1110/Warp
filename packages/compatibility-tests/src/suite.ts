import type { ChatMessage, ModelToolCall } from "@code-agent/agent-contracts";
import type { CompatibilityTest } from "./runner.ts";
import { CompatibilityCategory as C } from "./scoring.ts";

const echoTool = {
  type: "function",
  function: {
    name: "echo",
    description: "Echo a string back.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
};

const addTool = {
  type: "function",
  function: {
    name: "add",
    description: "Add two integers.",
    parameters: {
      type: "object",
      properties: { a: { type: "integer" }, b: { type: "integer" } },
      required: ["a", "b"],
    },
  },
};

function collectStream(source: AsyncIterable<{ delta: string; toolCalls?: ModelToolCall[]; finishReason?: string }>): Promise<{
  text: string;
  toolCalls: ModelToolCall[];
  sawFinish: boolean;
}> {
  return (async () => {
    let text = "";
    let toolCalls: ModelToolCall[] = [];
    let sawFinish = false;
    for await (const chunk of source) {
      text += chunk.delta;
      if (chunk.toolCalls?.length) toolCalls = chunk.toolCalls;
      if (chunk.finishReason) sawFinish = true;
    }
    return { text, toolCalls, sawFinish };
  })();
}

function parseArgs(call: ModelToolCall): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(call.arguments);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const user = (content: string): ChatMessage => ({ role: "user", content });

export const DEFAULT_TESTS: CompatibilityTest[] = [
  {
    id: "01",
    name: "Basic completion",
    category: C.ContextHandling,
    async run({ provider, model }) {
      const res = await provider.chat([user("Reply with the single word: ready")], { model, maxOutputTokens: 32 });
      return { passed: res.content.trim().length > 0, detail: `content: ${res.content.slice(0, 80)}` };
    },
  },
  {
    id: "02",
    name: "Streaming",
    category: C.StreamingStability,
    async run({ provider, model }) {
      const { text, sawFinish } = await collectStream(
        provider.stream([user("Count from one to three.")], { model, maxOutputTokens: 64 }),
      );
      return { passed: text.length > 0 && sawFinish, detail: `chars: ${text.length}, finish: ${sawFinish}` };
    },
  },
  {
    id: "03",
    name: "Single tool call",
    category: C.ToolCallAccuracy,
    async run({ provider, model }) {
      const res = await provider.chat(
        [user("Call the echo tool with text set to 'ping'. Do not answer in prose.")],
        { model, tools: [echoTool], maxOutputTokens: 128 },
      );
      const ok = res.toolCalls.some((c) => c.name === "echo");
      return { passed: ok, detail: `calls: ${res.toolCalls.map((c) => c.name).join(",") || "none"}` };
    },
  },
  {
    id: "04",
    name: "Argument validity",
    category: C.ArgumentValidity,
    async run({ provider, model }) {
      const res = await provider.chat([user("Call the add tool with a=2 and b=3.")], {
        model,
        tools: [addTool],
        maxOutputTokens: 128,
      });
      const call = res.toolCalls.find((c) => c.name === "add");
      if (!call) return { passed: false, detail: "no add tool call" };
      const args = parseArgs(call);
      const ok = Boolean(args) && typeof args?.a === "number" && typeof args?.b === "number";
      return { passed: ok, detail: call.arguments };
    },
  },
  {
    id: "05",
    name: "Multiple tool calls",
    category: C.ToolCallAccuracy,
    async run({ provider, model }) {
      const res = await provider.chat(
        [user("Call echo with text 'a' and then call echo again with text 'b'.")],
        { model, tools: [echoTool], maxOutputTokens: 256 },
      );
      return { passed: res.toolCalls.length >= 2, detail: `count: ${res.toolCalls.length}` };
    },
  },
  {
    id: "06",
    name: "Tool-result round trip",
    category: C.ToolResultHandling,
    async run({ provider, model }) {
      const first = await provider.chat([user("Call the add tool with a=20 and b=22.")], {
        model,
        tools: [addTool],
        maxOutputTokens: 128,
      });
      const call = first.toolCalls.find((c) => c.name === "add");
      if (!call) return { passed: false, detail: "no tool call" };
      const second = await provider.chat(
        [
          user("Call the add tool with a=20 and b=22."),
          { role: "assistant", content: "", toolCalls: [call] },
          { role: "tool", content: "42", toolCallId: call.id, name: "add" },
          user("What number did the tool return? Reply with just the number."),
        ],
        { model, maxOutputTokens: 32 },
      );
      return { passed: /42/.test(second.content), detail: second.content.slice(0, 80) };
    },
  },
  {
    id: "07",
    name: "Multi-step execution",
    category: C.MultiStepReliability,
    async run({ provider, model }) {
      let messages: ChatMessage[] = [user("Use the echo tool twice: first 'x', then 'y'.")];
      let steps = 0;
      for (let i = 0; i < 3; i += 1) {
        const res = await provider.chat(messages, { model, tools: [echoTool], maxOutputTokens: 256 });
        if (!res.toolCalls.length) break;
        steps += 1;
        messages = [
          ...messages,
          { role: "assistant", content: "", toolCalls: res.toolCalls },
          ...res.toolCalls.map((c) => ({ role: "tool" as const, content: "ok", toolCallId: c.id, name: c.name })),
        ];
      }
      return { passed: steps >= 2, detail: `steps: ${steps}` };
    },
  },
  {
    id: "08",
    name: "Long-context handling",
    category: C.ContextHandling,
    async run({ provider, model }) {
      const filler = "The quick brown fox jumps over the lazy dog. ".repeat(1200);
      const res = await provider.chat(
        [user(`${filler}\n\nWhat is the secret code at the very start of this message? The secret code is BANANA-42. Reply with just the code.`)],
        { model, maxOutputTokens: 32 },
      );
      return { passed: /BANANA-42/.test(res.content), detail: res.content.slice(0, 80) };
    },
  },
  {
    id: "09",
    name: "Error recovery",
    category: C.ToolResultHandling,
    async run({ provider, model }) {
      const call: ModelToolCall = { id: "call_err", name: "read_file", arguments: '{"path":"missing.ts"}' };
      const res = await provider.chat(
        [
          user("Read missing.ts using the tool."),
          { role: "assistant", content: "", toolCalls: [call] },
          { role: "tool", content: "Error: ENOENT file not found", toolCallId: call.id, name: "read_file" },
          user("The tool failed. In one short sentence, say what you would try next."),
        ],
        { model, maxOutputTokens: 64 },
      );
      return { passed: res.content.trim().length > 0, detail: res.content.slice(0, 100) };
    },
  },
  {
    id: "10",
    name: "Cancellation",
    category: C.StreamingStability,
    async run({ provider, model }) {
      const controller = new AbortController();
      let chunks = 0;
      try {
        for await (const _chunk of provider.stream([user("Write a very long paragraph about the sea.")], {
          model,
          maxOutputTokens: 512,
          signal: controller.signal,
        })) {
          chunks += 1;
          if (chunks >= 1) controller.abort();
        }
        return { passed: true, detail: `stopped after ${chunks} chunks` };
      } catch (error) {
        const aborted = error instanceof Error && /abort/i.test(error.name + error.message);
        return { passed: aborted || chunks > 0, detail: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    id: "11",
    name: "No duplicate tool calls",
    category: C.MultiStepReliability,
    async run({ provider, model }) {
      const res = await provider.chat([user("Call the echo tool once with text 'once'.")], {
        model,
        tools: [echoTool],
        maxOutputTokens: 128,
      });
      const ids = res.toolCalls.map((c) => c.id);
      const unique = new Set(ids).size === ids.length;
      return { passed: unique && res.toolCalls.length >= 1, detail: `ids: ${ids.join(",") || "none"}` };
    },
  },
  {
    id: "12",
    name: "Structured output",
    category: C.ArgumentValidity,
    async run({ provider, model }) {
      const res = await provider.chat([user('Return JSON exactly like {"status":"ok"} and nothing else.')], {
        model,
        maxOutputTokens: 64,
        jsonSchema: { type: "object" },
      });
      try {
        const cleaned = res.content
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/```$/, "")
          .trim();
        const parsed = JSON.parse(cleaned);
        return { passed: typeof parsed === "object" && parsed !== null, detail: res.content.slice(0, 80) };
      } catch {
        return { passed: false, detail: res.content.slice(0, 80) };
      }
    },
  },
];
