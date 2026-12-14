import type {
  ChatChunk,
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ModelCapabilities,
  ModelDescriptor,
  ModelProvider,
  ModelToolCall,
  ProviderConfig,
  TokenUsage,
} from "@code-agent/agent-contracts";

export abstract class BaseProvider implements ModelProvider {
  protected apiKey?: string;

  constructor(
    readonly config: ProviderConfig,
    apiKey?: string,
  ) {
    this.apiKey = apiKey;
  }

  abstract connect(): Promise<void>;
  abstract listModels(): Promise<ModelDescriptor[]>;
  abstract getCapabilities(model: string): Promise<ModelCapabilities>;
  abstract healthCheck(): Promise<{ ok: boolean; detail?: string }>;
  abstract chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;
  abstract stream(messages: ChatMessage[], options?: ChatOptions): AsyncIterable<ChatChunk>;

  protected joinUrl(path: string): string {
    return `${this.config.baseUrl.replace(/\/$/, "")}${path}`;
  }

  protected defaultModel(): string {
    return this.config.model ?? "default";
  }
}

export async function* parseSse(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of block.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.startsWith("data:")) {
            yield trimmed.slice(5).trim();
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function* parseNdjson(response: Response): AsyncGenerator<unknown> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          yield JSON.parse(line);
        } catch {
          /* skip */
        }
      }
    }
    const tail = buffer.trim();
    if (tail) {
      try {
        yield JSON.parse(tail);
      } catch {
        /* skip */
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function toUsage(usage: unknown): TokenUsage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Record<string, number>;
  return {
    promptTokens: u.prompt_tokens ?? u.prompt_eval_count,
    completionTokens: u.completion_tokens ?? u.eval_count,
    totalTokens: u.total_tokens,
  };
}

export function normalizeToolCalls(raw: unknown): ModelToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ModelToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const fn = (entry.function ?? entry) as Record<string, unknown>;
    const name = typeof fn.name === "string" ? fn.name : undefined;
    if (!name) continue;
    const argsRaw = fn.arguments;
    const args =
      typeof argsRaw === "string" ? argsRaw : typeof argsRaw === "object" && argsRaw ? JSON.stringify(argsRaw) : "{}";
    calls.push({
      id: typeof entry.id === "string" ? entry.id : `call_${calls.length}`,
      name,
      arguments: args,
    });
  }
  return calls;
}
