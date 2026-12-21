import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { SubagentManager } from "../src/subagent-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeProvider(impl: ModelProvider["chat"]): ModelProvider {
  return {
    config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "f1" },
    connect: async () => {},
    listModels: async () => [],
    getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
    healthCheck: async () => ({ ok: true }),
    chat: impl,
    async *stream() {
      throw new Error("unused");
    },
  };
}

describe("V-07: Subagent governance (depth, budgets, allowlist, recursive cancel)", () => {
  it("rejects launching beyond maxDepth", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-sub-depth-"));
    tempDirs.push(ws);
    const mgr = new SubagentManager();

    await expect(
      mgr.launch({
        parentSessionId: "s1",
        depth: 2,
        maxDepth: 1,
        parentWorkspacePath: ws,
        parentWorkspaceId: "w1",
        provider: makeProvider(async () => ({ content: "ok", toolCalls: [], finishReason: "stop" })),
        model: "f1",
        role: "TooDeep",
        task: "nope",
        systemPrompt: "sub",
        tools: [],
        workspaceMode: "inherit",
        emit: () => {},
      }),
    ).rejects.toThrow(/Maximum subagent delegation depth exceeded/i);
  });

  it("enforces runtime tool allowlist inside subagent loop", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-sub-allowlist-"));
    tempDirs.push(ws);
    const mgr = new SubagentManager();
    let sawDenied = false;
    let turn = 0;

    const rec = await mgr.launch({
      parentSessionId: "s2",
      depth: 0,
      maxDepth: 1,
      parentWorkspacePath: ws,
      parentWorkspaceId: "w2",
      provider: makeProvider(async (messages) => {
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [{ id: "bad", name: "invoke_subagent", arguments: '{"role":"child","task":"x"}' }],
            finishReason: "tool_calls",
          };
        }
        sawDenied = messages.some((m) => m.role === "tool" && m.content.includes("not in this subagent's allowlist"));
        return { content: "handled", toolCalls: [], finishReason: "stop" };
      }),
      model: "f1",
      role: "Restricted",
      task: "try disallowed tool",
      systemPrompt: "sub",
      tools: [{ type: "function", function: { name: "read_file", description: "read", parameters: {} } }],
      workspaceMode: "inherit",
      emit: () => {},
    });

    expect(rec.status).toBe("completed");
    expect(sawDenied).toBe(true);
  });

  it("fails subagent when token budget is exceeded", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-sub-budget-"));
    tempDirs.push(ws);
    const mgr = new SubagentManager();
    let step = 0;

    const rec = await mgr.launch({
      parentSessionId: "s3",
      maxTokenBudget: 500,
      parentWorkspacePath: ws,
      parentWorkspaceId: "w3",
      provider: makeProvider(async () => {
        step += 1;
        return {
          content: "",
          toolCalls: [{ id: `t_${step}`, name: "list_files", arguments: '{"path":"."}' }],
          finishReason: "tool_calls",
          usage: { totalTokens: 600 },
        };
      }),
      model: "f1",
      role: "Expensive",
      task: "burn tokens",
      systemPrompt: "sub",
      tools: [{ type: "function", function: { name: "list_files", description: "list", parameters: {} } }],
      workspaceMode: "inherit",
      emit: () => {},
    });

    expect(rec.status).toBe("failed");
    expect(rec.error).toMatch(/token budget exceeded/i);
  });

  it("recursively cancels child subagents when parent subagent is killed", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-sub-tree-"));
    tempDirs.push(ws);
    const mgr = new SubagentManager();
    let childAborted = false;

    const waitingProvider = (onAbort?: () => void) =>
      makeProvider(async (_msgs, opts) => {
        return new Promise((_, reject) => {
          opts?.signal?.addEventListener("abort", () => {
            onAbort?.();
            reject(new Error("aborted"));
          });
        });
      });

    const parent = await mgr.launch({
      parentSessionId: "s4",
      depth: 0,
      maxDepth: 2,
      parentWorkspacePath: ws,
      parentWorkspaceId: "w4",
      provider: waitingProvider(),
      model: "f1",
      role: "Parent",
      task: "wait",
      systemPrompt: "parent",
      tools: [],
      workspaceMode: "inherit",
      async: true,
      emit: () => {},
    });

    const child = await mgr.launch({
      parentSessionId: "s4",
      parentSubagentId: parent.id,
      depth: 1,
      maxDepth: 2,
      parentWorkspacePath: ws,
      parentWorkspaceId: "w4",
      provider: waitingProvider(() => {
        childAborted = true;
      }),
      model: "f1",
      role: "Child",
      task: "wait",
      systemPrompt: "child",
      tools: [],
      workspaceMode: "inherit",
      async: true,
      emit: () => {},
    });

    const killed = await mgr.kill(parent.id, { shutdownTimeoutMs: 1500 });
    expect(killed).toBe(true);
    expect(childAborted).toBe(true);
    expect(mgr.get(parent.id)?.status).toBe("killed");
    expect(mgr.get(child.id)?.status).toBe("killed");
  });
});
