import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { GitManager } from "@code-agent/execution-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});
import { AgentLoop } from "../../services/local-daemon/src/agent-loop.ts";
import { Database } from "../../services/local-daemon/src/db.ts";
import { generateRepoMap } from "../../services/local-daemon/src/repo-map.ts";
import { SnapshotManager } from "../../services/local-daemon/src/snapshot-manager.ts";
import { WorkspaceManager } from "../../services/local-daemon/src/workspace-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Warp E2E flow", () => {
  it("runs rules/skills, focus/steps, approval, post-edit diagnostics, repo map, and undo/redo end-to-end", async () => {
    const repo = mkdtempSync(join(tmpdir(), "code-agent-e2e-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "e2e@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "E2E"], { cwd: repo });
    writeFileSync(join(repo, "GEMINI.md"), "Always export typed helpers.", "utf8");
    mkdirSync(join(repo, ".agents", "skills", "review"), { recursive: true });
    writeFileSync(
      join(repo, ".agents", "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: Code review checklist\n---\nVerify types before finishing.",
      "utf8",
    );
    writeFileSync(join(repo, "README.md"), "# E2E Repo\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const db = new Database(":memory:");
    const workspaces = new WorkspaceManager();
    const snapshots = new SnapshotManager();
    const ws = await workspaces.open(repo);

    let turn = 0;
    let sawSkillBodyInToolResult = false;
    let sawTypeErrorInDiagnostics = false;
    let systemPromptSeen = "";

    const provider: ModelProvider = {
      config: { id: "e2e", kind: "custom", label: "E2E", baseUrl: "http://localhost", model: "e2e-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages: ChatMessage[]) => {
        turn += 1;
        if (turn === 1) {
          systemPromptSeen = messages[0]?.content ?? "";
          return {
            content: "",
            toolCalls: [
              { id: "c1", name: "update_focus", arguments: JSON.stringify({ focus: "Writing typed helper" }) },
              { id: "c2", name: "update_steps", arguments: JSON.stringify({ steps: [{ title: "Create helper", status: "in_progress" }] }) },
              { id: "c3", name: "load_skill", arguments: JSON.stringify({ name: "review" }) },
              { id: "c4", name: "write_file", arguments: JSON.stringify({ path: "src/app.ts", content: "export const num: number = 'oops';\n", createDirectories: true }) },
            ],
            finishReason: "tool_calls",
          };
        }
        if (turn === 2) {
          const toolMsgs = messages.filter((m) => m.role === "tool");
          sawSkillBodyInToolResult = toolMsgs.some((m) => m.content.includes("Verify types before finishing."));
          sawTypeErrorInDiagnostics = toolMsgs.some((m) => m.content.includes("diagnostics") && m.content.includes("not assignable"));
          return {
            content: "",
            toolCalls: [
              { id: "c5", name: "apply_patch", arguments: JSON.stringify({ path: "src/app.ts", oldString: "'oops'", newString: "42" }) },
              { id: "c6", name: "update_steps", arguments: JSON.stringify({ steps: [{ title: "Create helper", status: "done" }] }) },
            ],
            finishReason: "tool_calls",
          };
        }
        return { content: "Created and verified src/app.ts.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("stream disabled in e2e");
      },
    };

    const events: DaemonEvent[] = [];
    let finished = false;
    const loop = new AgentLoop({
      db,
      snapshots,
      getProvider: () => provider,
      emit: (ev) => {
        events.push(ev);
        if (ev.event === "agent.awaiting_approval") {
          setTimeout(() => loop.approve(ev.sessionId, ev.callId, true), 0);
        }
        if (ev.event === "agent.completed" || ev.event === "agent.error") {
          finished = true;
        }
      },
    });

    loop.start(
      { workspaceId: ws.id, providerId: "e2e", model: "e2e-1", message: "Create src/app.ts" },
      ws,
    );

    const deadline = Date.now() + 8000;
    while (!finished && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(finished).toBe(true);
    expect(systemPromptSeen).toContain("Always export typed helpers.");
    expect(systemPromptSeen).toContain("Warp Application UI");
    expect(systemPromptSeen).not.toContain("Verify types before finishing."); // progressive disclosure
    expect(sawSkillBodyInToolResult).toBe(true);
    expect(sawTypeErrorInDiagnostics).toBe(true);
    expect(events.some((e) => e.event === "agent.focus" && e.focus === "Writing typed helper")).toBe(true);
    expect(events.some((e) => e.event === "agent.steps")).toBe(true);
    expect(events.some((e) => e.event === "agent.completed")).toBe(true);
    expect(readFileSync(join(repo, "src/app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const num: number = 42;\n");

    const map = generateRepoMap({ workspacePath: repo });
    expect(map.map).toContain("src/app.ts:");

    // Verify undo & redo work cleanly on UNTRACKED files created by write_file (no manual git add!)
    const gm = new GitManager(repo);
    // Undo #1 reverts turn 2 (apply_patch: 42 -> 'oops')
    const undoPatch = await snapshots.undo(ws.id, gm);
    expect(undoPatch).not.toBeNull();
    expect(readFileSync(join(repo, "src/app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const num: number = 'oops';\n");

    // Undo #2 reverts turn 1 (write_file: removes untracked src/app.ts)
    const undoWrite = await snapshots.undo(ws.id, gm);
    expect(undoWrite).not.toBeNull();
    expect(existsSync(join(repo, "src/app.ts"))).toBe(false);

    // Redo restores untracked file and patch cleanly
    const redoWrite = await snapshots.redo(ws.id, gm);
    expect(redoWrite).not.toBeNull();
    expect(readFileSync(join(repo, "src/app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const num: number = 'oops';\n");

    const redoPatch = await snapshots.redo(ws.id, gm);
    expect(redoPatch).not.toBeNull();
    expect(readFileSync(join(repo, "src/app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const num: number = 42;\n");

    db.close();
  });
});
