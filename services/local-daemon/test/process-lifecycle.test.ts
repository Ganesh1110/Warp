import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChildProcessSpawner, ProcessManager } from "@code-agent/execution-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { McpHost } from "../src/mcp-host.ts";
import { createMemorySecretBackend } from "../src/secret-store.ts";
import { DaemonServer } from "../src/server.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("P0-4: Process lifecycle & graceful shutdown", () => {
  it("escalates timeout from SIGTERM to SIGKILL when a process ignores SIGTERM", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-timeout-kill-"));
    tempDirs.push(ws);

    const pm = new ProcessManager({ spawner: new ChildProcessSpawner() });
    const rec = pm.start(
      {
        command: process.execPath,
        args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        cwd: ws,
      },
      { sessionId: "s1", workspaceId: "w1", timeoutMs: 150 },
    );

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const current = pm.status(rec.processId);
      if (current.finishedAt && current.signal === "SIGKILL") break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const final = pm.status(rec.processId);
    expect(final.state).toBe("timed_out");
    expect(final.finishedAt).toBeDefined();
    await pm.stopAll();
  });

  it("terminates running userProcesses during DaemonServer.stop()", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-daemon-stop-"));
    tempDirs.push(ws);

    const daemon = new DaemonServer({
      port: 0,
      dbPath: ":memory:",
      token: "t",
      secretBackend: createMemorySecretBackend(),
      log: () => {},
    });

    const proj = (await daemon.dispatch({ method: "project.open", params: { path: ws } })) as {
      project: { id: string };
    };
    if (process.platform === "win32") {
      // Windows has no OS sandbox backend so untrusted terminal.exec fails closed;
      // start a managed userProcess directly to verify DaemonServer.stop() cleanup.
      const userProcesses = (daemon as unknown as { userProcesses: ProcessManager }).userProcesses;
      userProcesses.start(
        { command: process.execPath, args: ["-e", "setInterval(()=>{}, 1000)"], cwd: ws },
        { sessionId: "s-stop", workspaceId: proj.project.id },
      );
    } else {
      await daemon.dispatch({
        method: "terminal.exec",
        params: {
          projectId: proj.project.id,
          command: `${JSON.stringify(process.execPath)} -e "setInterval(()=>{}, 1000)"`,
        },
      });
    }

    const res = await daemon.stop();
    expect(res.cleanupErrors).toEqual([]);
  });

  it("drains noisy MCP server stderr without deadlocking", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-mcp-stderr-"));
    tempDirs.push(ws);
    const script = join(ws, "noisy-mcp.mjs");
    writeFileSync(
      script,
      `
import readline from "node:readline";
process.stderr.write("x".repeat(256 * 1024));
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "noisy", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping" }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stderr.write("y".repeat(128 * 1024));
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\\n");
  }
});
`,
      "utf8",
    );
    writeFileSync(
      join(ws, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          noisy: {
            command: process.execPath,
            args: [script],
            trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
          },
        },
      }),
      "utf8",
    );

    const host = new McpHost();
    try {
      host.configure(ws, join(ws, "no-global"));
      host.approveServer("noisy");
      const out = (await host.callTool("noisy", "ping", {})) as { ok: boolean };
      expect(out.ok).toBe(true);
    } finally {
      await host.closeAllAsync(2000);
    }
  });
});
