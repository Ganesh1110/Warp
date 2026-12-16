import { describe, it, expect, vi } from "vitest";
import { createRequire } from "node:module";

vi.mock("node:sqlite", async () => {
  return createRequire(import.meta.url)("node:sqlite");
});

import { Database } from "../src/db.ts";

describe("Compatibility run persistence", () => {
  it("stores and returns the latest compatibility run per provider and model", () => {
    const db = new Database(":memory:");
    db.upsertProvider({
      id: "ollama-local",
      kind: "ollama",
      label: "Ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen2.5-coder:7b",
    });

    db.recordCompatibilityRun({
      providerId: "ollama-local",
      model: "qwen2.5-coder:7b",
      score: 60,
      level: "tool_compatible",
      report: JSON.stringify({ providerId: "ollama-local", model: "qwen2.5-coder:7b", score: 60, level: "tool_compatible" }),
    });

    db.recordCompatibilityRun({
      providerId: "ollama-local",
      model: "qwen2.5-coder:7b",
      score: 95,
      level: "agent_compatible",
      report: JSON.stringify({ providerId: "ollama-local", model: "qwen2.5-coder:7b", score: 95, level: "agent_compatible" }),
    });

    db.recordCompatibilityRun({
      providerId: "ollama-local",
      model: "llama3.2:3b",
      score: 40,
      level: "chat_compatible",
      report: JSON.stringify({ providerId: "ollama-local", model: "llama3.2:3b", score: 40, level: "chat_compatible" }),
    });

    const latest = db.listLatestCompatibilityRuns() as { providerId: string; model: string; score: number }[];
    expect(latest).toHaveLength(2);
    const qwen = latest.find((r) => r.model === "qwen2.5-coder:7b");
    expect(qwen?.score).toBe(95);
  });
});
