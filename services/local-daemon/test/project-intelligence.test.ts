import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { Database } from "../src/db.ts";
import { HybridRetriever, ProjectIndexer } from "../src/project-intelligence.ts";
import { clearRepoMapCache, generateRepoMap, getRepoMapCacheSize } from "../src/repo-map.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  clearRepoMapCache();
});

describe("M2-5: ProjectIndexer, HybridRetriever & repo-map cache", () => {
  it("skips secret files and symlinks and performs incremental re-indexing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-indexer-"));
    const outside = mkdtempSync(join(tmpdir(), "warp-outside-"));
    tempDirs.push(dir, outside);

    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "auth.ts"), "export function verifySessionToken() { return true; }\n", "utf8");
    writeFileSync(join(dir, "src", "db.ts"), "export class LocalDatabase { query() {} }\n", "utf8");
    writeFileSync(join(dir, ".env"), "SECRET_KEY=topsecret\n", "utf8");
    writeFileSync(join(dir, "secrets.json"), '{"apiKey":"do-not-index"}\n', "utf8");
    writeFileSync(join(outside, "leak.ts"), "export const leaked = 'outside';\n", "utf8");
    try {
      symlinkSync(join(outside, "leak.ts"), join(dir, "src", "leak-link.ts"));
    } catch {
      // Symlinks may require elevated privileges on Windows; test still checks secret filtering.
    }

    const db = new Database(":memory:");
    const project = db.upsertProject({ id: "proj-idx", name: "idx-test", rootPath: dir });
    const indexer = new ProjectIndexer(db);

    const first = await indexer.indexProject(project.id, dir);
    expect(first.added).toBe(2);
    expect(first.updated).toBe(0);
    expect(first.skipped).toBe(0);

    const indexedPaths = db.listProjectFiles(project.id).map((f) => f.path);
    expect(indexedPaths).toContain("src/auth.ts");
    expect(indexedPaths).toContain("src/db.ts");
    expect(indexedPaths).not.toContain(".env");
    expect(indexedPaths).not.toContain("secrets.json");
    expect(indexedPaths).not.toContain("src/leak-link.ts");

    // Second run with no changes skips both files
    const second = await indexer.indexProject(project.id, dir);
    expect(second.added).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.skipped).toBe(2);

    // Modify one file and remove another
    const dbFile = join(dir, "src", "db.ts");
    writeFileSync(dbFile, "export class LocalDatabase { query() {} close() {} }\n", "utf8");
    const future = new Date(Date.now() + 5000);
    utimesSync(dbFile, future, future);
    rmSync(join(dir, "src", "auth.ts"));

    const third = await indexer.indexProject(project.id, dir);
    expect(third.updated).toBe(1);
    expect(third.removed).toBe(1);
    db.close();
  });

  it("ranks BM25 matches and boosts architectural memory entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-retriever-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "sandbox.ts"),
      "export function applySandboxPolicy() { return 'sandbox isolation'; }\n",
      "utf8",
    );
    writeFileSync(
      join(dir, "src", "theme.ts"),
      "export const palette = { bg: '#000', fg: '#fff' };\n",
      "utf8",
    );

    const db = new Database(":memory:");
    const project = db.upsertProject({ id: "proj-ret", name: "ret-test", rootPath: dir });
    await new ProjectIndexer(db).indexProject(project.id, dir);
    db.upsertMemory({
      projectId: project.id,
      category: "architecture",
      title: "Sandbox Policy Decision",
      content: "Untrusted workspaces require OS sandbox isolation and fail closed.",
      tags: ["security", "sandbox"],
    });

    const hits = new HybridRetriever(db).search(project.id, "sandbox isolation");
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0]?.source).toBe("memory");
    expect(hits.some((h) => h.source === "code" && h.path === "src/sandbox.ts")).toBe(true);
    expect(hits.some((h) => h.path === "src/theme.ts")).toBe(false);
    db.close();
  });

  it("caches parsed repo-map symbols keyed by mtime and size", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-repomap-cache-"));
    tempDirs.push(dir);
    const filePath = join(dir, "sample.ts");
    writeFileSync(filePath, "export function firstSymbol(): void {}\n", "utf8");

    clearRepoMapCache();
    expect(getRepoMapCacheSize()).toBe(0);

    const r1 = generateRepoMap({ workspacePath: dir });
    expect(r1.map).toContain("firstSymbol");
    expect(getRepoMapCacheSize()).toBe(1);

    // Repeat call uses cache entry
    const r2 = generateRepoMap({ workspacePath: dir });
    expect(r2.map).toContain("firstSymbol");
    expect(getRepoMapCacheSize()).toBe(1);

    // Updating content + mtime invalidates the cached symbols
    writeFileSync(filePath, "export function renamedSymbol(): void { return; }\n", "utf8");
    const future = new Date(Date.now() + 5000);
    utimesSync(filePath, future, future);

    const r3 = generateRepoMap({ workspacePath: dir });
    expect(r3.map).toContain("renamedSymbol");
    expect(r3.map).not.toContain("firstSymbol");
  });
});
