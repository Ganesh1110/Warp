import { describe, expect, it } from "vitest";
import { NodePtySpawner, wrapSandboxedCommand } from "../src/index.ts";

describe("OS-level sandbox & NodePtySpawner", () => {
  it("wraps commands with seatbelt on darwin and bwrap on linux", () => {
    const mac = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: "/tmp/ws",
      allowNetwork: false,
      platform: "darwin",
      hasBinary: (p) => p === "/usr/bin/sandbox-exec",
    });
    expect(mac.sandboxed).toBe(true);
    expect(mac.backend).toBe("seatbelt");
    expect(mac.command).toBe("/usr/bin/sandbox-exec");
    expect(mac.args[1]).toContain('(deny network*)');

    const linux = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: "/tmp/ws",
      allowNetwork: false,
      platform: "linux",
      hasBinary: (p) => p === "/usr/bin/bwrap",
    });
    expect(linux.sandboxed).toBe(true);
    expect(linux.backend).toBe("bwrap");
    expect(linux.args).toContain("--unshare-net");

    const none = wrapSandboxedCommand("npm", ["test"], {
      workspaceRoot: "/tmp/ws",
      platform: "win32",
    });
    expect(none.sandboxed).toBe(false);
    expect(none.backend).toBe("none");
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
