import { describe, it, expect, beforeAll } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeToolArguments } from "../src/argument-normalizer.ts";
import { FileTools } from "../src/file-tools.ts";
import { GitManager } from "../src/git-manager.ts";
import { ProcessManager } from "../src/process-manager.ts";
import { ChildProcessSpawner } from "../src/pty.ts";
import { ToolExecutor } from "../src/tool-executor.ts";

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "code-agent-args-"));
});

describe("normalizeToolArguments", () => {
  it("coerces string booleans, numbers, and arrays", () => {
    const out = normalizeToolArguments("run_tests", {
      command: "npm",
      args: "['run', 'test']",
      timeoutMs: "30000",
    });
    expect(out.args).toEqual(["run", "test"]);
    expect(out.timeoutMs).toBe(30000);
    expect(out.command).toBe("npm");
  });

  it("splits a plain string of args", () => {
    const out = normalizeToolArguments("terminal_start", { command: "npm", args: "run build" });
    expect(out.args).toEqual(["run", "build"]);
  });

  it("coerces booleans but leaves string fields untouched", () => {
    const out = normalizeToolArguments("write_file", {
      path: "package.json",
      content: "{'scripts': {'test': 'jest'}",
      createDirectories: "true",
    });
    expect(out.createDirectories).toBe(true);
    expect(out.content).toBe("{'scripts': {'test': 'jest'}");
  });
});

describe("ToolExecutor with loosely-typed model arguments", () => {
  it("writes a file when createDirectories is sent as a string", async () => {
    const executor = new ToolExecutor({
      workspaceRoot: workspace,
      workspaceId: "w1",
      fileTools: new FileTools(workspace),
      gitManager: new GitManager(workspace),
      processManager: new ProcessManager({ spawner: new ChildProcessSpawner() }),
      approval: () => true,
    });

    const result = await executor.execute(
      {
        id: "call_1",
        tool: "write_file",
        arguments: { createDirectories: "true", path: "pkg/created.json", content: '{"ok":true}' },
      },
      { sessionId: "s1" },
    );

    expect(result.status).toBe("completed");
    expect(existsSync(join(workspace, "pkg/created.json"))).toBe(true);
  });
});
