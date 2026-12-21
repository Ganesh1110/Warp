import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeDependencies, findSymbolReferences } from "../src/code-intelligence.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("M3-2: Code Intelligence (findSymbolReferences & analyzeDependencies)", () => {
  it("finds AST declarations and references while ignoring comments and strings", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-refs-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "math.ts"),
      [
        "export function computeScore(x: number) { return x * 2; }",
        "// computeScore should not match inside a comment",
        'const label = "computeScore";',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(dir, "src", "app.ts"),
      [
        'import { computeScore } from "./math.ts";',
        "export const result = computeScore(21);",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(join(dir, ".env"), "computeScore=secret\n", "utf8");

    const res = findSymbolReferences({ workspacePath: dir, symbol: "computeScore" });
    expect(res.truncated).toBe(false);
    // Declaration in math.ts + import & call in app.ts (not comment, not string literal, not .env)
    expect(res.references.filter((r) => r.kind === "declaration")).toHaveLength(1);
    expect(res.references.some((r) => r.path === "src/math.ts" && r.line === 1 && r.kind === "declaration")).toBe(true);
    expect(res.references.some((r) => r.path === "src/app.ts" && r.line === 2 && r.kind === "reference")).toBe(true);
    expect(res.references.some((r) => r.path === "src/math.ts" && r.line === 2)).toBe(false);
    expect(res.references.some((r) => r.path === "src/math.ts" && r.line === 3)).toBe(false);
    expect(res.references.some((r) => r.path === ".env")).toBe(false);
  });

  it("rejects subPath traversal outside workspace root", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-refs-safe-"));
    tempDirs.push(dir);
    const res = findSymbolReferences({ workspacePath: dir, symbol: "anything", subPath: ".." });
    expect(res.references).toEqual([]);
    expect(res.fileCount).toBe(0);
  });

  it("builds relative dependency graph and detects circular imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-deps-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), 'import { b } from "./b.js";\nexport const a = b;\n', "utf8");
    writeFileSync(join(dir, "src", "b.ts"), 'import { a } from "./a";\nexport const b = 1;\nexport { a };\n', "utf8");
    writeFileSync(join(dir, "src", "leaf.ts"), "export const leaf = 42;\n", "utf8");

    const graph = analyzeDependencies({ workspacePath: dir });
    expect(graph.files).toEqual(["src/a.ts", "src/b.ts", "src/leaf.ts"]);
    expect(graph.edges.some((e) => e.from === "src/a.ts" && e.to === "src/b.ts")).toBe(true);
    expect(graph.edges.some((e) => e.from === "src/b.ts" && e.to === "src/a.ts")).toBe(true);
    expect(graph.cycles.length).toBeGreaterThanOrEqual(1);
    const cycleNodes = graph.cycles[0] ?? [];
    expect(cycleNodes).toContain("src/a.ts");
    expect(cycleNodes).toContain("src/b.ts");
  });
});
