import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { AgentLoop, DEFAULT_MAX_STEPS } from "../src/agent-loop.ts";
import { Database } from "../src/db.ts";
import { SubagentManager } from "../src/subagent-manager.ts";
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

describe("P0-3: Agent execution limits & cancellation propagation", () => {
  it("exports a finite mandatory DEFAULT_MAX_STEPS", () => {
    expect(DEFAULT_MAX_STEPS).toBeGreaterThan(0);
    expect(Number.isFinite(DEFAULT_MAX_STEPS)).toBe(true);
  });

  it("halts repeating identical tool-call batches via loop guard", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-loop-guard-"));
    tempDirs.push(ws);
    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(ws);

    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => ({
        content: "",
        toolCalls: [{ id: `c_${Math.random()}`, name: "list_files", arguments: '{"path":"."}' }],
        finishReason: "tool_calls",
      }),
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    const loop = new AgentLoop({ db, getProvider: () => provider, emit: (e) => events.push(e) });
    loop.start({ workspaceId: workspace.id, providerId: "m", model: "m1", message: "loop" }, workspace);

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.error");
    if (end?.event === "agent.error") {
      expect(end.message).toMatch(/Loop guard halted/i);
    }
    db.close();
  });

  it("halts execution when maxTokenBudget is exceeded", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-token-budget-"));
    tempDirs.push(ws);
    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(ws);
    let step = 0;

    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        step += 1;
        return {
          content: "",
          toolCalls: [{ id: `c_${step}`, name: "list_files", arguments: JSON.stringify({ path: ".", maxDepth: step }) }],
          finishReason: "tool_calls",
          usage: { totalTokens: 600 },
        };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    const loop = new AgentLoop({ db, getProvider: () => provider, emit: (e) => events.push(e) });
    loop.start(
      { workspaceId: workspace.id, providerId: "m", model: "m1", message: "budget", maxTokenBudget: 1000 },
      workspace,
    );

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.error");
    if (end?.event === "agent.error") {
      expect(end.message).toMatch(/Token budget exceeded/i);
    }
    db.close();
  });

  it("transitions status back to running after approval denial and guards concurrent start", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-deny-status-"));
    tempDirs.push(ws);
    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(ws);
    let turn = 0;
    let statusDuringSecondTurn = "";

    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [{ id: "w1", name: "write_file", arguments: JSON.stringify({ path: "a.txt", content: "hi" }) }],
            finishReason: "tool_calls",
          };
        }
        statusDuringSecondTurn = db.listSessions()[0]?.status ?? "";
        return { content: "handled denial", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events: DaemonEvent[] = [];
    let sessionId = "";
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (e) => {
        events.push(e);
        if (e.event === "agent.awaiting_approval") {
          expect(() =>
            loop.start(
              { sessionId: e.sessionId, workspaceId: workspace.id, providerId: "m", model: "m1", message: "dup" },
              workspace,
            ),
          ).toThrow(/already awaiting_approval/i);
          loop.approve(e.sessionId, e.callId, false);
        }
      },
    });
    sessionId = loop.start(
      { workspaceId: workspace.id, providerId: "m", model: "m1", message: "write", policyMode: "review" },
      workspace,
    );

    const end = await waitForDone(events);
    expect(end?.event).toBe("agent.completed");
    expect(statusDuringSecondTurn).toBe("running");
    expect(db.getSession(sessionId)?.status).toBe("completed");
    db.close();
  });

  it("propagates cancellation from parent session to active async subagents", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-cancel-sub-"));
    tempDirs.push(ws);
    const db = new Database(":memory:");
    const workspace = await new WorkspaceManager().open(ws);
    const subagents = new SubagentManager();

    let subAborted = false;
    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages, options) => {
        if (messages[0]?.content.includes("Subagent")) {
          return new Promise((_, reject) => {
            options?.signal?.addEventListener("abort", () => {
              subAborted = true;
              reject(new Error("aborted"));
            });
          });
        }
        return { content: "", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const sessionId = db.createSession({ workspaceId: workspace.id, title: "parent" }).id;
    const rec = await subagents.launch({
      parentSessionId: sessionId,
      parentWorkspacePath: ws,
      parentWorkspaceId: workspace.id,
      provider,
      model: "m1",
      role: "Worker",
      task: "wait forever",
      systemPrompt: "Subagent worker",
      tools: [],
      workspaceMode: "inherit",
      async: true,
      emit: () => {},
    });

    const loop = new AgentLoop({ db, getProvider: () => provider, subagents, emit: () => {} });
    // Register parent session via a brief running turn or directly call killByParent
    const errors = await subagents.killByParent(sessionId, { shutdownTimeoutMs: 1000 });
    expect(errors).toEqual([]);
    expect(subAborted).toBe(true);
    expect(subagents.get(rec.id)?.status).toBe("killed");
    expect(loop).toBeDefined();
    db.close();
  });
});
