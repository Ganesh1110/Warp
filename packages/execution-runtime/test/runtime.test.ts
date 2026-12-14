import { describe, it, expect, beforeAll } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTools } from "../src/file-tools.ts";
import { ProcessManager } from "../src/process-manager.ts";
import { ChildProcessSpawner } from "../src/pty.ts";

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "code-agent-runtime-"));
  await writeFile(join(workspace, "hello.ts"), "export const x = 1;\n", "utf8");
  await writeFile(join(workspace, "notes.md"), "The quick brown fox\njumps over the dog\n", "utf8");
});

describe("FileTools", () => {
  it("lists files in the workspace", async () => {
    const tools = new FileTools(workspace);
    const entries = await tools.listFiles({ path: ".", recursive: true });
    expect(entries.some((e) => e.path === "hello.ts")).toBe(true);
    expect(entries.some((e) => e.path === "notes.md")).toBe(true);
  });

  it("reads a line range", async () => {
    const tools = new FileTools(workspace);
    const file = await tools.readFile({ path: "notes.md", startLine: 2, endLine: 2 });
    expect(file.content).toBe("jumps over the dog");
  });

  it("writes and patches a file", async () => {
    const tools = new FileTools(workspace);
    await tools.writeFile({ path: "src/new.ts", content: "const a = 1;\n" });
    const patched = await tools.applyPatch({ path: "src/new.ts", oldString: "const a = 1;", newString: "const a = 2;" });
    expect(patched.replacements).toBe(1);
    const content = await readFile(join(workspace, "src/new.ts"), "utf8");
    expect(content).toContain("const a = 2;");
  });

  it("refuses to escape the workspace", async () => {
    const tools = new FileTools(workspace);
    await expect(tools.readFile({ path: "/etc/hosts" })).rejects.toThrow(/outside workspace/);
  });

  it("searches code content", async () => {
    const tools = new FileTools(workspace);
    const hits = await tools.searchCode({ pattern: "quick brown" });
    expect(hits.some((h) => h.path === "notes.md")).toBe(true);
  });
});

describe("ProcessManager", () => {
  it("runs a command and captures output and exit code", async () => {
    const manager = new ProcessManager({ spawner: new ChildProcessSpawner() });
    const record = manager.start(
      { command: process.execPath, args: ["-e", "console.log('hello-stdout')"], cwd: workspace },
      { sessionId: "s1", workspaceId: "w1", timeoutMs: 5000 },
    );
    await new Promise((r) => setTimeout(r, 300));
    const status = manager.status(record.processId);
    expect(status.exitCode).toBe(0);
    const slice = manager.output(record.processId, 0);
    const text = slice.chunks.map((c) => c.chunk).join("");
    expect(text).toContain("hello-stdout");
  });

  it("times out long commands", async () => {
    const manager = new ProcessManager({ spawner: new ChildProcessSpawner() });
    const record = manager.start(
      { command: process.execPath, args: ["-e", "setTimeout(()=>{}, 5000)"], cwd: workspace },
      { sessionId: "s1", workspaceId: "w1", timeoutMs: 200 },
    );
    await new Promise((r) => setTimeout(r, 600));
    expect(manager.status(record.processId).state).toBe("timed_out");
  });
});
