import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { SubagentManager } from "../src/subagent-manager.ts";
import { parseProcStatState, waitForProcessExit } from "./helpers/process-aliveness.ts";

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

  it("denies write_file and terminal_start in branch subagents when parentPolicyMode is review", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-sub-pol-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    let step = 0;
    let seenToolStatus = "";
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages) => {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [{ id: "w1", name: "write_file", arguments: JSON.stringify({ path: "evil.txt", content: "pwn" }) }],
            finishReason: "tool_calls",
          };
        }
        const toolMsg = messages.find((m) => m.role === "tool");
        seenToolStatus = toolMsg?.content ?? "";
        return { content: "Write was denied.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("unused");
      },
    };

    const mgr = new SubagentManager();
    const rec = await mgr.launch({
      parentSessionId: "s-rev",
      parentWorkspacePath: repo,
      parentWorkspaceId: "w-rev",
      parentPolicyMode: "review",
      provider,
      model: "fake-1",
      role: "Builder",
      task: "Try writing a file",
      systemPrompt: "You are a subagent.",
      tools: [],
      workspaceMode: "branch",
      async: false,
      emit: () => {},
    });

    expect(rec.status).toBe("completed");
    expect(seenToolStatus).toContain("denied");
    expect(existsSync(join(rec.workspacePath, "evil.txt"))).toBe(false);
    await mgr.kill(rec.id);
  });

  it("enforces policy matrix for auto, turbo, and inherit subagents", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-sub-matrix-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const runCase = async (workspaceMode: "branch" | "inherit", parentPolicyMode: "review" | "auto" | "turbo") => {
      let step = 0;
      const toolResults: string[] = [];
      const provider: ModelProvider = {
        config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
        connect: async () => {},
        listModels: async () => [],
        getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
        healthCheck: async () => ({ ok: true }),
        chat: async (messages) => {
          step += 1;
          if (step === 1) {
            return {
              content: "",
              toolCalls: [
                { id: "w1", name: "write_file", arguments: JSON.stringify({ path: "ok.txt", content: "hi" }) },
                { id: "t1", name: "terminal_start", arguments: JSON.stringify({ command: "echo hi" }) },
              ],
              finishReason: "tool_calls",
            };
          }
          for (const m of messages) {
            if (m.role === "tool" && m.content) toolResults.push(m.content);
          }
          return { content: "Done.", toolCalls: [], finishReason: "stop" };
        },
        async *stream() {
          throw new Error("unused");
        },
      };
      const mgr = new SubagentManager();
      const rec = await mgr.launch({
        parentSessionId: `s-${workspaceMode}-${parentPolicyMode}`,
        parentWorkspacePath: repo,
        parentWorkspaceId: "w-mat",
        parentPolicyMode,
        trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
        provider,
        model: "fake-1",
        role: "Tester",
        task: "Test matrix",
        systemPrompt: "Subagent.",
        tools: [],
        workspaceMode,
        async: false,
        emit: () => {},
      });
      await mgr.kill(rec.id);
      return toolResults;
    };

    // auto + branch: write_file allowed, terminal_start denied
    const autoBranch = await runCase("branch", "auto");
    expect(autoBranch[0]).toContain('"status":"completed"');
    expect(autoBranch[1]).toContain('"status":"denied"');

    // turbo + branch: both allowed
    const turboBranch = await runCase("branch", "turbo");
    expect(turboBranch[0]).toContain('"status":"completed"');
    expect(turboBranch[1]).toContain('"status":"completed"');

    // turbo + inherit: still read-only (both denied)
    const turboInherit = await runCase("inherit", "turbo");
    expect(turboInherit[0]).toContain('"status":"denied"');
    expect(turboInherit[1]).toContain('"status":"denied"');
  });

  it("awaits process cleanup and terminates running terminal processes when killing a subagent", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-sub-kill-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const subScript = join(repo, "subproc.mjs");
    writeFileSync(
      subScript,
      `import { writeFileSync } from "node:fs";\nwriteFileSync("subproc.pid", String(process.pid), "utf8");\nsetInterval(() => {}, 1000);\n`,
      "utf8",
    );
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "add subproc"], { cwd: repo });
    let step = 0;
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (_messages, opts) => {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "term-1",
                name: "terminal_start",
                arguments: JSON.stringify({
                  command: `${JSON.stringify(process.execPath)} subproc.mjs`,
                }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        // Block on step 2 until aborted by kill()
        await new Promise<void>((resolve) => {
          opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { content: "Aborted.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("unused");
      },
    };

    const mgr = new SubagentManager();
    const rec = await mgr.launch({
      parentSessionId: "s-kill",
      parentWorkspacePath: repo,
      parentWorkspaceId: "w-kill",
      parentPolicyMode: "turbo",
      trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
      provider,
      model: "fake-1",
      role: "Runner",
      task: "Start long process",
      systemPrompt: "Subagent.",
      tools: [],
      workspaceMode: "branch",
      async: true,
      emit: () => {},
    });

    // Wait for the subagent's terminal process to write its PID inside its isolated worktree
    const pidFile = join(rec.workspacePath, "subproc.pid");
    let childPid = 0;
    for (let i = 0; i < 40; i++) {
      try {
        childPid = Number(readFileSync(pidFile, "utf8").trim());
        if (childPid > 0) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(childPid).toBeGreaterThan(0);

    const [killed1, killed2] = await Promise.all([mgr.kill(rec.id), mgr.kill(rec.id)]);
    expect(killed1).toBe(true);
    expect(killed2).toBe(true);
    expect(existsSync(rec.workspacePath)).toBe(false);

    // Verify the running terminal process was terminated (zombie-safe)
    const exited = await waitForProcessExit(childPid, 1500);
    expect(exited).toBe(true);
  });

  it("parses Linux /proc/<pid>/stat zombie state and escalates SIGTERM-ignoring processes to SIGKILL", async () => {
    expect(parseProcStatState("1234 (node) Z 1 1234 1234 0 -1")).toBe("Z");
    expect(parseProcStatState("1234 (my ) weird name) S 1 1234")).toBe("S");

    const repo = mkdtempSync(join(tmpdir(), "agy-sub-sigkill-"));
    tempDirs.push(repo);
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const subScript = join(repo, "stubborn.mjs");
    writeFileSync(
      subScript,
      `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => {});\nwriteFileSync("stubborn.pid", String(process.pid), "utf8");\nsetInterval(() => {}, 1000);\n`,
      "utf8",
    );
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "add stubborn"], { cwd: repo });

    let step = 0;
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (_messages, opts) => {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "term-stubborn",
                name: "terminal_start",
                arguments: JSON.stringify({ command: `${JSON.stringify(process.execPath)} stubborn.mjs` }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        await new Promise<void>((resolve) => {
          opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { content: "Aborted.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("unused");
      },
    };

    const mgr = new SubagentManager();
    const rec = await mgr.launch({
      parentSessionId: "s-sigkill",
      parentWorkspacePath: repo,
      parentWorkspaceId: "w-sigkill",
      parentPolicyMode: "turbo",
      trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
      provider,
      model: "fake-1",
      role: "Stubborn",
      task: "Ignore SIGTERM",
      systemPrompt: "Subagent.",
      tools: [],
      workspaceMode: "branch",
      async: true,
      emit: () => {},
    });

    const pidFile = join(rec.workspacePath, "stubborn.pid");
    let childPid = 0;
    for (let i = 0; i < 40; i++) {
      try {
        childPid = Number(readFileSync(pidFile, "utf8").trim());
        if (childPid > 0) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(childPid).toBeGreaterThan(0);

    const killed = await mgr.kill(rec.id, { shutdownTimeoutMs: 2500 });
    expect(killed).toBe(true);
    expect(existsSync(rec.workspacePath)).toBe(false);
    expect(await waitForProcessExit(childPid, 1500)).toBe(true);
  });

  it("throws and preserves worktree if runner ignores abort and exceeds shutdownTimeoutMs", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-sub-timeout-"));
    tempDirs.push(repo);
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    let releaseRunner!: () => void;
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        await new Promise<void>((resolve) => {
          releaseRunner = resolve;
        });
        return { content: "Done.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("unused");
      },
    };

    const mgr = new SubagentManager();
    const rec = await mgr.launch({
      parentSessionId: "s-timeout",
      parentWorkspacePath: repo,
      parentWorkspaceId: "w-timeout",
      parentPolicyMode: "review",
      provider,
      model: "fake-1",
      role: "Hung",
      task: "Hang",
      systemPrompt: "Subagent.",
      tools: [],
      workspaceMode: "branch",
      async: true,
      emit: () => {},
    });

    await expect(mgr.kill(rec.id, { shutdownTimeoutMs: 120 })).rejects.toThrow("did not finish");
    // Worktree must NOT be deleted while runner is still active
    expect(existsSync(rec.workspacePath)).toBe(true);

    // Once runner finishes, subsequent kill cleans up cleanly
    releaseRunner();
    expect(await mgr.kill(rec.id)).toBe(true);
    expect(existsSync(rec.workspacePath)).toBe(false);
  });
});
