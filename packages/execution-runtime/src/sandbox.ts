import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type WorkspaceTrustLevel = "trusted" | "untrusted" | "restricted";

export interface SandboxOptions {
  workspaceRoot: string;
  allowNetwork?: boolean;
  /** Additional sensitive filesystem paths to deny reading inside the sandbox. */
  denyReadPaths?: string[];
  platform?: NodeJS.Platform;
  hasBinary?: (path: string) => boolean;
}

export interface SandboxedCommand {
  command: string;
  args: string[];
  sandboxed: boolean;
  backend: "seatbelt" | "bwrap" | "none";
}

const SENSITIVE_HOME_SUBPATHS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gcloud",
  ".config/gh",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  "Library/Keychains",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Code",
  ".local/share/keyrings",
  ".mozilla",
];

function safeRealpath(target: string): string {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function getSensitiveReadPaths(extra: string[] = []): string[] {
  const home = homedir();
  const candidates = [
    ...SENSITIVE_HOME_SUBPATHS.map((sub) => join(home, sub)),
    ...extra,
  ];
  const expanded = new Set<string>();
  for (const p of candidates) {
    const abs = resolve(p);
    expanded.add(abs);
    expanded.add(safeRealpath(abs));
  }
  return Array.from(expanded);
}

function buildSeatbeltProfile(
  workspaceRoot: string,
  allowNetwork: boolean,
  denyReadPaths: string[],
): string {
  const absRoot = resolve(workspaceRoot);
  const realRoot = safeRealpath(absRoot);
  const esc = (p: string) => p.replace(/"/g, '\\"');
  const writableRoots = Array.from(new Set([absRoot, realRoot, "/tmp", "/private/tmp", "/dev"]));
  const lines = [
    "(version 1)",
    "(allow default)",
    '(deny file-write* (subpath "/"))',
    `(allow file-write* ${writableRoots.map((p) => `(subpath "${esc(p)}")`).join(" ")})`,
  ];
  const sensitive = getSensitiveReadPaths(denyReadPaths);
  if (sensitive.length > 0) {
    lines.push(`(deny file-read* ${sensitive.map((p) => `(subpath "${esc(p)}")`).join(" ")})`);
  }
  if (!allowNetwork) {
    lines.push("(deny network*)");
  }
  return lines.join(" ");
}

/**
 * Wrap a command in an OS-level sandbox (macOS `sandbox-exec` or Linux `bwrap`)
 * when available, restricting filesystem writes to the workspace and `/tmp`,
 * denying reads of sensitive credential directories, and blocking network
 * access unless `allowNetwork` is true.
 */
export function wrapSandboxedCommand(
  command: string,
  args: string[],
  options: SandboxOptions,
): SandboxedCommand {
  const platform = options.platform ?? process.platform;
  const allowNetwork = options.allowNetwork ?? false;
  const hasBinary = options.hasBinary ?? ((p: string) => existsSync(p));
  const denyReadPaths = options.denyReadPaths ?? [];

  if (platform === "darwin" && hasBinary("/usr/bin/sandbox-exec")) {
    const profile = buildSeatbeltProfile(options.workspaceRoot, allowNetwork, denyReadPaths);
    return {
      command: "/usr/bin/sandbox-exec",
      args: ["-p", profile, command, ...args],
      sandboxed: true,
      backend: "seatbelt",
    };
  }

  if (platform === "linux" && hasBinary("/usr/bin/bwrap")) {
    const absRoot = resolve(options.workspaceRoot);
    const root = safeRealpath(absRoot);
    // Mount order matters: mount `--tmpfs /tmp` and `--dev /dev` BEFORE
    // binding the workspace root, otherwise `--tmpfs /tmp` hides any workspace
    // or script located underneath `/tmp` (e.g. CI/test workspaces).
    const bwrapArgs = [
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      "--bind",
      root,
      root,
    ];
    if (absRoot !== root) {
      bwrapArgs.push("--bind", root, absRoot);
    }
    // Always apply sensitive read denials AFTER binding the workspace so
    // credential directories remain masked even if the workspace is `$HOME`.
    for (const sensitive of getSensitiveReadPaths(denyReadPaths)) {
      if (!existsSync(sensitive)) continue;
      try {
        if (statSync(sensitive).isDirectory()) {
          bwrapArgs.push("--tmpfs", sensitive);
        } else {
          bwrapArgs.push("--ro-bind", "/dev/null", sensitive);
        }
      } catch {
        // Skip unreadable stat
      }
    }
    if (!allowNetwork) {
      bwrapArgs.push("--unshare-net");
    }
    bwrapArgs.push("--die-with-parent", "--", command, ...args);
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
