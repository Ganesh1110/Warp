import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

  async captureUntrackedContents(maxBytesPerFile = 512 * 1024): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const files = await this.listUntrackedFiles();
    for (const rel of files) {
      const full = join(this.workspaceRoot, rel);
      try {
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
    const ref = `refs/code-agent/checkpoints/${Date.now()}`;
    const stash = (await this.git(["stash", "create", "-m", label])).trim();
    if (stash) {
      await this.git(["update-ref", ref, stash]);
    } else {
      const head = (await this.git(["rev-parse", "HEAD"])).trim();
      await this.git(["update-ref", ref, head]);
    }
    const untrackedFiles = await this.captureUntrackedContents();
    return { ref, label, untrackedFiles };
  }

  /**
   * Restore tracked files (worktree + index) to a checkpoint snapshot.
   * When `untrackedFiles` is provided, removes untracked files created after
   * the checkpoint and restores the captured untracked file contents.
   */
  async restoreCheckpoint(ref: string, untrackedFiles?: Record<string, string>): Promise<void> {
    await this.git(["restore", "--source", ref, "--worktree", "--staged", "--", "."]);
    if (untrackedFiles !== undefined) {
      const currentUntracked = await this.listUntrackedFiles();
      for (const rel of currentUntracked) {
        if (!(rel in untrackedFiles)) {
          const full = join(this.workspaceRoot, rel);
          if (existsSync(full)) rmSync(full, { force: true });
        }
      }
      for (const [rel, base64] of Object.entries(untrackedFiles)) {
        const full = join(this.workspaceRoot, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, Buffer.from(base64, "base64"));
      }
    }
  }

  /** Revert a single tracked file to HEAD, or remove it if untracked. */
  async revertFile(relPath: string): Promise<{ path: string; action: "restored" | "removed" }> {
    const untracked = await this.listUntrackedFiles();
    if (untracked.includes(relPath.replace(/\\/g, "/"))) {
      const full = join(this.workspaceRoot, relPath);
      if (existsSync(full)) rmSync(full, { force: true });
      return { path: relPath, action: "removed" };
    }
    await this.git(["restore", "--source", "HEAD", "--worktree", "--staged", "--", relPath]);
    return { path: relPath, action: "restored" };
  }
}
