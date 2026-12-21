import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { AgentLoop, detectRepetitiveTail } from "../src/agent-loop.ts";
import { Database } from "../src/db.ts";
import { WorkspaceManager } from "../src/workspace-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function waitForDone(events: DaemonEvent[], timeoutMs = 4000): Promise<DaemonEvent | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const end = events.find((e) => e.event === "agent.completed" || e.event === "agent.error");
    if (end) return end;
    await new Promise((r) => setTimeout(r, 15));
  }
  return undefined;
}

describe("M2-4: Parallel read-only tools, non-sticky fallback & durable plans", () => {
  it("batches consecutive read-only tool calls in parallel and preserves result order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-m2-parallel-"));
    tempDirs.push(dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.txt"), "alpha", "utf8");
    writeFileSync(join(dir, "b.txt"), "beta", "utf8");

    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(dir);

    let turn = 0;
    const provider: ModelProvider = {
      config: { id: "p", kind: "custom", label: "P", baseUrl: "http://localhost", model: "m" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [
              { id: "tc_1", name: "read_file", arguments: '{"path":"a.txt"}' },
              { id: "tc_2", name: "read_file", arguments: '{"path":"b.txt"}' },
              { id: "tc_3", name: "list_files", arguments: '{"path":"."}' },
            ],
            finishReason: "tool_calls",
          };
        }
        return { content: "Done reading", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    const loop = new AgentLoop({ db, getProvider: () => provider, emit: (e) => events.push(e) });
    const sessionId = loop.start(
      { message: "Read files", providerId: "p", model: "m", mode: "code", policyMode: "auto" },
      workspace,
    );

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.completed");

    const toolMsgs = db.listMessages(sessionId).filter((m) => m.role === "tool");
    expect(toolMsgs.map((m) => m.tool_call_id)).toEqual(["tc_1", "tc_2", "tc_3"]);
    expect(toolMsgs[0]?.content).toContain("alpha");
    expect(toolMsgs[1]?.content).toContain("beta");
    db.close();
  });

  it("uses fallback per-turn without permanently overwriting the primary provider/model", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-m2-fallback-"));
    tempDirs.push(dir);
    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(dir);

    let primaryCalls = 0;
    let fallbackCalls = 0;
    const primary: ModelProvider = {
      config: { id: "primary", kind: "custom", label: "Primary", baseUrl: "http://localhost", model: "p1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        primaryCalls += 1;
        if (primaryCalls === 1) {
          throw new Error("HTTP 503 temporary outage");
        }
        return { content: "Primary recovered", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("HTTP 503 temporary outage");
      },
    };

    const fallback: ModelProvider = {
      config: { id: "fb", kind: "custom", label: "Fallback", baseUrl: "http://localhost", model: "f1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        fallbackCalls += 1;
        return {
          content: "",
          toolCalls: [{ id: "tc_fb", name: "list_files", arguments: '{"path":"."}' }],
          finishReason: "tool_calls",
        };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    const loop = new AgentLoop({
      db,
      getProvider: (id) => (id === "primary" ? primary : id === "fb" ? fallback : undefined),
      emit: (e) => events.push(e),
    });

    const sessionId = loop.start(
      {
        message: "Test fallback",
        providerId: "primary",
        model: "p1",
        mode: "code",
        policyMode: "auto",
        maxRetries: 0,
        fallbacks: [{ providerId: "fb", model: "f1" }],
      },
      workspace,
    );

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.completed");
    expect(fallbackCalls).toBe(1);
    expect(primaryCalls).toBe(2);
    expect(events.some((e) => e.event === "agent.thought" && e.text.includes("for this turn"))).toBe(true);
    expect(db.getSession(sessionId)?.provider_id).toBe("primary");
    expect(db.getSession(sessionId)?.model).toBe("p1");
    db.close();
  });

  it("persists update_steps plans into SQLite tasks and todos across DB reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-m2-plan-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "plan.db");
    const db = new Database(dbPath);
    const workspace = await new WorkspaceManager().open(dir);

    let turn = 0;
    const provider: ModelProvider = {
      config: { id: "p", kind: "custom", label: "P", baseUrl: "http://localhost", model: "m" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc_plan_1",
                name: "update_steps",
                arguments: JSON.stringify({
                  steps: [
                    { title: "Inspect repo", status: "in_progress" },
                    { title: "Apply patch", status: "pending" },
                  ],
                }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        if (turn === 2) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc_plan_2",
                name: "update_steps",
                arguments: JSON.stringify({
                  steps: [
                    { title: "Inspect repo", status: "done" },
                    { title: "Apply patch", status: "done" },
                  ],
                }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        return { content: "Plan finished", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    const loop = new AgentLoop({ db, getProvider: () => provider, emit: (e) => events.push(e) });
    const sessionId = loop.start(
      { message: "Make plan", providerId: "p", model: "m", mode: "code", policyMode: "auto" },
      workspace,
    );

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.completed");
    db.close();

    const reopened = new Database(dbPath);
    const plan = reopened.getSessionPlan(sessionId);
    expect(plan).not.toBeNull();
    expect(plan?.task.status).toBe("completed");
    expect(plan?.todos.map((t) => ({ description: t.description, status: t.status, position: t.position }))).toEqual([
      { description: "Inspect repo", status: "done", position: 0 },
      { description: "Apply patch", status: "done", position: 1 },
    ]);
    reopened.close();
  });

  it("detects variable-period and paragraph-cycle model repetition loops without false positives", () => {
    const loopBlock = [
      "Wait, I'll just use apply_patch to add the imports.",
      "",
      "Then I'll use apply_patch to add the endpoint.",
      "",
      "Actually, I'll just use write_file to replace the whole file.",
      "",
      "I'll do that now.",
      "",
    ].join("\n");
    expect(detectRepetitiveTail(loopBlock.repeat(3))).toBe(true);
    expect(
      detectRepetitiveTail(
        "Here is a concise summary of the change.\nWe updated the endpoint, added validation, and verified tests pass.",
      ),
    ).toBe(false);
  });
});
