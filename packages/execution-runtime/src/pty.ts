import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";

export interface PtySpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  shell?: boolean;
}

export type OutputStream = "stdout" | "stderr" | "system";

export interface PtyOutput {
  sequence: number;
  stream: OutputStream;
  chunk: string;
}

export interface PtyHandle {
  pid: number | undefined;
  write(input: string): void;
  resize?(cols: number, rows: number): void;
  kill(signal?: NodeJS.Signals): void;
  onData(listener: (output: PtyOutput) => void): void;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  dispose(): void;
}

/**
 * Terminal abstraction. The default implementation uses child_process, which is
 * sufficient for non-interactive and pipe-based interactive commands. Install
 * `node-pty` and provide a `NodePtySpawner` for full TTY semantics (colors,
 * cursor control, interactive REPLs).
 */
export interface PtySpawner {
  spawn(options: PtySpawnOptions): PtyHandle;
}

export class ChildProcessSpawner implements PtySpawner {
  spawn(options: PtySpawnOptions): PtyHandle {
    const isWin = process.platform === "win32";
    const child: ChildProcessWithoutNullStreams = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      shell: options.shell ?? false,
      detached: !isWin,
    }) as ChildProcessWithoutNullStreams;

    let sequence = 0;
    const dataListeners: ((o: PtyOutput) => void)[] = [];
    const exitListeners: ((c: number | null, s: NodeJS.Signals | null) => void)[] = [];

    const emit = (stream: OutputStream, chunk: string): void => {
      if (!chunk) return;
      sequence += 1;
      const output: PtyOutput = { sequence, stream, chunk };
      for (const listener of dataListeners) listener(output);
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => emit("stdout", d));
    child.stderr.on("data", (d: string) => emit("stderr", d));
    child.on("exit", (code, signal) => {
      for (const listener of exitListeners) listener(code, signal);
    });
    child.on("error", (err) => emit("system", `${err.message}\n`));

    const killProcessTree = (signal: NodeJS.Signals = "SIGTERM"): void => {
      if (!child.pid) return;
      if (isWin) {
        if (signal === "SIGKILL") {
          execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => {});
        } else {
          try {
            child.kill(signal);
          } catch {
            // Already exited
          }
        }
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // Already exited
        }
      }
    };

    return {
      pid: child.pid,
      write(input: string) {
        child.stdin.write(input);
      },
      kill(signal?: NodeJS.Signals) {
        killProcessTree(signal ?? "SIGTERM");
      },
      onData(listener) {
        dataListeners.push(listener);
      },
      onExit(listener) {
        exitListeners.push(listener);
      },
      dispose() {
        dataListeners.length = 0;
        exitListeners.length = 0;
        if (!child.killed) killProcessTree("SIGTERM");
      },
    };
  }
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: { name?: string; cols?: number; rows?: number; cwd?: string; env?: Record<string, string> },
  ): {
    pid: number;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
    onData(cb: (data: string) => void): void;
    onExit(cb: (e: { exitCode: number; signal?: number }) => void): void;
  };
}

function loadNodePty(): NodePtyModule | null {
  try {
    const req = createRequire(import.meta.url);
    return req("node-pty") as NodePtyModule;
  } catch {
    return null;
  }
}

/**
 * Full-TTY spawner backed by `node-pty` when installed, with graceful fallback
 * to `ChildProcessSpawner` when native `node-pty` is unavailable.
 */
export class NodePtySpawner implements PtySpawner {
  private readonly fallback = new ChildProcessSpawner();
  private readonly ptyModule = loadNodePty();

  get hasNativePty(): boolean {
    return this.ptyModule !== null;
  }

  spawn(options: PtySpawnOptions): PtyHandle {
    if (!this.ptyModule || options.shell) {
      return this.fallback.spawn(options);
    }

    const term = this.ptyModule.spawn(options.command, options.args, {
      name: "xterm-256color",
      cols: 120,
      rows: 36,
      cwd: options.cwd,
      env: { ...process.env, ...options.env } as Record<string, string>,
    });

    let sequence = 0;
    const dataListeners: ((o: PtyOutput) => void)[] = [];
    const exitListeners: ((c: number | null, s: NodeJS.Signals | null) => void)[] = [];

    term.onData((chunk) => {
      if (!chunk) return;
      sequence += 1;
      const out: PtyOutput = { sequence, stream: "stdout", chunk };
      for (const l of dataListeners) l(out);
    });

    term.onExit(({ exitCode }) => {
      for (const l of exitListeners) l(exitCode, null);
    });

    return {
      pid: term.pid,
      write(input: string) {
        term.write(input);
      },
      resize(cols: number, rows: number) {
        term.resize(cols, rows);
      },
      kill(signal?: NodeJS.Signals) {
        term.kill(signal);
      },
      onData(listener) {
        dataListeners.push(listener);
      },
      onExit(listener) {
        exitListeners.push(listener);
      },
      dispose() {
        dataListeners.length = 0;
        exitListeners.length = 0;
        try {
          term.kill();
        } catch {
          // Ignore if already exited
        }
      },
    };
  }
}

export function createDefaultPtySpawner(): PtySpawner {
  return new NodePtySpawner();
}
