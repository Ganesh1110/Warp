import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NodePtySpawner, wrapSandboxedCommand } from "../src/index.ts";

describe("OS-level sandbox & NodePtySpawner", () => {
  it("wraps commands with seatbelt on darwin and bwrap on linux and includes sensitive read denials", () => {
    const sampleWs = join(tmpdir(), "warp-sample-ws");
    const sampleSensitive = join(tmpdir(), "sensitive-dummy");
    const mac = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: sampleWs,
      allowNetwork: false,
      denyReadPaths: [sampleSensitive],
      platform: "darwin",
      hasBinary: (p) => p === "/usr/bin/sandbox-exec",
    });
    expect(mac.sandboxed).toBe(true);
    expect(mac.backend).toBe("seatbelt");
    expect(mac.command).toBe("/usr/bin/sandbox-exec");
    expect(mac.args[1]).toContain("(deny network*)");
    expect(mac.args[1]).toContain("(deny file-read*");
    expect(mac.args[1]).toContain(".ssh");
    expect(mac.args[1]).toContain(resolve(sampleSensitive));

    const linux = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: sampleWs,
      allowNetwork: false,
      platform: "linux",
      hasBinary: (p) => p === "/usr/bin/bwrap",
    });
    expect(linux.sandboxed).toBe(true);
    expect(linux.backend).toBe("bwrap");
    expect(linux.args).toContain("--unshare-net");
    expect(linux.args).toContain("--die-with-parent");
    // Critical regression check: `--tmpfs /tmp` MUST appear BEFORE `--bind <ws> <ws>`
    // so bwrap does not hide workspaces or scripts located underneath `/tmp`.
    const tmpfsIdx = linux.args.indexOf("/tmp");
    const bindIdx = linux.args.indexOf("--bind");
    expect(tmpfsIdx).toBeGreaterThan(-1);
    expect(bindIdx).toBeGreaterThan(tmpfsIdx);

    const none = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: sampleWs,
      platform: "win32",
    });
    expect(none.sandboxed).toBe(false);
    expect(none.backend).toBe("none");
  });

  it("blocks external sensitive reads while preserving node/git toolchain access on macOS", () => {
    if (process.platform !== "darwin") return;
    const ws = mkdtempSync(join(tmpdir(), "warp-v02-ws-"));
    const sensitiveDir = mkdtempSync(join(tmpdir(), "warp-v02-sens-"));
    const dummySecret = join(sensitiveDir, "id_rsa_dummy");
    writeFileSync(dummySecret, "DUMMY_SECRET_DO_NOT_READ", "utf8");
    try {
      const readAttempt = wrapSandboxedCommand("/bin/cat", [dummySecret], {
        workspaceRoot: ws,
        allowNetwork: false,
        denyReadPaths: [sensitiveDir],
      });
      expect(() => execFileSync(readAttempt.command, readAttempt.args, { stdio: "pipe" })).toThrow();

      // Normal Node.js execution inside workspace continues to work
      const nodeOk = wrapSandboxedCommand(process.execPath, ["-e", "console.log('toolchain-ok')"], {
        workspaceRoot: ws,
        allowNetwork: false,
        denyReadPaths: [sensitiveDir],
      });
      const out = execFileSync(nodeOk.command, nodeOk.args, { encoding: "utf8" });
      expect(out.trim()).toBe("toolchain-ok");
    } finally {
      rmSync(ws, { recursive: true, force: true });
      rmSync(sensitiveDir, { recursive: true, force: true });
    }
  });

  it("NodePtySpawner runs commands via native node-pty or ChildProcessSpawner fallback", async () => {
    const spawner = new NodePtySpawner();
    const handle = spawner.spawn({
      command: process.execPath,
      args: ["-e", "console.log('pty-ok')"],
      cwd: process.cwd(),
    });
    let output = "";
    handle.onData((d) => {
      output += d.chunk;
    });
    const code = await new Promise<number | null>((resolve) => {
      handle.onExit((c) => resolve(c));
    });
    expect(code).toBe(0);
    expect(output).toContain("pty-ok");
  });
});
