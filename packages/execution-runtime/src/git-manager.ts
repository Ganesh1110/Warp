import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface GitStatusEntry {
  status: string;
  path: string;
}

export interface GitStatusResult {
  branch: string | null;
  clean: boolean;
  entries: GitStatusEntry[];
  raw: string;
}

export interface GitDiffResult {
  diff: string;
  truncated: boolean;
}

export interface CheckpointSnapshot {
  ref: string;
  label: string;
  untrackedFiles: Record<string, string>;
}

export class GitManager {
  constructor(private readonly workspaceRoot: string) {}

  private async git(args: string[], cwd = this.workspaceRoot): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout;
  }

  async isRepo(): Promise<boolean> {
    try {
      await this.git(["rev-parse", "--is-inside-work-tree"]);
      return true;
    } catch {
      return false;
    }
  }

  async currentBranch(): Promise<string | null> {
    try {
      const out = await this.git(["rev-parse", "--abbrev-ref", "HEAD"]);
      return out.trim() || null;
    } catch {
      return null;
    }
  }

  async status(workingDirectory?: string): Promise<GitStatusResult> {
    const cwd = workingDirectory ?? this.workspaceRoot;
    const raw = await this.git(["status", "--porcelain=v1", "--branch"], cwd);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let branch: string | null = null;
    const entries: GitStatusEntry[] = [];
    for (const line of lines) {
      if (line.startsWith("## ")) {
        const header = line.slice(3);
        const noCommits = header.match(/^(?:No commits yet on )(.+)$/);
        branch = noCommits?.[1] ?? header.split("...")[0]?.trim() ?? null;
        continue;
      }
      const code = line.slice(0, 2).trim();
      const path = line.slice(3).trim();
      entries.push({ status: code || "??", path });
    }
    return { branch, clean: entries.length === 0, entries, raw };
  }

  async diff(options: { workingDirectory?: string; staged?: boolean; path?: string; maxBytes?: number } = {}): Promise<GitDiffResult> {
    const args = ["diff", "--no-color"];
    if (options.staged) args.push("--cached");
    if (options.path) args.push("--", options.path);
    const maxBytes = options.maxBytes ?? 200_000;
    const out = await this.git(args, options.workingDirectory ?? this.workspaceRoot);
    if (out.length > maxBytes) {
      return { diff: out.slice(0, maxBytes), truncated: true };
    }
    return { diff: out, truncated: false };
  }

  async listUntrackedFiles(): Promise<string[]> {
    const raw = await this.git(["ls-files", "--others", "--exclude-standard"]);
    return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }

  private resolveSafeUntrackedPath(rel: string): string | null {
    const canonicalRoot = existsSync(this.workspaceRoot)
      ? realpathSync(this.workspaceRoot)
      : resolve(this.workspaceRoot);
    const rootPrefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`;
    const candidate = resolve(canonicalRoot, rel);
    if (!candidate.startsWith(rootPrefix)) return null;

    // Call lstatSync directly (not existsSync) so dangling symlinks are detected and rejected.
    let cursor = candidate;
    while (cursor.length > canonicalRoot.length && cursor.startsWith(rootPrefix)) {
      try {
        if (lstatSync(cursor).isSymbolicLink()) return null;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") return null;
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    return candidate;
  }

  private safeWriteFile(fullPath: string, data: Buffer): void {
    const noFollow = constants.O_NOFOLLOW ?? 0;
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | noFollow;
    const fd = openSync(fullPath, flags, 0o666);
    try {
      let offset = 0;
      while (offset < data.length) {
        offset += writeSync(fd, data, offset, data.length - offset);
      }
    } finally {
      closeSync(fd);
    }
  }

  async captureUntrackedContents(maxBytesPerFile = 512 * 1024): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const files = await this.listUntrackedFiles();
    for (const rel of files) {
      const full = this.resolveSafeUntrackedPath(rel);
      if (!full) continue;
      try {
        const st = lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytesPerFile) continue;
        const buf = readFileSync(full);
        if (buf.length <= maxBytesPerFile) {
          out[rel] = buf.toString("base64");
        }
      } catch {
        // Ignore unreadable/transient files
      }
    }
    return out;
  }

  async createCheckpoint(label: string): Promise<CheckpointSnapshot> {
    const ref = `refs/code-agent/checkpoints/${Date.now()}-${randomUUID().slice(0, 8)}`;
    const stash = (await this.git(["stash", "create", "-m", label])).trim();
    const target = stash || (await this.git(["rev-parse", "HEAD"])).trim();
    // Create-only update-ref (zero old-value enforces uniqueness and never overwrites an existing ref)
    await this.git(["update-ref", ref, target, "0000000000000000000000000000000000000000"]);
    const untrackedFiles = await this.captureUntrackedContents();
    return { ref, label, untrackedFiles };
  }

  /**
   * Restore tracked files (worktree + index) to a checkpoint snapshot.
   * When `untrackedFiles` is provided, removes untracked files created after
   * the checkpoint and restores the captured untracked file contents without
   * following symlinks or writing outside the canonical workspace root.
   */
  async restoreCheckpoint(ref: string, untrackedFiles?: Record<string, string>): Promise<void> {
    await this.git(["restore", "--source", ref, "--worktree", "--staged", "--", "."]);
    if (untrackedFiles !== undefined) {
      const currentUntracked = await this.listUntrackedFiles();
      for (const rel of currentUntracked) {
        if (!(rel in untrackedFiles)) {
          const full = this.resolveSafeUntrackedPath(rel);
          if (full && existsSync(full)) rmSync(full, { force: true });
        }
      }
      for (const [rel, base64] of Object.entries(untrackedFiles)) {
        const full = this.resolveSafeUntrackedPath(rel);
        if (!full) continue;
        mkdirSync(dirname(full), { recursive: true });
        // Re-check after mkdirSync and write with O_NOFOLLOW to avoid symlink races
        const verified = this.resolveSafeUntrackedPath(rel);
        if (!verified) continue;
        try {
          this.safeWriteFile(verified, Buffer.from(base64, "base64"));
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "ELOOP") continue;
          throw err;
        }
      }
    }
  }

  /** Revert a single tracked file to HEAD, or remove it if untracked (refusing symlinks/escapes). */
  async revertFile(relPath: string): Promise<{ path: string; action: "restored" | "removed" }> {
    const untracked = await this.listUntrackedFiles();
    if (untracked.includes(relPath.replace(/\\/g, "/"))) {
      const full = this.resolveSafeUntrackedPath(relPath);
      if (!full) {
        throw new Error(`Refusing to revert unsafe or symlinked path: ${relPath}`);
      }
      if (existsSync(full)) rmSync(full, { force: true });
      return { path: relPath, action: "removed" };
    }
    await this.git(["restore", "--source", "HEAD", "--worktree", "--staged", "--", relPath]);
    return { path: relPath, action: "restored" };
  }
}
