import type { ChatMessage, ModelProvider } from "@code-agent/agent-contracts";
import {
  buildReport,
  type CompatibilityCategory,
  type CompatibilityReport,
  type TestOutcome,
} from "./scoring.ts";

export interface CompatibilityContext {
  provider: ModelProvider;
  model: string;
  maxOutputTokens?: number;
}

export interface CompatibilityTest {
  id: string;
  name: string;
  category: CompatibilityCategory;
  run(ctx: CompatibilityContext): Promise<{ passed: boolean; detail?: string }>;
}

export interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolvePromise(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function runTests(
  tests: CompatibilityTest[],
  ctx: CompatibilityContext,
  options: RunOptions = {},
): Promise<TestOutcome[]> {
  const timeoutMs = options.timeoutMs ?? 120000;
  const outcomes: TestOutcome[] = [];
  for (const test of tests) {
    const startedAt = Date.now();
    try {
      const result = await withTimeout(test.run(ctx), timeoutMs);
      outcomes.push({
        id: test.id,
        name: test.name,
        category: test.category,
        passed: result.passed,
        detail: result.detail,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      outcomes.push({
        id: test.id,
        name: test.name,
        category: test.category,
        passed: false,
        detail: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      });
    }
  }
  return outcomes;
}

export async function runCompatibilitySuite(
  provider: ModelProvider,
  model: string,
  tests: CompatibilityTest[],
  options: RunOptions = {},
): Promise<CompatibilityReport> {
  const outcomes = await runTests(tests, { provider, model }, options);
  return buildReport(provider.config.id, model, outcomes);
}

export function messages(...content: ChatMessage[]): ChatMessage[] {
  return content;
}
