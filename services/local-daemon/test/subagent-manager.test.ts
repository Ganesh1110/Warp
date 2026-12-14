import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { SubagentManager } from "../src/subagent-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("SubagentManager worktree isolation", () => {
  it("runs a branch-isolated subagent in a git worktree and cleans up on kill", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-sub-repo-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => ({ content: "Subagent finished in worktree.", toolCalls: [], finishReason: "stop" }),
      async *stream() {
        throw new Error("unused");
      },
    };

    const events: DaemonEvent[] = [];
    const mgr = new SubagentManager();
    const rec = await mgr.launch({
      parentSessionId: "s1",
      parentWorkspacePath: repo,
      parentWorkspaceId: "w1",
      provider,
      model: "fake-1",
      role: "Feature Builder",
      task: "Do isolated work",
      systemPrompt: "You are a subagent.",
      tools: [],
      workspaceMode: "branch",
      async: false,
      emit: (e) => events.push(e),
    });

    expect(rec.status).toBe("completed");
    expect(rec.workspaceMode).toBe("branch");
    expect(rec.workspacePath).not.toBe(repo);
    expect(existsSync(rec.workspacePath)).toBe(true);
    expect(rec.summary).toBe("Subagent finished in worktree.");
    expect(events.some((e) => e.event === "agent.subagent.updated" && e.status === "completed")).toBe(true);

    const killed = await mgr.kill(rec.id);
    expect(killed).toBe(true);
    expect(existsSync(rec.workspacePath)).toBe(false);
  });
});
