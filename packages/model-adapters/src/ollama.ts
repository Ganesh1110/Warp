import type {
  ChatChunk,
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ModelCapabilities,
  ModelDescriptor,
  ModelToolCall,
  ProviderConfig,
  TokenUsage,
} from "@code-agent/agent-contracts";
import { BaseProvider, normalizeToolCalls, parseNdjson, toUsage } from "./base.ts";

interface OllamaMessage {
  role: string;
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
}

export class OllamaProvider extends BaseProvider {
  constructor(config: ProviderConfig, apiKey?: string) {
    super({ ...config, baseUrl: config.baseUrl || "http://127.0.0.1:11434" }, apiKey);
  }

  async connect(): Promise<void> {
    const health = await this.healthCheck();
    if (!health.ok) throw new Error(`Ollama unavailable: ${health.detail ?? "unknown"}`);
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await fetch(this.joinUrl("/api/tags"), { signal: AbortSignal.timeout(8_000) });
      return { ok: res.ok, detail: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const res = await fetch(this.joinUrl("/api/tags"), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Failed to list Ollama models: HTTP ${res.status}`);
    const body = (await res.json()) as { models?: { name: string }[] };
    return (body.models ?? []).map((m) => ({
      id: m.name,
      providerId: this.config.id,
      label: m.name,
      contextLength: this.config.contextLength,
    }));
  }

  async getCapabilities(model: string): Promise<ModelCapabilities> {
    return { chat: true, streaming: true, tools: true, jsonMode: true, vision: /vision|llava/i.test(model) };
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    const res = await fetch(this.joinUrl("/api/chat"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.buildBody(messages, options, false)),
      signal: options.signal,
    });
    if (!res.ok) throw new Error(`Ollama chat failed: HTTP ${res.status}`);
    const json = (await res.json()) as {
      message?: { content?: string; tool_calls?: unknown };
      done_reason?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };
    return {
      content: json.message?.content ?? "",
      toolCalls: normalizeToolCalls(json.message?.tool_calls),
      finishReason: json.message?.tool_calls ? "tool_calls" : "stop",
      usage: usage(json.prompt_eval_count, json.eval_count),
    };
  }

  async *stream(messages: ChatMessage[], options: ChatOptions = {}): AsyncGenerator<ChatChunk> {
    const res = await fetch(this.joinUrl("/api/chat"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.buildBody(messages, options, true)),
      signal: options.signal,
    });
    if (!res.ok) throw new Error(`Ollama stream failed: HTTP ${res.status}`);

    for await (const raw of parseNdjson(res)) {
      const json = raw as {
        message?: { content?: string; tool_calls?: unknown };
        done?: boolean;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const toolCalls: ModelToolCall[] = normalizeToolCalls(json.message?.tool_calls);
      if (json.message?.content) yield { delta: json.message.content };
      if (json.done) {
        yield {
          delta: "",
          toolCalls: toolCalls.length ? toolCalls : undefined,
          finishReason: toolCalls.length ? "tool_calls" : "stop",
          usage: usage(json.prompt_eval_count, json.eval_count),
        };
        return;
      }
      if (toolCalls.length) yield { delta: "", toolCalls };
    }
  }

  private buildBody(messages: ChatMessage[], options: ChatOptions, stream: boolean): Record<string, unknown> {
    const mapped: OllamaMessage[] = messages.map((m) => {
      const msg: OllamaMessage = { role: m.role, content: m.content };
      if (m.role === "user" && m.images?.length) {
        msg.images = m.images.map((img) => img.dataUrl.replace(/^data:[^;]+;base64,/, ""));
      }
      if (m.role === "assistant" && m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            const p = JSON.parse(c.arguments || "{}");
            if (p && typeof p === "object" && !Array.isArray(p)) {
              parsedArgs = p as Record<string, unknown>;
            }
          } catch {
            parsedArgs = {};
          }
          return { function: { name: c.name, arguments: parsedArgs } };
        });
      }
      if (m.role === "tool" && m.name) {
        (msg as OllamaMessage & { tool_name?: string }).tool_name = m.name;
      }
      return msg;
    });
    const body: Record<string, unknown> = {
      model: options.model ?? this.defaultModel(),
      messages: mapped,
      stream,
      options: {
        temperature: options.temperature ?? 0.2,
        num_predict: options.maxOutputTokens ?? this.config.maxOutputTokens,
      },
    };
    if (options.tools?.length) body.tools = options.tools;
    if (options.jsonSchema) body.format = options.jsonSchema;
    return body;
  }
}

function usage(prompt: number | undefined, completion: number | undefined): TokenUsage | undefined {
  if (prompt === undefined && completion === undefined) return undefined;
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: (prompt ?? 0) + (completion ?? 0),
  };
}
