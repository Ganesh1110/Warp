import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import * as executionRuntime from "@code-agent/execution-runtime";
import { DaemonServer } from "../src/server.ts";

const tempDirs: string[] = [];
const servers: DaemonServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) await srv.stop().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("M2-5: DaemonServer auth & RPC security boundaries", () => {
  it("enforces token auth on HTTP /status and WebSocket connections", async () => {
    const port = 0; // OS assigns ephemeral port? Wait: DaemonServer reads server.address().port if passed 0? Let's use a random high port.
    const testPort = 41000 + Math.floor(Math.random() * 10000);
    const server = new DaemonServer({
      port: testPort,
      token: "test-secret-token-12345",
      dbPath: ":memory:",
      log: () => {},
    });
    servers.push(server);
    await server.start();

    const base = `http://127.0.0.1:${testPort}`;
    // /health is public
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);

    // /status rejects missing and wrong tokens
    const unauth = await fetch(`${base}/status`);
    expect(unauth.status).toBe(401);
    const wrong = await fetch(`${base}/status`, { headers: { Authorization: "Bearer wrong-token" } });
    expect(wrong.status).toBe(401);

    // /status accepts exact token
    const ok = await fetch(`${base}/status`, { headers: { Authorization: "Bearer test-secret-token-12345" } });
    expect(ok.status).toBe(200);

    // WebSocket rejects wrong token with close code 4001
    const closeCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${testPort}/?token=bad`);
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => {});
    });
    expect(closeCode).toBe(4001);
    void port;
  });

  it("rejects cross-project rollback, revertFile traversal, and terminal.exec outside workspace", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "warp-srv-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "warp-srv-b-"));
    tempDirs.push(dirA, dirB);

    const server = new DaemonServer({
      port: 42000 + Math.floor(Math.random() * 10000),
      token: "srv-dispatch-token",
      dbPath: ":memory:",
      log: () => {},
    });
    servers.push(server);

    const openedA = (await server.dispatch({ method: "project.open", params: { name: "A", path: dirA } })) as {
      project: { id: string };
    };
    const openedB = (await server.dispatch({ method: "project.open", params: { name: "B", path: dirB } })) as {
      project: { id: string };
    };
    const projectA = openedA.project;
    const projectB = openedB.project;

    // Seed a checkpoint belonging to projectA and ensure projectB cannot roll back to it
    const db = (server as unknown as { db: { createCheckpoint: (x: { workspaceId: string; gitRef: string }) => { id: string } } }).db;
    const cpA = db.createCheckpoint({ workspaceId: projectA.id, gitRef: "deadbeef" });
    await expect(
      server.dispatch({ method: "project.rollback", params: { projectId: projectB.id, checkpointId: cpA.id } }),
    ).rejects.toThrow("Checkpoint not found");

    // project.revertFile refuses path traversal
    await expect(
      server.dispatch({ method: "project.revertFile", params: { projectId: projectA.id, path: "../outside.txt" } }),
    ).rejects.toThrow("outside workspace");

    // terminal.exec refuses cwd outside workspace
    await expect(
      server.dispatch({
        method: "terminal.exec",
        params: { projectId: projectA.id, command: "echo hi", cwd: dirB },
      }),
    ).rejects.toThrow("outside workspace root");

    // terminal.exec requires approval for destructive command pattern
    await expect(
      server.dispatch({
        method: "terminal.exec",
        params: { projectId: projectA.id, command: "rm -rf /" },
      }),
    ).rejects.toThrow("Approval required");

    // terminal.exec must never allow caller-supplied trustLevel elevation on any platform
    const wrapSpy = vi.spyOn(executionRuntime, "wrapSandboxedCommand").mockReturnValueOnce({
      command: "echo",
      args: ["should-not-run"],
      sandboxed: false,
      backend: "none",
    });
    try {
      await expect(
        server.dispatch({
          method: "terminal.exec",
          params: { projectId: projectA.id, command: "echo should-not-run", trustLevel: "trusted" },
        }),
      ).rejects.toThrow("Required OS sandbox unavailable");
    } finally {
      wrapSpy.mockRestore();
    }
  });
});
