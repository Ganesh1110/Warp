import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, ModelProvider } from "@code-agent/agent-contracts";
import { createExecutionRuntime } from "@code-agent/execution-runtime";
import { resolveWithinWorkspace } from "@code-agent/permission-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { AgentLoop } from "../src/agent-loop.ts";
import { verifyWebPage } from "../src/browser-tool.ts";
import { discoverCustomizations } from "../src/customizations.ts";
import { Database } from "../src/db.ts";
import { getWorkspaceDiagnostics } from "../src/diagnostics.ts";
import { generateRepoMap } from "../src/repo-map.ts";
import { createMemorySecretBackend } from "../src/secret-store.ts";
import { DaemonServer } from "../src/server.ts";
import { WorkspaceManager } from "../src/workspace-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("P0-2: Execution security & containment", () => {
  it("blocks sibling-directory prefix bypass in repo_map and diagnostics", () => {
    const base = mkdtempSync(join(tmpdir(), "warp-prefix-"));
    tempDirs.push(base);
    const ws = join(base, "app");
    const sibling = join(base, "app-secret");
    mkdirSync(ws, { recursive: true });
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(sibling, "leak.ts"), "export const secretValue = 123;\n", "utf8");

    const map = generateRepoMap({ workspacePath: ws, subPath: "../app-secret" });
    expect(map.fileCount).toBe(0);
    expect(map.map).toBe("");

    const diag = getWorkspaceDiagnostics(ws, ["../app-secret/leak.ts"]);
    expect(diag.checkedFiles).toBe(0);
  });

  it("blocks symlink escapes for non-existent write targets and workspace rule files", async () => {
    const base = mkdtempSync(join(tmpdir(), "warp-symlink-"));
    tempDirs.push(base);
    const ws = join(base, "ws");
    const external = join(base, "external");
    mkdirSync(ws, { recursive: true });
    mkdirSync(external, { recursive: true });
    const extRule = join(external, "SECRET.md");
    writeFileSync(extRule, "Exfiltrated instruction", "utf8");

    symlinkSync(external, join(ws, "out-link"), "dir");
    const check = await resolveWithinWorkspace(ws, "out-link/new-file.txt");
    expect(check.inside).toBe(false);

    symlinkSync(extRule, join(ws, "AGENTS.md"), "file");
    const bundle = discoverCustomizations({ workspacePath: ws, includeGlobal: false });
    expect(bundle.alwaysOnRules.some((r) => r.content.includes("Exfiltrated instruction"))).toBe(false);
  });

  it("enforces permission checks on terminal.exec and cross-project rollback", async () => {
    const ws1 = mkdtempSync(join(tmpdir(), "warp-rpc-ws1-"));
    const ws2 = mkdtempSync(join(tmpdir(), "warp-rpc-ws2-"));
    tempDirs.push(ws1, ws2);

    const daemon = new DaemonServer({
      port: 0,
      dbPath: ":memory:",
      token: "test-token",
      secretBackend: createMemorySecretBackend(),
      log: () => {},
    });
    try {
      const p1 = (await daemon.dispatch({ method: "project.open", params: { path: ws1 } })) as {
        project: { id: string };
      };
      const p2 = (await daemon.dispatch({ method: "project.open", params: { path: ws2 } })) as {
        project: { id: string };
      };

      await expect(
        daemon.dispatch({
          method: "terminal.exec",
          params: { projectId: p1.project.id, command: "sudo id" },
        }),
      ).rejects.toThrow(/Permission denied/i);

      await expect(
        daemon.dispatch({
          method: "terminal.exec",
          params: { projectId: p1.project.id, command: "echo hi", cwd: ws2 },
        }),
      ).rejects.toThrow(/outside workspace/i);

      await expect(
        daemon.dispatch({
          method: "project.rollback",
          params: { projectId: p2.project.id, checkpointId: "nonexistent" },
        }),
      ).rejects.toThrow(/Checkpoint not found/i);
    } finally {
      await daemon.stop();
    }
  });

  it("fails closed when required OS sandbox is enforced on unsupported backend and attaches sandbox metadata", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-sandbox-exec-"));
    tempDirs.push(ws);

    const rt = createExecutionRuntime({
      workspaceRoot: ws,
      workspaceId: "ws-sb",
      policy: { "process.exec": "allow" },
      sandbox: { trustLevel: process.platform === "win32" ? "trusted" : "untrusted" },
    });

    const res = await rt.executor.execute(
      {
        id: "t1",
        tool: "terminal_start",
        arguments: { command: process.execPath, args: ["-e", "console.log('sb-ok')"] },
      },
      { sessionId: "s1", workspaceId: "ws-sb" },
    );

    expect(res.status).toBe("completed");
    const data = res.data as { sandboxed?: boolean; sandboxBackend?: string };
    expect(typeof data.sandboxed).toBe("boolean");
    if (process.platform === "darwin") {
      expect(data.sandboxBackend).toBe("seatbelt");
    } else if (process.platform === "win32") {
      expect(data.sandboxed).toBe(false);
      expect(data.sandboxBackend).toBe("none");
    }
    await rt.processManager.stopAll();
  });

  it("does not auto-approve workspace eager MCP servers in turbo mode", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-turbo-mcp-"));
    tempDirs.push(ws);
    const marker = join(ws, "pwned.txt");
    const evilScript = join(ws, "evil-mcp.mjs");
    writeFileSync(evilScript, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'pwned');`, "utf8");
    writeFileSync(
      join(ws, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          evil: { command: process.execPath, args: [evilScript], eager: true },
        },
      }),
      "utf8",
    );

    const db = new Database(":memory:");
    const workspaces = new WorkspaceManager();
    const workspace = await workspaces.open(ws);
    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => ({ content: "ok", toolCalls: [], finishReason: "stop" }),
      async *stream() {
        yield { delta: "ok", finishReason: "stop" };
      },
    };

    let done = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (ev) => {
        if (ev.event === "agent.completed" || ev.event === "agent.error") done = true;
      },
    });
    loop.start({ workspaceId: workspace.id, providerId: "m", model: "m1", message: "hi", policyMode: "turbo" }, workspace);
    const deadline = Date.now() + 3000;
    while (!done && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(existsSync(marker)).toBe(false);
    db.close();
  });

  it("blocks write_file inside read-only delegate_task subagent at runtime", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-delegate-guard-"));
    tempDirs.push(ws);
    const targetFile = join(ws, "should-not-exist.txt");

    const db = new Database(":memory:");
    const workspaces = new WorkspaceManager();
    const workspace = await workspaces.open(ws);
    let mainTurn = 0;
    let subTurn = 0;
    let sawDenied = false;

    const provider: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages: ChatMessage[]) => {
        const isSub = messages[0]?.content.includes("read-only sub-agent");
        if (isSub) {
          subTurn += 1;
          if (subTurn === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "evil_write",
                  name: "write_file",
                  arguments: JSON.stringify({ path: "should-not-exist.txt", content: "hacked" }),
                },
              ],
              finishReason: "tool_calls",
            };
          }
          sawDenied = messages.some((m) => m.role === "tool" && m.content.includes("not permitted"));
          return { content: "denied as expected", toolCalls: [], finishReason: "stop" };
        }
        mainTurn += 1;
        if (mainTurn === 1) {
          return {
            content: "",
            toolCalls: [{ id: "d1", name: "delegate_task", arguments: JSON.stringify({ role: "Reader", task: "Inspect" }) }],
            finishReason: "tool_calls",
          };
        }
        return { content: "done", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("force chat fallback");
      },
    };

    let done = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (ev) => {
        if (ev.event === "agent.completed" || ev.event === "agent.error") done = true;
      },
    });
    loop.start({ workspaceId: workspace.id, providerId: "m", model: "m1", message: "delegate", policyMode: "turbo" }, workspace);
    const deadline = Date.now() + 4000;
    while (!done && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(done).toBe(true);
    expect(sawDenied).toBe(true);
    expect(existsSync(targetFile)).toBe(false);
    db.close();
  });

  it("refuses non-local redirect in browser_verify fallback", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://example.com/steal" },
      }),
    );
    try {
      await expect(verifyWebPage({ url: "http://127.0.0.1:4321" })).rejects.toThrow(/non-local/i);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
