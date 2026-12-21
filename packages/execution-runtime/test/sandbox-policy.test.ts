import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createExecutionRuntime } from "../src/index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("V-03: Trust-aware explicit sandbox policy", () => {
  it("fails closed on untrusted workspace when sandbox backend is unavailable (e.g. Windows)", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-trust-untrusted-"));
    tempDirs.push(ws);

    const rt = createExecutionRuntime({
      workspaceRoot: ws,
      workspaceId: "ws-u",
      policy: { "process.exec": "allow" },
      sandbox: { trustLevel: "untrusted", platform: "win32" },
    });

    const res = await rt.executor.execute(
      { id: "t1", tool: "terminal_start", arguments: { command: process.execPath, args: ["-e", "1"] } },
      { sessionId: "s1", workspaceId: "ws-u" },
    );

    expect(res.status).toBe("error");
    expect(res.error).toMatch(/Required OS sandbox unavailable/i);
  });

  it("refuses disabling sandbox on restricted workspace", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-trust-restricted-"));
    tempDirs.push(ws);

    const rt = createExecutionRuntime({
      workspaceRoot: ws,
      workspaceId: "ws-r",
      policy: { "process.exec": "allow" },
      sandbox: { trustLevel: "restricted", enabled: false },
    });

    const res = await rt.executor.execute(
      { id: "t2", tool: "terminal_start", arguments: { command: process.execPath, args: ["-e", "1"] } },
      { sessionId: "s1", workspaceId: "ws-r" },
    );

    expect(res.status).toBe("error");
    expect(res.error).toMatch(/cannot be disabled/i);
  });

  it("reports sandboxed: false honestly on trusted workspace without backend", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-trust-trusted-"));
    tempDirs.push(ws);

    const rt = createExecutionRuntime({
      workspaceRoot: ws,
      workspaceId: "ws-t",
      policy: { "process.exec": "allow" },
      sandbox: { trustLevel: "trusted", platform: "win32" },
    });

    const res = await rt.executor.execute(
      { id: "t3", tool: "terminal_start", arguments: { command: process.execPath, args: ["-e", "console.log('ok')"] } },
      { sessionId: "s1", workspaceId: "ws-t" },
    );

    expect(res.status).toBe("completed");
    expect(res.data).toMatchObject({
      sandboxed: false,
      sandboxBackend: "none",
      trustLevel: "trusted",
    });
    await rt.processManager.stopAll();
  });
});
