import { z } from "zod";

export const Role = z.enum(["system", "user", "assistant", "tool"]);
export type Role = z.infer<typeof Role>;

export interface ImageAttachment {
  name?: string;
  mimeType?: string;
  dataUrl: string;
}

export interface DocumentAttachment {
  name: string;
  mimeType?: string;
  dataBase64: string;
}

export interface ChatMessage {
  role: Role;
  content: string;
  images?: ImageAttachment[];
  toolCallId?: string;
  name?: string;
  toolCalls?: ModelToolCall[];
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
  tools?: unknown[];
  jsonSchema?: Record<string, unknown>;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "error" | "cancelled";

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ChatChunk {
  delta: string;
  toolCalls?: ModelToolCall[];
  finishReason?: FinishReason;
  usage?: TokenUsage;
}

export interface ChatResponse {
  content: string;
  toolCalls: ModelToolCall[];
  finishReason: FinishReason;
  usage?: TokenUsage;
}

export const ProviderKind = z.enum(["ollama", "lmstudio", "openai-compatible", "llamacpp", "vllm", "infospica", "custom"]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  apiKeyRef?: string;
  model?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  headers?: Record<string, string>;
}

export interface ModelDescriptor {
  id: string;
  providerId: string;
  label: string;
  contextLength?: number;
  supportsTools?: boolean;
}

export interface ModelCapabilities {
  chat: boolean;
  streaming: boolean;
  tools: boolean;
  jsonMode: boolean;
  vision: boolean;
}
