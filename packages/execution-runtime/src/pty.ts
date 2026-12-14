import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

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
    const child: ChildProcessWithoutNullStreams = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      shell: options.shell ?? false,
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

    return {
      pid: child.pid,
      write(input: string) {
        child.stdin.write(input);
      },
      kill(signal?: NodeJS.Signals) {
        child.kill(signal ?? "SIGTERM");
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
        if (!child.killed) child.kill("SIGTERM");
      },
    };
  }
}
