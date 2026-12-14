import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceDiagnostics } from "../src/diagnostics.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("TypeScript LSP-style diagnostics", () => {
  it("reports type errors on invalid TypeScript files and passes on valid ones", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-diag-"));
    tempDirs.push(root);

    writeFileSync(join(root, "bad.ts"), "export const count: number = 'not-a-number';\n", "utf8");
    writeFileSync(join(root, "good.ts"), "export const count: number = 42;\n", "utf8");

    const bad = getWorkspaceDiagnostics(root, ["bad.ts"]);
    expect(bad.errorCount).toBeGreaterThanOrEqual(1);
    expect(bad.diagnostics[0]?.file).toBe("bad.ts");
    expect(bad.diagnostics[0]?.severity).toBe("error");

    const good = getWorkspaceDiagnostics(root, ["good.ts"]);
    expect(good.errorCount).toBe(0);
    expect(good.diagnostics).toHaveLength(0);
  });
});
