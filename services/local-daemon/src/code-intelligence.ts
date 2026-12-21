import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

export interface SymbolReference {
  path: string;
  line: number;
  column: number;
  kind: "declaration" | "reference";
  preview: string;
}

export interface FindReferencesOptions {
  workspacePath: string;
  symbol: string;
  subPath?: string;
  maxResults?: number;
  maxFiles?: number;
}

export interface FindReferencesResult {
  symbol: string;
  references: SymbolReference[];
  fileCount: number;
  truncated: boolean;
}

export interface DependencyEdge {
  from: string;
  to: string;
  specifier: string;
}

export interface DependencyGraphOptions {
  workspacePath: string;
  subPath?: string;
  maxFiles?: number;
}

export interface DependencyGraphResult {
  files: string[];
  edges: DependencyEdge[];
  cycles: string[][];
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

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go"]);
const TS_JS_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];
const MAX_FILE_BYTES = 256 * 1024;

function isSafeWorkspaceDir(workspacePath: string, subPath?: string): { root: string; target: string } | null {
  const rootAbs = resolve(workspacePath);
  if (!existsSync(rootAbs)) return null;
  const root = realpathSync(rootAbs);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  const candidate = subPath ? resolve(root, subPath) : root;
  if (!existsSync(candidate)) return null;
  const target = realpathSync(candidate);
  if (target !== root && !target.startsWith(rootPrefix)) return null;
  return { root, target };
}

function collectFiles(rootDir: string, maxFiles: number, exts: Set<string>): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;

  const walk = (dir: string) => {
    if (files.length >= maxFiles) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".env") || /^secrets?\./i.test(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && exts.has(extname(entry.name).toLowerCase())) {
        files.push(full);
      }
    }
  };

  walk(rootDir);
  return { files, truncated };
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isDeclarationParent(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (
    (ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return false;
}

/**
 * Find declarations and matching identifier references for a symbol name across the workspace.
 * Uses AST-based identifier matching (`node.text === symbol`) for JS/TS files—not full semantic
 * TypeChecker symbol resolution—and word-boundary matching for other supported languages.
 */
export function findSymbolReferences(options: FindReferencesOptions): FindReferencesResult {
  const symbol = options.symbol.trim();
  const maxResults = Math.max(1, Math.min(options.maxResults ?? 100, 500));
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? 500, 2000));
  if (!symbol) return { symbol: "", references: [], fileCount: 0, truncated: false };

  const dirs = isSafeWorkspaceDir(options.workspacePath, options.subPath);
  if (!dirs) return { symbol, references: [], fileCount: 0, truncated: false };

  const { files, truncated: filesTruncated } = collectFiles(dirs.target, maxFiles, CODE_EXTS);
  const references: SymbolReference[] = [];
  let truncated = filesTruncated;
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`\\b${escaped}\\b`, "g");

  for (const full of files) {
    if (references.length >= maxResults) {
      truncated = true;
      break;
    }
    try {
      if (statSync(full).size > MAX_FILE_BYTES) continue;
      const content = readFileSync(full, "utf8");
      if (!content.includes(symbol)) continue;
      const rel = relative(dirs.root, full).replace(/\\/g, "/");
      const lines = content.split(/\r?\n/);
      const ext = extname(full).toLowerCase();

      if (TS_JS_EXTS.has(ext)) {
        const sf = ts.createSourceFile(full, content, ts.ScriptTarget.Latest, true, scriptKindFor(full));
        const visit = (node: ts.Node) => {
          if (references.length >= maxResults) {
            truncated = true;
            return;
          }
          if (ts.isIdentifier(node) && node.text === symbol) {
            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            references.push({
              path: rel,
              line: pos.line + 1,
              column: pos.character + 1,
              kind: isDeclarationParent(node) ? "declaration" : "reference",
              preview: (lines[pos.line] ?? "").trim().slice(0, 140),
            });
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      } else {
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? "";
          wordRe.lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = wordRe.exec(line)) !== null) {
            if (references.length >= maxResults) {
              truncated = true;
              break;
            }
            references.push({
              path: rel,
              line: i + 1,
              column: match.index + 1,
              kind: "reference",
              preview: line.trim().slice(0, 140),
            });
          }
        }
      }
    } catch {
      // Skip unreadable files
    }
  }

  return { symbol, references, fileCount: files.length, truncated };
}

function resolveRelativeImport(fromAbs: string, specifier: string, root: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromAbs), specifier);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  const candidates = [base, ...RESOLVE_EXTS.map((ext) => `${base}${ext}`)];
  // Also support ESM ".js" specifier mapping to ".ts"
  if (specifier.endsWith(".js")) {
    const stem = base.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const cand of candidates) {
    if (existsSync(cand) && statSync(cand).isFile()) {
      const real = realpathSync(cand);
      if (real === root || real.startsWith(rootPrefix)) {
        return relative(root, real).replace(/\\/g, "/");
      }
    }
  }
  return null;
}

/**
 * Build a relative module dependency graph for JS/TS files and detect circular dependencies.
 */
export function analyzeDependencies(options: DependencyGraphOptions): DependencyGraphResult {
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? 400, 1500));
  const dirs = isSafeWorkspaceDir(options.workspacePath, options.subPath);
  if (!dirs) return { files: [], edges: [], cycles: [], truncated: false };

  const { files: rawFiles, truncated } = collectFiles(dirs.target, maxFiles, TS_JS_EXTS);
  const relFiles = rawFiles.map((f) => relative(dirs.root, f).replace(/\\/g, "/")).sort();
  const edges: DependencyEdge[] = [];
  const adj = new Map<string, string[]>();

  for (const full of rawFiles) {
    try {
      if (statSync(full).size > MAX_FILE_BYTES) continue;
      const content = readFileSync(full, "utf8");
      const fromRel = relative(dirs.root, full).replace(/\\/g, "/");
      const sf = ts.createSourceFile(full, content, ts.ScriptTarget.Latest, true, scriptKindFor(full));
      const specifiers = new Set<string>();

      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          specifiers.add(node.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          specifiers.add(node.moduleSpecifier.text);
        } else if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require" &&
          node.arguments.length >= 1 &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          specifiers.add(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);

      for (const spec of specifiers) {
        const target = resolveRelativeImport(full, spec, dirs.root);
        if (!target || target === fromRel) continue;
        edges.push({ from: fromRel, to: target, specifier: spec });
        const list = adj.get(fromRel) ?? [];
        list.push(target);
        adj.set(fromRel, list);
      }
    } catch {
      // Skip unreadable files
    }
  }

  // Detect simple cycles (capped at 20 to stay compact)
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (node: string) => {
    if (cycles.length >= 20) return;
    visiting.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      if (visiting.has(next)) {
        const idx = stack.indexOf(next);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), next];
          const key = [...cycle.slice(0, -1)].sort().join("->");
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            cycles.push(cycle);
          }
        }
      } else if (!visited.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };

  for (const file of relFiles) {
    if (!visited.has(file)) dfs(file);
  }

  return { files: relFiles, edges, cycles, truncated };
}
