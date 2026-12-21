import { promises as fs } from "node:fs";
import { join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { resolveWithinWorkspace } from "@code-agent/permission-engine";
import { buildSanitizedEnv } from "./pty.ts";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
]);

export interface FileEntry {
  path: string;
  type: "file" | "directory";
  size?: number;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export class FileTools {
  private rootPromise?: Promise<string>;

  constructor(private readonly workspaceRoot: string) {}

  private canonicalRoot(): Promise<string> {
    this.rootPromise ??= fs.realpath(this.workspaceRoot).catch(() => resolve(this.workspaceRoot));
    return this.rootPromise;
  }

  private async safePath(candidate: string): Promise<string> {
    const { resolved, inside } = await resolveWithinWorkspace(this.workspaceRoot, candidate);
    if (!inside) {
      throw new Error(`Refusing to access path outside workspace: ${candidate}`);
    }
    return resolved;
  }

  async listFiles(options: { path?: string; recursive?: boolean; maxDepth?: number }): Promise<FileEntry[]> {
    const start = await this.safePath(options.path ?? ".");
    const root = await this.canonicalRoot();
    const recursive = options.recursive ?? false;
    const maxDepth = options.maxDepth ?? (recursive ? 8 : 1);
    const entries: FileEntry[] = [];

    const walk = async (dir: string, depth: number): Promise<void> => {
      let dirents;
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        const full = join(dir, dirent.name);
        const rel = relative(root, full);
        if (dirent.isDirectory()) {
          if (IGNORED_DIRS.has(dirent.name)) continue;
          entries.push({ path: rel, type: "directory" });
          if (recursive && depth < maxDepth) await walk(full, depth + 1);
        } else if (dirent.isFile()) {
          let size: number | undefined;
          try {
            size = (await fs.stat(full)).size;
          } catch {
            size = undefined;
          }
          entries.push({ path: rel, type: "file", size });
        }
      }
    };

    await walk(start, 1);
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }

  async readFile(options: { path: string; startLine?: number; endLine?: number }): Promise<{ path: string; content: string; totalLines: number }> {
    const full = await this.safePath(options.path);
    const raw = await fs.readFile(full, "utf8");
    const lines = raw.split(/\r?\n/);
    const start = options.startLine ?? 1;
    const end = options.endLine ?? lines.length;
    const slice = lines.slice(start - 1, end);
    const root = await this.canonicalRoot();
    return {
      path: relative(root, full),
      content: slice.join("\n"),
      totalLines: lines.length,
    };
  }

  async writeFile(options: { path: string; content: string; createDirectories?: boolean }): Promise<{ path: string; bytes: number }> {
    const full = await this.safePath(options.path);
    if (options.createDirectories ?? true) {
      const { dirname } = await import("node:path");
      await fs.mkdir(dirname(full), { recursive: true });
    }
    await fs.writeFile(full, options.content, "utf8");
    const root = await this.canonicalRoot();
    return { path: relative(root, full), bytes: Buffer.byteLength(options.content) };
  }

  async applyPatch(options: { path: string; oldString: string; newString: string; replaceAll?: boolean }): Promise<{ path: string; replacements: number }> {
    const full = await this.safePath(options.path);
    const original = await fs.readFile(full, "utf8");
    if (!original.includes(options.oldString)) {
      throw new Error(`oldString not found in ${options.path}`);
    }
    const replacements = options.replaceAll ? original.split(options.oldString).length - 1 : 1;
    const updated = options.replaceAll
      ? original.split(options.oldString).join(options.newString)
      : original.replace(options.oldString, options.newString);
    await fs.writeFile(full, updated, "utf8");
    const root = await this.canonicalRoot();
    return { path: relative(root, full), replacements };
  }

  async searchCode(options: { pattern: string; path?: string; glob?: string; maxResults?: number }): Promise<SearchHit[]> {
    const searchRoot = await this.safePath(options.path ?? ".");
    const root = await this.canonicalRoot();
    const maxResults = options.maxResults ?? 200;
    const viaRipgrep = await this.searchWithRipgrep(options.pattern, searchRoot, options.glob, maxResults, root);
    if (viaRipgrep) return viaRipgrep;
    return this.searchWithFallback(options.pattern, searchRoot, maxResults, root);
  }

  private searchWithRipgrep(pattern: string, root: string, glob: string | undefined, maxResults: number, workspaceRoot: string): Promise<SearchHit[] | null> {
    return new Promise((resolvePromise) => {
      const args = ["--json", "--max-count", String(maxResults)];
      if (glob) args.push("-g", glob);
      args.push(pattern, root);
      const child = spawn("rg", args, {
        cwd: workspaceRoot,
        env: buildSanitizedEnv(process.env),
      });
      let buffered = "";
      const hits: SearchHit[] = [];
      let available = true;

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffered += chunk;
        let idx: number;
        while ((idx = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, idx);
          buffered = buffered.slice(idx + 1);
          if (!line) continue;
          try {
            const parsed = JSON.parse(line) as {
              type: string;
              data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } };
            };
            if (parsed.type === "match" && parsed.data?.path?.text && parsed.data.line_number) {
              hits.push({
                path: relative(workspaceRoot, resolve(parsed.data.path.text)),
                line: parsed.data.line_number,
                text: (parsed.data.lines?.text ?? "").replace(/\n$/, ""),
              });
              if (hits.length >= maxResults) {
                child.kill();
                break;
              }
            }
          } catch {
            /* ignore malformed line */
          }
        }
      });
      child.on("error", () => {
        available = false;
        resolvePromise(null);
      });
      child.on("close", () => resolvePromise(available ? hits : null));
    });
  }

  private async searchWithFallback(pattern: string, root: string, maxResults: number, workspaceRoot: string): Promise<SearchHit[]> {
    const regex = new RegExp(pattern, "i");
    const hits: SearchHit[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (hits.length >= maxResults) return;
      let dirents;
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (hits.length >= maxResults) return;
        const full = join(dir, dirent.name);
        if (dirent.isDirectory()) {
          if (IGNORED_DIRS.has(dirent.name)) continue;
          await walk(full);
        } else if (dirent.isFile()) {
          let stat;
          try {
            stat = await fs.stat(full);
          } catch {
            continue;
          }
          if (stat.size > 2 * 1024 * 1024) continue;
          const content = await fs.readFile(full, "utf8").catch(() => "");
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length && hits.length < maxResults; i += 1) {
            const text = lines[i] ?? "";
            if (regex.test(text)) {
              hits.push({ path: relative(workspaceRoot, full), line: i + 1, text });
            }
          }
        }
      }
    };
    await walk(root);
    return hits;
  }
}
