import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitManager } from "@code-agent/execution-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { SnapshotManager } from "../src/snapshot-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("SnapshotManager undo/redo", () => {
  it("captures snapshots and supports undo and redo in a git repo", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-snap-"));
    tempDirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "app.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const gm = new GitManager(repo);
    const snapshots = new SnapshotManager();

    // Capture before edit 1
    await snapshots.capture("w1", gm, "Before v2");
    writeFileSync(join(repo, "app.ts"), "export const v = 2;\n", "utf8");

    // Undo back to v = 1
    const undoRes = await snapshots.undo("w1", gm);
    expect(undoRes).not.toBeNull();
    expect(undoRes?.undoCount).toBe(0);
    expect(undoRes?.redoCount).toBe(1);
    expect(readFileSync(join(repo, "app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const v = 1;\n");

    // Redo back to v = 2
    const redoRes = await snapshots.redo("w1", gm);
    expect(redoRes).not.toBeNull();
    expect(redoRes?.undoCount).toBe(1);
    expect(redoRes?.redoCount).toBe(0);
    expect(readFileSync(join(repo, "app.ts"), "utf8").replace(/\r\n/g, "\n")).toBe("export const v = 2;\n");
  });
});
