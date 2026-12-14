import { createHash } from "node:crypto";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import type { Database, ProjectChunkRecord, ProjectIndexMetaRecord, ProjectMemoryRecord, ProjectSymbolRecord } from "./db.ts";

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  "coverage",
]);

const SECRET_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /id_rsa/i,
  /id_ed25519/i,
  /credentials/i,
  /secrets?\.(json|ya?ml|toml|txt)$/i,
];

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".cjs": "JavaScript",
  ".mjs": "JavaScript",
  ".py": "Python",
  ".rs": "Rust",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".cs": "C#",
  ".cpp": "C++",
  ".c": "C",
  ".h": "C/C++",
  ".rb": "Ruby",
  ".php": "PHP",
  ".sql": "SQL",
  ".html": "HTML",
  ".css": "CSS",
  ".json": "JSON",
  ".yaml": "YAML",
  ".yml": "YAML",
  ".toml": "TOML",
  ".md": "Markdown",
  ".sh": "Shell",
};

const TEXT_EXTENSIONS = new Set(Object.keys(EXT_TO_LANG));
const MAX_FILE_BYTES = 256 * 1024;
const MAX_INDEX_FILES = 1500;

export interface IndexReport {
  meta: ProjectIndexMetaRecord;
  added: number;
  updated: number;
  removed: number;
  skipped: number;
}

export interface SearchHit {
  source: "code" | "memory";
  score: number;
  title: string;
  path?: string;
  startLine?: number;
  endLine?: number;
  category?: string;
  snippet: string;
}

function isSecretOrIgnoredFile(name: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(name));
}

function parseGitignore(root: string): string[] {
  try {
    const p = join(root, ".gitignore");
    if (!existsSync(p)) return [];
    const raw = readFileSync(p, "utf8");
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

function matchesGitignore(relPath: string, patterns: string[]): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  for (const pat of patterns) {
    const clean = pat.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!clean) continue;
    if (normalized === clean || normalized.startsWith(`${clean}/`)) return true;
    if (clean.startsWith("*.") && normalized.endsWith(clean.slice(1))) return true;
  }
  return false;
}

function extractSymbols(content: string): { name: string; kind: string; line: number; signature?: string }[] {
  const symbols: { name: string; kind: string; line: number; signature?: string }[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const ln = i + 1;
    const sig = line.trim().slice(0, 120);
    let m: RegExpMatchArray | null;

    if ((m = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:export\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/)) && m[1]) {
      symbols.push({ name: m[1], kind: "class", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:export\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)/)) && m[1]) {
      symbols.push({ name: m[1], kind: "interface", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/)) && m[1]) {
      symbols.push({ name: m[1], kind: "type", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/(?:app|router)\.(get|post|put|delete|patch)\(\s*["'`]([^"'`]+)["'`]/i)) && m[1] && m[2]) {
      symbols.push({ name: `${m[1].toUpperCase()} ${m[2]}`, kind: "endpoint", line: ln, signature: sig });
    }
  }
  return symbols;
}

function chunkFileContent(content: string, chunkLines = 60, overlap = 10): { startLine: number; endLine: number; content: string }[] {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return [];
  const chunks: { startLine: number; endLine: number; content: string }[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const end = Math.min(lines.length, idx + chunkLines);
    const slice = lines.slice(idx, end).join("\n").trim();
    if (slice) {
      chunks.push({ startLine: idx + 1, endLine: end, content: slice.slice(0, 4000) });
    }
    if (end >= lines.length) break;
    idx = Math.max(idx + 1, end - overlap);
  }
  return chunks;
}

export class ProjectIndexer {
  constructor(private readonly db: Database) {}

  async indexProject(projectId: string, rootPath: string, force = false): Promise<IndexReport> {
    const gitignore = parseGitignore(rootPath);
    const existingFiles = new Map(this.db.listProjectFiles(projectId).map((f) => [f.path, f]));
    const discovered: { relPath: string; absPath: string; size: number; mtimeMs: number; ext: string }[] = [];

    const walk = async (dir: string): Promise<void> => {
      if (discovered.length >= MAX_INDEX_FILES) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (discovered.length >= MAX_INDEX_FILES) break;
        if (entry.isSymbolicLink()) continue;
        const abs = join(dir, entry.name);
        const rel = relative(rootPath, abs).replace(/\\/g, "/");
        if (entry.isDirectory()) {
          if (DEFAULT_IGNORED_DIRS.has(entry.name) || matchesGitignore(rel, gitignore)) continue;
          await walk(abs);
        } else if (entry.isFile()) {
          if (isSecretOrIgnoredFile(entry.name) || matchesGitignore(rel, gitignore)) continue;
          const ext = extname(entry.name).toLowerCase();
          if (!TEXT_EXTENSIONS.has(ext)) continue;
          try {
            const st = await fs.stat(abs);
            if (st.size <= MAX_FILE_BYTES) {
              discovered.push({ relPath: rel, absPath: abs, size: st.size, mtimeMs: Math.floor(st.mtimeMs), ext });
            }
          } catch {
            // Skip unreadable files
          }
        }
      }
    };

    await walk(rootPath);

    const discoveredSet = new Set(discovered.map((d) => d.relPath));
    let removed = 0;
    for (const oldPath of existingFiles.keys()) {
      if (!discoveredSet.has(oldPath)) {
        this.db.deleteProjectFile(projectId, oldPath);
        removed += 1;
      }
    }

    let added = 0;
    let updated = 0;
    let skipped = 0;
    const langCounts = new Map<string, number>();
    const frameworks = new Set<string>();
    const packageManagers = new Set<string>();
    const entryPoints: string[] = [];
    let readmeSnippet = "";

    for (const f of discovered) {
      const lang = EXT_TO_LANG[f.ext] ?? "Text";
      langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);

      if (/^(src\/)?(index|main|app|server)\.(ts|tsx|js|jsx|py|rs|go)$/i.test(f.relPath) || f.relPath === "package.json") {
        entryPoints.push(f.relPath);
      }

      const prev = existingFiles.get(f.relPath);
      const needsIndex = force || !prev || prev.mtimeMs !== f.mtimeMs || prev.size !== f.size;

      if (!needsIndex && f.relPath !== "package.json" && !/^README/i.test(f.relPath)) {
        skipped += 1;
        continue;
      }

      let content = "";
      try {
        content = await fs.readFile(f.absPath, "utf8");
      } catch {
        continue;
      }

      if (f.relPath === "package.json") {
        packageManagers.add("npm");
        try {
          const pkg = JSON.parse(content) as Record<string, unknown>;
          const deps = {
            ...((pkg.dependencies as Record<string, string>) ?? {}),
            ...((pkg.devDependencies as Record<string, string>) ?? {}),
          };
          if (deps.electron) frameworks.add("Electron");
          if (deps.react) frameworks.add("React");
          if (deps.next) frameworks.add("Next.js");
          if (deps.express) frameworks.add("Express");
          if (deps.vitest) frameworks.add("Vitest");
          if (deps.typescript) frameworks.add("TypeScript");
          if (deps.ws) frameworks.add("WebSocket (ws)");
        } catch {
          // Ignore malformed package.json
        }
      } else if (f.relPath === "pyproject.toml" || f.relPath === "requirements.txt") {
        packageManagers.add("pip");
        if (/fastapi/i.test(content)) frameworks.add("FastAPI");
        if (/django/i.test(content)) frameworks.add("Django");
        if (/pytest/i.test(content)) frameworks.add("Pytest");
      } else if (f.relPath === "Cargo.toml") {
        packageManagers.add("cargo");
      } else if (f.relPath === "go.mod") {
        packageManagers.add("go");
      } else if (/^README\.md$/i.test(f.relPath)) {
        readmeSnippet = content.slice(0, 600).replace(/\s+/g, " ").trim();
      }

      if (!needsIndex) {
        skipped += 1;
        continue;
      }

      const hash = createHash("sha1").update(content).digest("hex").slice(0, 12);
      const symbols = extractSymbols(content);
      const chunks = chunkFileContent(content);

      this.db.upsertProjectFile({
        projectId,
        path: f.relPath,
        language: lang,
        size: f.size,
        mtimeMs: f.mtimeMs,
        hash,
        summary: `${symbols.length} symbols`,
        updatedAt: Date.now(),
      });
      this.db.replaceFileSymbolsAndChunks(projectId, f.relPath, symbols, chunks);

      if (prev) updated += 1;
      else added += 1;
    }

    const languages = [...langCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);

    const allSymbols = this.db.listProjectSymbols(projectId, 2000);
    const summaryParts = [
      `Indexed ${discovered.length} files (${allSymbols.length} symbols).`,
      languages.length ? `Languages: ${languages.slice(0, 6).join(", ")}.` : "",
      frameworks.size ? `Stack: ${[...frameworks].join(", ")}.` : "",
      entryPoints.length ? `Entry points: ${entryPoints.slice(0, 6).join(", ")}.` : "",
      readmeSnippet ? `Overview: ${readmeSnippet.slice(0, 260)}` : "",
    ].filter(Boolean);

    const meta: ProjectIndexMetaRecord = {
      projectId,
      summary: summaryParts.join(" "),
      languages,
      frameworks: [...frameworks],
      packageManagers: [...packageManagers],
      entryPoints: entryPoints.slice(0, 12),
      fileCount: discovered.length,
      symbolCount: allSymbols.length,
      indexedAt: Date.now(),
    };
    this.db.upsertProjectIndexMeta(meta);

    return { meta, added, updated, removed, skipped };
  }
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);
}

export class HybridRetriever {
  constructor(private readonly db: Database) {}

  search(projectId: string, query: string, limit = 8): SearchHit[] {
    const qTokens = tokenize(query);
    if (qTokens.length === 0) return [];

    const chunks = this.db.listProjectChunks(projectId);
    const memories = this.db.listMemories(projectId);
    const docs: { kind: "code" | "memory"; tokens: string[]; item: ProjectChunkRecord | ProjectMemoryRecord }[] = [
      ...chunks.map((c) => ({ kind: "code" as const, tokens: tokenize(`${c.filePath} ${c.content}`), item: c })),
      ...memories.map((m) => ({
        kind: "memory" as const,
        tokens: tokenize(`${m.category} ${m.title} ${m.content} ${m.tags.join(" ")}`),
        item: m,
      })),
    ];

    if (docs.length === 0) return [];
    const avgLen = docs.reduce((acc, d) => acc + d.tokens.length, 0) / docs.length || 1;
    const df = new Map<string, number>();
    for (const qt of new Set(qTokens)) {
      let count = 0;
      for (const d of docs) {
        if (d.tokens.includes(qt)) count += 1;
      }
      df.set(qt, count);
    }

    const k1 = 1.5;
    const b = 0.75;
    const scored: SearchHit[] = [];

    for (const d of docs) {
      const tfMap = new Map<string, number>();
      for (const t of d.tokens) tfMap.set(t, (tfMap.get(t) ?? 0) + 1);

      let score = 0;
      for (const qt of qTokens) {
        const tf = tfMap.get(qt) ?? 0;
        if (!tf) continue;
        const nq = df.get(qt) ?? 0;
        const idf = Math.log(1 + (docs.length - nq + 0.5) / (nq + 0.5));
        score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * d.tokens.length) / avgLen));
      }

      if (score <= 0) continue;

      if (d.kind === "memory") {
        const m = d.item as ProjectMemoryRecord;
        // Boost architectural/decision memory slightly
        const catBoost = m.category === "decision" || m.category === "architecture" ? 1.25 : 1.1;
        scored.push({
          source: "memory",
          score: score * catBoost,
          title: m.title,
          category: m.category,
          snippet: m.content.slice(0, 500),
        });
      } else {
        const c = d.item as ProjectChunkRecord;
        scored.push({
          source: "code",
          score,
          title: `${c.filePath}:${c.startLine}-${c.endLine}`,
          path: c.filePath,
          startLine: c.startLine,
          endLine: c.endLine,
          snippet: c.content.slice(0, 600),
        });
      }
    }

    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
