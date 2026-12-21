import { randomUUID } from "node:crypto";
import type { PtyHandle, PtyOutput, PtySpawnOptions, PtySpawner } from "./pty.ts";

export type ProcessState = "running" | "completed" | "failed" | "timed_out" | "stopped";

export interface ProcessRecord {
  processId: string;
  sessionId: string;
  workspaceId: string;
  command: string;
  args: string[];
  cwd: string;
  startedAt: number;
  finishedAt?: number;
  state: ProcessState;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  terminationReason?: string;
  timeoutMs: number;
}

export interface ProcessOutputSlice {
  processId: string;
  state: ProcessState;
  chunks: PtyOutput[];
  nextSequence: number;
  truncated: boolean;
}

export interface ProcessManagerOptions {
  spawner: PtySpawner;
  maxBufferedChunksPerProcess?: number;
  onOutput?: (sessionId: string, processId: string, output: PtyOutput) => void;
}

interface InternalProcess {
  record: ProcessRecord;
  handle: PtyHandle;
  chunks: PtyOutput[];
  timer?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
  truncated: boolean;
  exited: boolean;
  exitPromise: Promise<void>;
  resolveExit: () => void;
}

export class ProcessManager {
  private readonly processes = new Map<string, InternalProcess>();
  private readonly spawner: PtySpawner;
  private readonly maxChunks: number;
  private readonly onOutput?: (sessionId: string, processId: string, output: PtyOutput) => void;

  constructor(options: ProcessManagerOptions) {
    this.spawner = options.spawner;
    this.maxChunks = options.maxBufferedChunksPerProcess ?? 5000;
    this.onOutput = options.onOutput;
  }

  start(
    input: PtySpawnOptions,
    context: { sessionId: string; workspaceId: string; timeoutMs: number },
  ): ProcessRecord {
    const processId = randomUUID();
    const record: ProcessRecord = {
      processId,
      sessionId: context.sessionId,
      workspaceId: context.workspaceId,
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      startedAt: Date.now(),
      state: "running",
      timeoutMs: context.timeoutMs,
    };

    const handle = this.spawner.spawn(input);
    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const internal: InternalProcess = {
      record,
      handle,
      chunks: [],
      truncated: false,
      exited: false,
      exitPromise,
      resolveExit,
    };
    this.processes.set(processId, internal);

    handle.onData((output) => {
      internal.chunks.push(output);
      if (internal.chunks.length > this.maxChunks) {
        internal.chunks.shift();
        internal.truncated = true;
      }
      this.onOutput?.(context.sessionId, processId, output);
    });

    handle.onExit((code, signal) => {
      if (record.state === "running") {
        record.state = code === 0 ? "completed" : "failed";
        record.exitCode = code;
        record.signal = signal;
      }
      record.finishedAt = Date.now();
      if (internal.timer) clearTimeout(internal.timer);
      if (internal.killTimer) clearTimeout(internal.killTimer);
      internal.exited = true;
      internal.resolveExit();
    });

    if (context.timeoutMs > 0) {
      internal.timer = setTimeout(() => {
        if (record.state === "running") {
          record.state = "timed_out";
          record.terminationReason = `Exceeded timeout of ${context.timeoutMs}ms`;
          record.finishedAt = Date.now();
          handle.kill("SIGTERM");
          if (!internal.exited && !internal.killTimer) {
            internal.killTimer = setTimeout(() => {
              if (!internal.exited) handle.kill("SIGKILL");
            }, 500);
            internal.killTimer.unref?.();
          }
        }
      }, context.timeoutMs);
      internal.timer.unref?.();
    }

    return record;
  }

  input(processId: string, input: string): void {
    const proc = this.require(processId);
    if (proc.record.state !== "running") {
      throw new Error(`Process ${processId} is not running (state: ${proc.record.state}).`);
    }
    proc.handle.write(input);
  }

  output(processId: string, sinceSequence = 0): ProcessOutputSlice {
    const proc = this.require(processId);
    const chunks = proc.chunks.filter((c) => c.sequence > sinceSequence);
    const nextSequence = chunks.length ? (chunks[chunks.length - 1]?.sequence ?? sinceSequence) : sinceSequence;
    return {
      processId,
      state: proc.record.state,
      chunks,
      nextSequence,
      truncated: proc.truncated,
    };
  }

  status(processId: string): ProcessRecord {
    return this.require(processId).record;
  }

  stop(processId: string, reason = "Stopped by request"): ProcessRecord {
    const proc = this.require(processId);
    if (proc.record.state === "running") {
      proc.record.state = "stopped";
      proc.record.terminationReason = reason;
      proc.record.finishedAt = Date.now();
      if (proc.timer) clearTimeout(proc.timer);
      proc.handle.kill("SIGTERM");
      if (!proc.exited && !proc.killTimer) {
        proc.killTimer = setTimeout(() => {
          if (!proc.exited) proc.handle.kill("SIGKILL");
        }, 500);
        proc.killTimer.unref?.();
      }
    }
    return proc.record;
  }

  list(): ProcessRecord[] {
    return [...this.processes.values()].map((p) => p.record);
  }

  async stopAll(options: { graceMs?: number; timeoutMs?: number } = {}): Promise<void> {
    const graceMs = options.graceMs ?? 400;
    const timeoutMs = options.timeoutMs ?? 2000;
    const isGroupAlive = (pid: number | undefined): boolean => {
      if (!pid || process.platform === "win32") return false;
      try {
        process.kill(-pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    const active: InternalProcess[] = [];
    for (const proc of this.processes.values()) {
      if (proc.record.state === "running") {
        proc.record.state = "stopped";
        proc.record.terminationReason = "Daemon shutdown";
        proc.record.finishedAt = Date.now();
        if (proc.timer) clearTimeout(proc.timer);
        proc.handle.kill("SIGTERM");
      }
      if (!proc.exited || isGroupAlive(proc.handle.pid)) {
        active.push(proc);
      }
    }

    if (active.length === 0) return;

    const allDone = (): boolean =>
      active.every((p) => p.exited && !isGroupAlive(p.handle.pid));

    const graceDeadline = Date.now() + graceMs;
    while (!allDone() && Date.now() < graceDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    if (allDone()) return;

    for (const proc of active) {
      if (!proc.exited || isGroupAlive(proc.handle.pid)) {
        proc.handle.kill("SIGKILL");
      }
    }

    const finalDeadline = Date.now() + Math.max(50, timeoutMs - graceMs);
    while (!allDone() && Date.now() < finalDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!allDone()) {
      const stuck = active
        .filter((p) => !p.exited || isGroupAlive(p.handle.pid))
        .map((p) => p.record.processId);
      throw new Error(`Timed out waiting for processes to exit: ${stuck.join(", ")}`);
    }
  }

  private require(processId: string): InternalProcess {
    const proc = this.processes.get(processId);
    if (!proc) throw new Error(`Unknown process: ${processId}`);
    return proc;
  }
}
