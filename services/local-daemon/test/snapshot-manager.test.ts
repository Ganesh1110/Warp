import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  it("generates unique checkpoint refs and refuses to capture or overwrite symlinks outside workspace", async () => {
    const repo = mkdtempSync(join(tmpdir(), "agy-snap-sym-"));
    const outside = mkdtempSync(join(tmpdir(), "agy-snap-out-"));
    tempDirs.push(repo, outside);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "ok\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const outsideSecret = join(outside, "secret.txt");
    const danglingTarget = join(outside, "created-via-dangling.txt");
    writeFileSync(outsideSecret, "DO_NOT_LEAK", "utf8");
    let symlinksSupported = true;
    try {
      symlinkSync(outsideSecret, join(repo, "leak-link.txt"));
      symlinkSync(danglingTarget, join(repo, "dangling-link.txt"));
      symlinkSync(outside, join(repo, "linked-dir"));
    } catch {
      // Symlinks may require elevated privileges on Windows.
      symlinksSupported = false;
    }

    const gm = new GitManager(repo);
    const [cp1, cp2] = await Promise.all([gm.createCheckpoint("c1"), gm.createCheckpoint("c2")]);
    expect(cp1.ref).not.toBe(cp2.ref);
    expect(cp1.untrackedFiles["leak-link.txt"]).toBeUndefined();
    expect(cp1.untrackedFiles["dangling-link.txt"]).toBeUndefined();

    // Even if a malicious snapshot payload tries to escape, target a dangling symlink,
    // or write inside a symlinked parent directory, restore must skip it.
    await gm.restoreCheckpoint(cp1.ref, {
      "../escape.txt": Buffer.from("pwned").toString("base64"),
      "leak-link.txt": Buffer.from("overwritten").toString("base64"),
      "dangling-link.txt": Buffer.from("dangling-pwn").toString("base64"),
      "linked-dir/parent-pwn.txt": Buffer.from("parent-pwn").toString("base64"),
    });
    expect(readFileSync(outsideSecret, "utf8")).toBe("DO_NOT_LEAK");
    if (symlinksSupported) {
      expect(existsSync(danglingTarget)).toBe(false);
      expect(existsSync(join(outside, "parent-pwn.txt"))).toBe(false);
      await expect(gm.revertFile("leak-link.txt")).rejects.toThrow("unsafe or symlinked");
      expect(readFileSync(outsideSecret, "utf8")).toBe("DO_NOT_LEAK");
    }
  });
});
