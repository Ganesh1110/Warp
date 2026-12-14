import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateRepoMap } from "../src/repo-map.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("AST Repo Map", () => {
  it("extracts TypeScript classes, methods, functions, and interfaces within budget", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-repomap-"));
    tempDirs.push(root);
    mkdirSync(join(root, "src"), { recursive: true });

    writeFileSync(
      join(root, "src", "auth.ts"),
      [
        "export interface User { id: string; }",
        "export class AuthService {",
        "  login(email: string): boolean { return true; }",
        "}",
        "export function verifyToken(t: string): boolean { return Boolean(t); }",
      ].join("\n"),
      "utf8",
    );

    const res = generateRepoMap({ workspacePath: root, query: "AuthService" });
    expect(res.fileCount).toBe(1);
    expect(res.symbolCount).toBeGreaterThanOrEqual(4);
    expect(res.map).toContain("src/auth.ts:");
    expect(res.map).toContain("export interface User");
    expect(res.map).toContain("export class AuthService");
    expect(res.map).toContain("login(email: string): boolean");
    expect(res.map).toContain("export function verifyToken");
  });
});
