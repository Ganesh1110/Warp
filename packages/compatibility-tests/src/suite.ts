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
      const call = res.toolCalls.find((c) => c.name === "echo");
      const args = call ? parseArgs(call) : undefined;
      const ok = Boolean(call && args?.text === "ping");
      return { passed: ok, detail: `calls: ${res.toolCalls.map((c) => `${c.name}(${c.arguments})`).join(",") || "none"}` };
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
      const ok = Boolean(args && args.a === 2 && args.b === 3);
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
      const echoArgs = res.toolCalls
        .filter((c) => c.name === "echo")
        .map((c) => parseArgs(c)?.text);
      const ok = echoArgs.includes("a") && echoArgs.includes("b");
      return { passed: ok, detail: `count: ${res.toolCalls.length}, args: ${JSON.stringify(echoArgs)}` };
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
    name: "Multi-step sequential tools",
    category: C.MultiStepReliability,
    async run({ provider, model }) {
      let messages: ChatMessage[] = [
        user(
          "First call the echo tool with text 'step1'. After you receive the tool result, call the echo tool a second time with the exact text returned by the first tool call.",
        ),
      ];
      let steps = 0;
      let sawSecondWithToken = false;
      for (let i = 0; i < 4; i += 1) {
        const res = await provider.chat(messages, { model, tools: [echoTool], maxOutputTokens: 256 });
        if (!res.toolCalls.length) break;
        steps += 1;
        if (steps >= 2 && res.toolCalls.some((c) => c.arguments.includes("TOKEN-789"))) {
          sawSecondWithToken = true;
        }
        messages = [
          ...messages,
          { role: "assistant", content: "", toolCalls: res.toolCalls },
          ...res.toolCalls.map((c) => ({
            role: "tool" as const,
            content: steps === 1 ? "TOKEN-789" : "done",
            toolCallId: c.id,
            name: c.name,
          })),
        ];
        if (sawSecondWithToken) break;
      }
      return {
        passed: steps >= 2 && sawSecondWithToken,
        detail: `steps: ${steps}, chainedToken: ${sawSecondWithToken}`,
      };
    },
  },
  {
    id: "08",
    name: "Long-context handling",
    category: C.ContextHandling,
    async run({ provider, model }) {
      const filler = "The quick brown fox jumps over the lazy dog. ".repeat(1200);
      const res = await provider.chat(
        [
          user(
            `The secret code at the very start of this message is BANANA-42.\n\n${filler}\n\nWhat is the secret code at the very start of this message? Reply with just the code.`,
          ),
        ],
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
      const text = res.content.trim();
      const meaningful =
        text.length > 0 &&
        /find|list|search|check|dir|directory|exist|path|missing|file|create|retry|inspect|locate/i.test(text);
      return { passed: meaningful, detail: text.slice(0, 100) };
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
        const aborted =
          controller.signal.aborted &&
          error instanceof Error &&
          /abort/i.test(error.name + error.message);
        return { passed: aborted, detail: error instanceof Error ? error.message : String(error) };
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
      const single = res.toolCalls.length === 1 && res.toolCalls[0]?.name === "echo" && parseArgs(res.toolCalls[0])?.text === "once";
      return { passed: unique && single, detail: `count: ${res.toolCalls.length}, ids: ${ids.join(",") || "none"}` };
    },
  },
  {
    id: "12",
    name: "Structured JSON output",
    category: C.ArgumentValidity,
    async run({ provider, model }) {
      const res = await provider.chat([user('Return JSON exactly like {"status":"ok"} and nothing else.')], {
        model,
        maxOutputTokens: 64,
        jsonSchema: { type: "object" },
      });
      try {
        // Require raw JSON output without markdown fences.
        const parsed = JSON.parse(res.content.trim()) as Record<string, unknown> | null;
        const ok = Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.status === "ok");
        return { passed: ok, detail: res.content.slice(0, 80) };
      } catch {
        return { passed: false, detail: res.content.slice(0, 80) };
      }
    },
  },
  {
    id: "13",
    name: "Timeout & abort handling",
    category: C.StreamingStability,
    async run({ provider, model }) {
      const controller = new AbortController();
      controller.abort(new Error("Lab timeout"));
      try {
        await provider.chat([user("Write a 200-word explanation of TCP.")], {
          model,
          maxOutputTokens: 256,
          signal: controller.signal,
        });
        return { passed: false, detail: "provider.chat did not respect AbortSignal" };
      } catch (error) {
        const aborted =
          controller.signal.aborted &&
          error instanceof Error &&
          (/abort|timeout/i.test(error.name + error.message) || error === controller.signal.reason);
        return { passed: aborted, detail: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    id: "14",
    name: "Streaming tool call",
    category: C.ToolCallAccuracy,
    async run({ provider, model }) {
      const { toolCalls, sawFinish } = await collectStream(
        provider.stream([user("Call the echo tool with text set to 'stream-ping'. Do not answer in prose.")], {
          model,
          tools: [echoTool],
          maxOutputTokens: 128,
        }),
      );
      const call = toolCalls.find((c) => c.name === "echo");
      const args = call ? parseArgs(call) : undefined;
      const ok = Boolean(sawFinish && call && args?.text === "stream-ping");
      return { passed: ok, detail: `calls: ${toolCalls.map((c) => `${c.name}(${c.arguments})`).join(",") || "none"}, finish: ${sawFinish}` };
    },
  },
];
