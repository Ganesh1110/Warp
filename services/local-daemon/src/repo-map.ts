import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

export interface RepoMapSymbol {
  name: string;
  kind: "class" | "method" | "function" | "interface" | "type" | "enum" | "const";
  line: number;
  signature: string;
}

export interface RepoMapFile {
  path: string;
  symbols: RepoMapSymbol[];
}

export interface RepoMapOptions {
  workspacePath: string;
  subPath?: string;
  query?: string;
  maxChars?: number;
  maxFiles?: number;
}

export interface RepoMapResult {
  map: string;
  fileCount: number;
  symbolCount: number;
  truncated: boolean;
}

const IGNORED_DIRS = new Set([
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
  "coverage",
]);

const TS_JS_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const OTHER_CODE_EXTS = new Set([".py", ".rs", ".go"]);
const MAX_FILE_BYTES = 256 * 1024;
const MAX_CACHE_ENTRIES = 2000;

interface CachedSymbols {
  mtimeMs: number;
  size: number;
  symbols: RepoMapSymbol[];
}

const symbolCache = new Map<string, CachedSymbols>();

export function clearRepoMapCache(): void {
  symbolCache.clear();
}

export function getRepoMapCacheSize(): number {
  return symbolCache.size;
}

function parseTsAstSymbols(filePath: string, content: string): RepoMapSymbol[] {
  const scriptKind = filePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : filePath.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs")
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const symbols: RepoMapSymbol[] = [];

  const getLine = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const firstLine = (node: ts.Node) => {
    const raw = node.getText(sf).split(/\r?\n/)[0]?.trim() ?? "";
    return raw.replace(/\s*\{.*$/, "").slice(0, 110);
  };

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      symbols.push({ name: stmt.name.text, kind: "function", line: getLine(stmt), signature: firstLine(stmt) });
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      symbols.push({ name: stmt.name.text, kind: "class", line: getLine(stmt), signature: firstLine(stmt) });
      for (const member of stmt.members) {
        if (ts.isMethodDeclaration(member) && member.name) {
          symbols.push({
            name: `${stmt.name.text}.${member.name.getText(sf)}`,
            kind: "method",
            line: getLine(member),
            signature: `  ${firstLine(member)}`,
          });
        }
      }
    } else if (ts.isInterfaceDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: "interface", line: getLine(stmt), signature: firstLine(stmt) });
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: "type", line: getLine(stmt), signature: firstLine(stmt) });
    } else if (ts.isEnumDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: "enum", line: getLine(stmt), signature: firstLine(stmt) });
    } else if (
      ts.isVariableStatement(stmt) &&
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          symbols.push({ name: decl.name.text, kind: "const", line: getLine(decl), signature: firstLine(stmt) });
        }
      }
    }
  }

  return symbols;
}

function parseRegexSymbols(content: string): RepoMapSymbol[] {
  const symbols: RepoMapSymbol[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const ln = i + 1;
    const sig = line.trim().slice(0, 110);
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/)) && m[1]) {
      symbols.push({ name: m[1], kind: "class", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    } else if ((m = line.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/)) && m[1]) {
      symbols.push({ name: m[1], kind: "function", line: ln, signature: sig });
    }
  }
  return symbols;
}

function collectSourceFiles(rootDir: string, maxFiles: number): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".env")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (TS_JS_EXTS.has(ext) || OTHER_CODE_EXTS.has(ext)) {
          files.push(full);
        }
      }
    }
  };
  walk(rootDir);
  return files;
}

/**
 * Generate a token-budgeted AST/structural Repo Map for a workspace or subpath.
 */
export function generateRepoMap(options: RepoMapOptions): RepoMapResult {
  const maxChars = options.maxChars ?? 6000;
  const maxFiles = options.maxFiles ?? 400;
  const rootAbs = resolve(options.workspacePath);
  const root = existsSync(rootAbs) ? realpathSync(rootAbs) : rootAbs;
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  const candidateDir = options.subPath ? resolve(root, options.subPath) : root;
  if (!existsSync(candidateDir)) {
    return { map: "", fileCount: 0, symbolCount: 0, truncated: false };
  }
  const targetDir = realpathSync(candidateDir);
  if (targetDir !== root && !targetDir.startsWith(rootPrefix)) {
    return { map: "", fileCount: 0, symbolCount: 0, truncated: false };
  }

  const queryTerms = (options.query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const rawFiles = collectSourceFiles(targetDir, maxFiles);
  const parsed: (RepoMapFile & { score: number })[] = [];

  for (const full of rawFiles) {
    try {
      const st = statSync(full);
      if (st.size > MAX_FILE_BYTES) continue;
      const cached = symbolCache.get(full);
      let symbols: RepoMapSymbol[];
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        symbols = cached.symbols;
      } else {
        const content = readFileSync(full, "utf8");
        const ext = extname(full).toLowerCase();
        symbols = TS_JS_EXTS.has(ext) ? parseTsAstSymbols(full, content) : parseRegexSymbols(content);
        if (symbolCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = symbolCache.keys().next().value;
          if (oldestKey !== undefined) symbolCache.delete(oldestKey);
        }
        symbolCache.set(full, { mtimeMs: st.mtimeMs, size: st.size, symbols });
      }
      if (symbols.length === 0) continue;

      const rel = relative(root, full).replace(/\\/g, "/");
      let score = 0;
      if (queryTerms.length > 0) {
        const haystack = `${rel} ${symbols.map((s) => s.name).join(" ")}`.toLowerCase();
        for (const term of queryTerms) {
          if (haystack.includes(term)) score += 1;
        }
      }
      parsed.push({ path: rel, symbols, score });
    } catch {
      // Ignore unreadable files
    }
  }

  if (queryTerms.length > 0) {
    parsed.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  }

  const lines: string[] = [];
  let charCount = 0;
  let fileCount = 0;
  let symbolCount = 0;
  let truncated = false;

  for (const file of parsed) {
    const fileLines = [`${file.path}:`];
    for (const sym of file.symbols) {
      fileLines.push(`  L${sym.line}: ${sym.signature}`);
    }
    const block = fileLines.join("\n");
    if (charCount + block.length + 2 > maxChars) {
      truncated = true;
      break;
    }
    lines.push(block);
    charCount += block.length + 2;
    fileCount += 1;
    symbolCount += file.symbols.length;
  }

  return {
    map: lines.join("\n"),
    fileCount,
    symbolCount,
    truncated,
  };
}
