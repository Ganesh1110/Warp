import type {
  ChatChunk,
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ModelCapabilities,
  ModelDescriptor,
  ProviderConfig,
} from "./messages.ts";

export interface ModelProvider {
  readonly config: ProviderConfig;
  connect(): Promise<void>;
  listModels(): Promise<ModelDescriptor[]>;
  getCapabilities(model: string): Promise<ModelCapabilities>;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;
  stream(messages: ChatMessage[], options?: ChatOptions): AsyncIterable<ChatChunk>;
}
