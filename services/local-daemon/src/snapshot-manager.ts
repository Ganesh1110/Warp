import type { GitManager } from "@code-agent/execution-runtime";

export interface SnapshotEntry {
  ref: string;
  label: string;
  createdAt: number;
  untrackedFiles?: Record<string, string>;
}

export interface SnapshotRestoreResult {
  restored: SnapshotEntry;
  undoCount: number;
  redoCount: number;
}

/**
 * Per-workspace undo/redo stack backed by GitManager checkpoints.
 */
export class SnapshotManager {
  private readonly undoStacks = new Map<string, SnapshotEntry[]>();
  private readonly redoStacks = new Map<string, SnapshotEntry[]>();
  private readonly maxEntries: number;

  constructor(maxEntries = 30) {
    this.maxEntries = maxEntries;
  }

  private getUndo(workspaceId: string): SnapshotEntry[] {
    let stack = this.undoStacks.get(workspaceId);
    if (!stack) {
      stack = [];
      this.undoStacks.set(workspaceId, stack);
    }
    return stack;
  }

  private getRedo(workspaceId: string): SnapshotEntry[] {
    let stack = this.redoStacks.get(workspaceId);
    if (!stack) {
      stack = [];
      this.redoStacks.set(workspaceId, stack);
    }
    return stack;
  }

  /**
   * Capture a snapshot before a mutating edit and push it onto the undo stack.
   * Clears the redo stack because a new edit branch has started.
   */
  async capture(workspaceId: string, gitManager: GitManager, label: string): Promise<SnapshotEntry | null> {
    if (!(await gitManager.isRepo())) return null;
    const cp = await gitManager.createCheckpoint(label);
    const entry: SnapshotEntry = {
      ref: cp.ref,
      label: cp.label,
      createdAt: Date.now(),
      untrackedFiles: cp.untrackedFiles,
    };
    const undo = this.getUndo(workspaceId);
    undo.push(entry);
    if (undo.length > this.maxEntries) {
      undo.shift();
    }
    this.getRedo(workspaceId).length = 0;
    return entry;
  }

  /**
   * Restore the most recent snapshot from the undo stack and save current state to redo.
   */
  async undo(workspaceId: string, gitManager: GitManager): Promise<SnapshotRestoreResult | null> {
    const undo = this.getUndo(workspaceId);
    const target = undo.pop();
    if (!target) return null;

    if (await gitManager.isRepo()) {
      const current = await gitManager.createCheckpoint(`Redo point before undo (${target.label})`);
      this.getRedo(workspaceId).push({
        ref: current.ref,
        label: current.label,
        createdAt: Date.now(),
        untrackedFiles: current.untrackedFiles,
      });
    }
    await gitManager.restoreCheckpoint(target.ref, target.untrackedFiles);
    return {
      restored: target,
      undoCount: undo.length,
      redoCount: this.getRedo(workspaceId).length,
    };
  }

  /**
   * Re-apply the most recent snapshot from the redo stack and save current state to undo.
   */
  async redo(workspaceId: string, gitManager: GitManager): Promise<SnapshotRestoreResult | null> {
    const redo = this.getRedo(workspaceId);
    const target = redo.pop();
    if (!target) return null;

    if (await gitManager.isRepo()) {
      const current = await gitManager.createCheckpoint(`Undo point before redo (${target.label})`);
      this.getUndo(workspaceId).push({
        ref: current.ref,
        label: current.label,
        createdAt: Date.now(),
        untrackedFiles: current.untrackedFiles,
      });
    }
    await gitManager.restoreCheckpoint(target.ref, target.untrackedFiles);
    return {
      restored: target,
      undoCount: this.getUndo(workspaceId).length,
      redoCount: redo.length,
    };
  }

  list(workspaceId: string): { undo: SnapshotEntry[]; redo: SnapshotEntry[] } {
    return {
      undo: [...this.getUndo(workspaceId)].reverse(),
      redo: [...this.getRedo(workspaceId)].reverse(),
    };
  }
}
