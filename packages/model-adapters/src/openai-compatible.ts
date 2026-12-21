import type {
  ChatChunk,
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ModelCapabilities,
  ModelDescriptor,
  ModelToolCall,
  ProviderConfig,
} from "@code-agent/agent-contracts";
import { BaseProvider, normalizeToolCalls, parseSse, toUsage } from "./base.ts";

type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface OpenAIMessage {
  role: string;
  content: string | OpenAIContentPart[] | null;
  tool_call_id?: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
}

function toOpenAIMessages(messages: ChatMessage[]): OpenAIMessage[] {
  return messages.map((m) => {
    const content: string | OpenAIContentPart[] =
      m.role === "user" && m.images?.length
        ? [
            { type: "text", text: m.content },
            ...m.images.map((img) => ({ type: "image_url" as const, image_url: { url: img.dataUrl } })),
          ]
        : m.content;
    const base: OpenAIMessage = { role: m.role, content };
    if (m.role === "tool" && m.toolCallId) base.tool_call_id = m.toolCallId;
    if (m.toolCalls?.length) {
      base.tool_calls = m.toolCalls.map((c) => {
        let safeArgs = "{}";
        try {
          if (c.arguments && c.arguments.trim()) {
            JSON.parse(c.arguments);
            safeArgs = c.arguments;
          }
        } catch {
          safeArgs = "{}";
        }
        return {
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: safeArgs },
        };
      });
      base.content = m.content ?? null;
    }
    return base;
  });
}

export class OpenAICompatibleProvider extends BaseProvider {
  constructor(config: ProviderConfig, apiKey?: string) {
    super(config, apiKey);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(this.config.headers ?? {}),
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  async connect(): Promise<void> {
    const health = await this.healthCheck();
    if (!health.ok) throw new Error(`Provider unavailable: ${health.detail ?? "unknown"}`);
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await fetch(this.joinUrl("/models"), {
        headers: this.headers(),
        signal: AbortSignal.timeout(8_000),
      });
      return { ok: res.ok, detail: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const res = await fetch(this.joinUrl("/models"), {
      headers: this.headers(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Failed to list models: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => ({
      id: m.id,
      providerId: this.config.id,
      label: m.id,
      contextLength: this.config.contextLength,
    }));
  }

  async getCapabilities(model: string): Promise<ModelCapabilities> {
    return {
      chat: true,
      streaming: true,
      tools: true,
      jsonMode: true,
      vision: /vision|llava|vl/i.test(model),
    };
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    const body = this.buildBody(messages, options, false);
    const res = await fetch(this.joinUrl("/chat/completions"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: options.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Chat failed: HTTP ${res.status} ${text.slice(0, 500)}`);
    }
    const json = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: unknown }; finish_reason?: string }[];
      usage?: unknown;
    };
    const choice = json.choices?.[0];
    return {
      content: choice?.message?.content ?? "",
      toolCalls: normalizeToolCalls(choice?.message?.tool_calls),
      finishReason: mapFinish(choice?.finish_reason),
      usage: toUsage(json.usage),
    };
  }

  async *stream(messages: ChatMessage[], options: ChatOptions = {}): AsyncGenerator<ChatChunk> {
    const body = this.buildBody(messages, options, true);
    const res = await fetch(this.joinUrl("/chat/completions"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: options.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Stream failed: HTTP ${res.status} ${text.slice(0, 500)}`);
    }

    const toolCallsByIndex = new Map<number, ModelToolCall>();
    let toolCallsYielded = false;
    for await (const payload of parseSse(res)) {
      if (payload === "[DONE]") {
        const collected = [...toolCallsByIndex.values()].filter((c) => c.name);
        if (!toolCallsYielded && collected.length) {
          yield { delta: "", toolCalls: collected, finishReason: "tool_calls" };
        }
        return;
      }
      let parsed: {
        choices?: { delta?: { content?: string; tool_calls?: unknown }; finish_reason?: string }[];
        usage?: unknown;
      };
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      const finish = parsed.choices?.[0]?.finish_reason;
      if (delta?.content) {
        yield { delta: delta.content };
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const rawTc of delta.tool_calls as Record<string, unknown>[]) {
          if (!rawTc || typeof rawTc !== "object") continue;
          const idx = typeof rawTc.index === "number" ? rawTc.index : 0;
          let entry = toolCallsByIndex.get(idx);
          if (!entry) {
            entry = { id: `call_${idx}`, name: "", arguments: "" };
            toolCallsByIndex.set(idx, entry);
          }
          if (typeof rawTc.id === "string" && rawTc.id) entry.id = rawTc.id;
          const fn = (rawTc.function ?? rawTc) as Record<string, unknown>;
          if (typeof fn.name === "string" && fn.name) entry.name = fn.name;
          if (typeof fn.arguments === "string") {
            entry.arguments += fn.arguments;
          } else if (fn.arguments && typeof fn.arguments === "object") {
            entry.arguments = JSON.stringify(fn.arguments);
          }
        }
      }
      if (finish) {
        const collected = [...toolCallsByIndex.values()].filter((c) => c.name);
        if (collected.length) toolCallsYielded = true;
        yield {
          delta: "",
          toolCalls: collected.length ? collected : undefined,
          finishReason: mapFinish(finish),
          usage: toUsage(parsed.usage),
        };
      }
    }
    // Flush any accumulated tool calls if the SSE stream ended at EOF without `[DONE]` or `finish_reason`.
    const trailing = [...toolCallsByIndex.values()].filter((c) => c.name);
    if (!toolCallsYielded && trailing.length) {
      yield { delta: "", toolCalls: trailing, finishReason: "tool_calls" };
    }
  }

  private buildBody(messages: ChatMessage[], options: ChatOptions, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: options.model ?? this.defaultModel(),
      messages: toOpenAIMessages(messages),
      stream,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxOutputTokens ?? this.config.maxOutputTokens,
    };
    if (options.tools?.length) {
      body.tools = options.tools;
      body.tool_choice = "auto";
    }
    if (options.jsonSchema) {
      body.response_format = { type: "json_object" };
    }
    if (stream) {
      body.stream_options = { include_usage: true };
    }
    return body;
  }
}

function mapFinish(reason: string | undefined | null): ChatResponse["finishReason"] {
  switch (reason) {
    case "tool_calls":
      return "tool_calls";
    case "length":
      return "length";
    case "stop":
      return "stop";
    default:
      return "stop";
  }
}
