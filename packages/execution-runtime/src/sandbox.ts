import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

export interface SandboxOptions {
  workspaceRoot: string;
  allowNetwork?: boolean;
  platform?: NodeJS.Platform;
  hasBinary?: (path: string) => boolean;
}

export interface SandboxedCommand {
  command: string;
  args: string[];
  sandboxed: boolean;
  backend: "seatbelt" | "bwrap" | "none";
}

function buildSeatbeltProfile(workspaceRoot: string, allowNetwork: boolean): string {
  const absRoot = resolve(workspaceRoot);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    // Use resolved path when directory does not exist yet
  }
  const esc = (p: string) => p.replace(/"/g, '\\"');
  const writableRoots = Array.from(new Set([absRoot, realRoot, "/tmp", "/private/tmp", "/dev"]));
  const lines = [
    "(version 1)",
    "(allow default)",
    '(deny file-write* (subpath "/"))',
    `(allow file-write* ${writableRoots.map((p) => `(subpath "${esc(p)}")`).join(" ")})`,
  ];
  if (!allowNetwork) {
    lines.push("(deny network*)");
  }
  return lines.join(" ");
}

/**
 * Wrap a command in an OS-level sandbox (macOS `sandbox-exec` or Linux `bwrap`)
 * when available, restricting filesystem writes to the workspace and `/tmp`
 * and blocking network access unless `allowNetwork` is true.
 */
export function wrapSandboxedCommand(
  command: string,
  args: string[],
  options: SandboxOptions,
): SandboxedCommand {
  const platform = options.platform ?? process.platform;
  const allowNetwork = options.allowNetwork ?? false;
  const hasBinary = options.hasBinary ?? ((p: string) => existsSync(p));

  if (platform === "darwin" && hasBinary("/usr/bin/sandbox-exec")) {
    const profile = buildSeatbeltProfile(options.workspaceRoot, allowNetwork);
    return {
      command: "/usr/bin/sandbox-exec",
      args: ["-p", profile, command, ...args],
      sandboxed: true,
      backend: "seatbelt",
    };
  }

  if (platform === "linux" && hasBinary("/usr/bin/bwrap")) {
    const root = resolve(options.workspaceRoot);
    const bwrapArgs = [
      "--ro-bind",
      "/",
      "/",
      "--bind",
      root,
      root,
      "--tmpfs",
      "/tmp",
      "--dev",
      "/dev",
      ...(allowNetwork ? [] : ["--unshare-net"]),
      command,
      ...args,
    ];
    return {
      command: "/usr/bin/bwrap",
      args: bwrapArgs,
      sandboxed: true,
      backend: "bwrap",
    };
  }

  return {
    command,
    args,
    sandboxed: false,
    backend: "none",
  };
}
