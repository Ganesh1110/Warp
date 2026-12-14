import { execFile } from "node:child_process";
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

  async createCheckpoint(label: string): Promise<{ ref: string; label: string }> {
    const ref = `refs/code-agent/checkpoints/${Date.now()}`;
    const stash = (await this.git(["stash", "create", "-m", label])).trim();
    if (stash) {
      await this.git(["update-ref", ref, stash]);
    } else {
      const head = (await this.git(["rev-parse", "HEAD"])).trim();
      await this.git(["update-ref", ref, head]);
    }
    return { ref, label };
  }

  /** Restore tracked files (worktree + index) to a checkpoint snapshot. */
  async restoreCheckpoint(ref: string): Promise<void> {
    await this.git(["restore", "--source", ref, "--worktree", "--staged", "--", "."]);
  }
}
