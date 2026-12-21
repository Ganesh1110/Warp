import {
  ToolArgsSchemas,
  ToolPermissions,
  type ToolCall,
  type ToolName,
  type ToolResult,
} from "@code-agent/agent-contracts";
import { evaluate, resolveWithinWorkspace, type PermissionPolicy } from "@code-agent/permission-engine";
import { normalizeToolArguments } from "./argument-normalizer.ts";
import type { FileTools } from "./file-tools.ts";
import type { GitManager } from "./git-manager.ts";
import type { ProcessManager } from "./process-manager.ts";
import { wrapSandboxedCommand, type WorkspaceTrustLevel } from "./sandbox.ts";

export interface ApprovalContext {
  callId: string;
  tool: ToolName | "call_mcp_tool";
  permission: string;
  reason: string;
  command?: string;
  paths?: string[];
}

export type ApprovalHandler = (context: ApprovalContext) => Promise<boolean> | boolean;

export interface SandboxExecutionConfig {
  enabled?: boolean;
  allowNetwork?: boolean;
  /** When true, fail closed if no OS sandbox backend is available. */
  required?: boolean;
  trustLevel?: WorkspaceTrustLevel;
  /** Optional explicit override for testing backend detection. */
  platform?: NodeJS.Platform;
  hasBinary?: (path: string) => boolean;
}

export interface ToolExecutorOptions {
  workspaceRoot: string;
  workspaceId: string;
  fileTools: FileTools;
  gitManager: GitManager;
  processManager: ProcessManager;
  policy?: Partial<PermissionPolicy>;
  approval?: ApprovalHandler;
  sandbox?: boolean | SandboxExecutionConfig;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function commandFromArgs(tool: ToolName, args: Record<string, unknown>): string | undefined {
  const asString = (v: unknown): string => (typeof v === "string" ? v : "");
  if (tool === "terminal_start") {
    const list = Array.isArray(args.args) ? (args.args as string[]) : [];
    return [asString(args.command), ...list].join(" ").trim();
  }
  if (tool === "run_tests" || tool === "run_build") {
    const list = Array.isArray(args.args) ? (args.args as string[]) : [];
    return [asString(args.command), ...list].join(" ").trim() || undefined;
  }
  return undefined;
}

export class ToolExecutor {
  private currentPolicy?: Partial<PermissionPolicy>;

  constructor(private readonly options: ToolExecutorOptions) {
    this.currentPolicy = options.policy;
  }

  /** Swap the effective permission policy (e.g. switching plan/build mode). */
  setPolicy(policy?: Partial<PermissionPolicy>): void {
    this.currentPolicy = policy;
  }

  private async resolveCwd(workingDirectory: unknown): Promise<string> {
    if (typeof workingDirectory === "string" && workingDirectory.length) {
      const { resolved, inside } = await resolveWithinWorkspace(this.options.workspaceRoot, workingDirectory);
      if (!inside) {
        throw new Error(`Refusing to execute command outside workspace root: ${workingDirectory}`);
      }
      return resolved;
    }
    return this.options.workspaceRoot;
  }

  private applySandbox(command: string, args: string[]): {
    command: string;
    args: string[];
    sandboxed: boolean;
    backend: "seatbelt" | "bwrap" | "none";
    trustLevel: WorkspaceTrustLevel;
  } {
    const raw = this.options.sandbox;
    const cfg: SandboxExecutionConfig = typeof raw === "object" && raw ? raw : {};
    const trustLevel: WorkspaceTrustLevel = cfg.trustLevel ?? "untrusted";
    const required = cfg.required ?? (trustLevel === "untrusted" || trustLevel === "restricted");
    if (raw === false) {
      return { command, args, sandboxed: false, backend: "none", trustLevel: "trusted" };
    }
    const enabled = cfg.enabled ?? true;
    if (!enabled) {
      if (required) {
        throw new Error(
          `OS sandbox is required for '${trustLevel}' workspace and cannot be disabled.`,
        );
      }
      return { command, args, sandboxed: false, backend: "none", trustLevel };
    }
    const wrapped = wrapSandboxedCommand(command, args, {
      workspaceRoot: this.options.workspaceRoot,
      allowNetwork: cfg.allowNetwork ?? false,
      platform: cfg.platform,
      hasBinary: cfg.hasBinary,
    });
    if (required && !wrapped.sandboxed) {
      throw new Error(
        `Required OS sandbox unavailable on platform '${cfg.platform ?? process.platform}' for '${trustLevel}' workspace (refusing unsandboxed execution).`,
      );
    }
    return { ...wrapped, trustLevel };
  }

  async execute(call: ToolCall, context: { sessionId: string; workspaceId?: string }): Promise<ToolResult> {
    const startedAt = Date.now();
    const schema = ToolArgsSchemas[call.tool];
    if (!schema) {
      return { callId: call.id, tool: call.tool, status: "error", error: `Unknown tool: ${call.tool}`, durationMs: 0 };
    }

    const parsed = schema.safeParse(normalizeToolArguments(call.tool, call.arguments ?? {}));
    if (!parsed.success) {
      return {
        callId: call.id,
        tool: call.tool,
        status: "failed",
        error: `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
        durationMs: Date.now() - startedAt,
      };
    }
    const args = parsed.data as Record<string, unknown>;

    const permission = ToolPermissions[call.tool];
    const paths: string[] = [];
    if (typeof args.path === "string") paths.push(args.path);
    if (typeof args.workingDirectory === "string" && args.workingDirectory.length) paths.push(args.workingDirectory);
    const command = commandFromArgs(call.tool, args);

    const decision = await evaluate({
      permission: permission as never,
      workspaceRoot: this.options.workspaceRoot,
      paths,
      command,
      policy: this.currentPolicy,
    });

    if (decision.decision === "deny") {
      return {
        callId: call.id,
        tool: call.tool,
        status: "denied",
        error: decision.reason,
        data: { matchedRules: decision.matchedRules },
        durationMs: Date.now() - startedAt,
      };
    }

    if (decision.decision === "ask") {
      const approver = this.options.approval;
      const approved = approver
        ? await approver({ callId: call.id, tool: call.tool, permission, reason: decision.reason, command, paths })
        : false;
      if (!approved) {
        return {
          callId: call.id,
          tool: call.tool,
          status: "denied",
          error: `Approval required and not granted: ${decision.reason}`,
          data: { matchedRules: decision.matchedRules },
          durationMs: Date.now() - startedAt,
        };
      }
    }

    try {
      const result = await this.dispatch(call, args, context);
      return { callId: call.id, tool: call.tool, durationMs: Date.now() - startedAt, ...result };
    } catch (error) {
      return {
        callId: call.id,
        tool: call.tool,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      };
    }
  }

  private async dispatch(
    call: ToolCall,
    args: Record<string, unknown>,
    context: { sessionId: string; workspaceId?: string },
  ): Promise<Omit<ToolResult, "callId" | "tool" | "durationMs">> {
    const fileTools = this.options.fileTools;
    const processManager = this.options.processManager;

    switch (call.tool) {
      case "list_files": {
        const entries = await fileTools.listFiles({
          path: (args.path as string) ?? ".",
          recursive: Boolean(args.recursive),
          maxDepth: args.maxDepth as number | undefined,
        });
        return { status: "completed", data: entries, stdout: `${entries.length} entries` };
      }
      case "read_file": {
        const file = await fileTools.readFile({
          path: args.path as string,
          startLine: args.startLine as number | undefined,
          endLine: args.endLine as number | undefined,
        });
        return { status: "completed", data: file, stdout: file.content };
      }
      case "search_code": {
        const hits = await fileTools.searchCode({
          pattern: args.pattern as string,
          path: (args.path as string) ?? ".",
          glob: args.glob as string | undefined,
          maxResults: args.maxResults as number | undefined,
        });
        return { status: "completed", data: hits, stdout: `${hits.length} matches` };
      }
      case "write_file": {
        const result = await fileTools.writeFile({
          path: args.path as string,
          content: args.content as string,
          createDirectories: args.createDirectories as boolean | undefined,
        });
        return { status: "completed", data: result };
      }
      case "apply_patch": {
        const result = await fileTools.applyPatch({
          path: args.path as string,
          oldString: args.oldString as string,
          newString: args.newString as string,
          replaceAll: args.replaceAll as boolean | undefined,
        });
        return { status: "completed", data: result };
      }
      case "terminal_start": {
        const cwd = await this.resolveCwd(args.workingDirectory);
        let cmd = String(args.command ?? "").trim();
        let cmdArgs = Array.isArray(args.args) ? (args.args as string[]) : [];
        if (cmdArgs.length === 0 && /\s/.test(cmd)) {
          const isWin = process.platform === "win32";
          cmdArgs = isWin ? ["/c", cmd] : ["-c", cmd];
          cmd = isWin ? "cmd.exe" : "/bin/sh";
        }
        const wrapped = this.applySandbox(cmd, cmdArgs);
        const record = processManager.start(
          {
            command: wrapped.command,
            args: wrapped.args,
            cwd,
            env: (args.env as Record<string, string>) ?? undefined,
          },
          {
            sessionId: context.sessionId,
            workspaceId: context.workspaceId ?? this.options.workspaceId,
            timeoutMs: (args.timeoutMs as number) ?? 120000,
          },
        );
        return {
          status: "completed",
          data: {
            ...record,
            sandboxed: wrapped.sandboxed,
            sandboxBackend: wrapped.backend,
            trustLevel: wrapped.trustLevel,
          },
          stdout: `Started process ${record.processId}`,
        };
      }
      case "terminal_input": {
        processManager.input(args.processId as string, args.input as string);
        return { status: "completed" };
      }
      case "terminal_output": {
        const slice = processManager.output(args.processId as string, (args.sinceSequence as number) ?? 0);
        return { status: "completed", data: slice };
      }
      case "terminal_status": {
        const record = processManager.status(args.processId as string);
        return { status: "completed", data: record };
      }
      case "terminal_stop": {
        const record = processManager.stop(args.processId as string);
        return { status: "completed", data: record };
      }
      case "git_status": {
        const status = await this.options.gitManager.status(args.workingDirectory as string | undefined);
        return { status: "completed", data: status };
      }
      case "git_diff": {
        const diff = await this.options.gitManager.diff({
          workingDirectory: args.workingDirectory as string | undefined,
          staged: args.staged as boolean | undefined,
          path: args.path as string | undefined,
        });
        return { status: "completed", data: diff, stdout: diff.diff };
      }
      case "run_tests":
        return this.runToCompletion(
          "run_tests",
          args,
          processManager,
          context,
          { command: "npm", args: ["test"] },
        );
      case "run_build":
        return this.runToCompletion(
          "run_build",
          args,
          processManager,
          context,
          { command: "npm", args: ["run", "build"] },
        );
      default: {
        const exhaustive: never = call.tool;
        throw new Error(`Unhandled tool: ${String(exhaustive)}`);
      }
    }
  }

  private async runToCompletion(
    _tool: ToolName,
    args: Record<string, unknown>,
    processManager: ProcessManager,
    context: { sessionId: string; workspaceId?: string },
    defaults: { command: string; args: string[] },
  ): Promise<Omit<ToolResult, "callId" | "tool" | "durationMs">> {
    const timeoutMs = (args.timeoutMs as number) ?? 300000;
    const hasCustomCommand = typeof args.command === "string" && args.command.length > 0;
    const command = hasCustomCommand ? (args.command as string) : defaults.command;
    const argsList = Array.isArray(args.args) && (args.args as string[]).length
      ? (args.args as string[])
      : hasCustomCommand
        ? []
        : defaults.args;
    const cwd = await this.resolveCwd(args.workingDirectory);
    const wrapped = this.applySandbox(command, argsList);

    const record = processManager.start(
      { command: wrapped.command, args: wrapped.args, cwd },
      {
        sessionId: context.sessionId,
        workspaceId: context.workspaceId ?? this.options.workspaceId,
        timeoutMs,
      },
    );

    const deadline = Date.now() + timeoutMs + 5000;
    while (Date.now() < deadline) {
      await sleep(100);
      const state = processManager.status(record.processId).state;
      if (state !== "running") break;
    }

    const finalRecord = processManager.status(record.processId);
    const slice = processManager.output(record.processId, 0);
    const stdout = slice.chunks.filter((c) => c.stream === "stdout").map((c) => c.chunk).join("");
    const stderr = slice.chunks.filter((c) => c.stream !== "stdout").map((c) => c.chunk).join("");

    let status: ToolResult["status"] = "completed";
    if (finalRecord.state === "timed_out") status = "timed_out";
    else if (finalRecord.state === "stopped") status = "failed";
    else if (finalRecord.exitCode !== 0) status = "failed";

    return {
      status,
      exitCode: finalRecord.exitCode ?? undefined,
      stdout,
      stderr,
      data: {
        ...finalRecord,
        sandboxed: wrapped.sandboxed,
        sandboxBackend: wrapped.backend,
        trustLevel: wrapped.trustLevel,
      },
    };
  }
}
