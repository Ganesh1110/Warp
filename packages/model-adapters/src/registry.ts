import type { ModelProvider, ProviderConfig } from "@code-agent/agent-contracts";
import { OpenAICompatibleProvider } from "./openai-compatible.ts";
import { OllamaProvider } from "./ollama.ts";

export interface SecretResolver {
  resolve(apiKeyRef: string): Promise<string | undefined>;
}

export function createProvider(config: ProviderConfig, apiKey?: string): ModelProvider {
  switch (config.kind) {
    case "ollama":
      return new OllamaProvider(config, apiKey);
    case "lmstudio":
    case "llamacpp":
    case "vllm":
    case "openai-compatible":
    case "infospica":
    case "custom":
      return new OpenAICompatibleProvider(config, apiKey);
    default:
      throw new Error(`Unsupported provider kind: ${(config as ProviderConfig).kind}`);
  }
}

export class ProviderRegistry {
  private readonly providers = new Map<string, ModelProvider>();

  constructor(private readonly secrets?: SecretResolver) {}

  async register(config: ProviderConfig): Promise<ModelProvider> {
    let apiKey: string | undefined;
    if (config.apiKeyRef && this.secrets) {
      apiKey = await this.secrets.resolve(config.apiKeyRef);
    }
    const provider = createProvider(config, apiKey);
    this.providers.set(config.id, provider);
    return provider;
  }

  get(id: string): ModelProvider | undefined {
    return this.providers.get(id);
  }

  unregister(id: string): boolean {
    return this.providers.delete(id);
  }

  require(id: string): ModelProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`Provider not registered: ${id}`);
    return provider;
  }

  list(): ModelProvider[] {
    return [...this.providers.values()];
  }

  async healthCheckAll(): Promise<Record<string, { ok: boolean; detail?: string }>> {
    const result: Record<string, { ok: boolean; detail?: string }> = {};
    for (const [id, provider] of this.providers) {
      result[id] = await provider.healthCheck();
    }
    return result;
  }
}

export { OpenAICompatibleProvider } from "./openai-compatible.ts";
export { OllamaProvider } from "./ollama.ts";
export * from "./base.ts";
