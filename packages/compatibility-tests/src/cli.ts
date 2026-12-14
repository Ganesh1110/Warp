import { createProvider } from "@code-agent/model-adapters";
import type { ProviderConfig, ProviderKind } from "@code-agent/agent-contracts";
import { DEFAULT_TESTS } from "./suite.ts";
import { runCompatibilitySuite } from "./runner.ts";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const kind = (arg("kind") ?? "ollama") as ProviderKind;
  const model = arg("model") ?? (kind === "ollama" ? "llama3.1" : "default");
  const baseUrl = arg("base-url") ?? (kind === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234/v1");
  const apiKey = arg("api-key") ?? process.env.CODE_AGENT_API_KEY;

  const config: ProviderConfig = {
    id: `${kind}-cli`,
    kind,
    label: `${kind} (cli)`,
    baseUrl,
    model,
  };

  const provider = createProvider(config, apiKey);
  const health = await provider.healthCheck();
  if (!health.ok) {
    console.error(`Provider health check failed: ${health.detail ?? "unknown"}`);
    process.exitCode = 1;
    return;
  }

  const report = await runCompatibilitySuite(provider, model, DEFAULT_TESTS);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
