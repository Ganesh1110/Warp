export * from "./pty.ts";
export * from "./process-manager.ts";
export * from "./file-tools.ts";
export * from "./git-manager.ts";
export * from "./tool-registry.ts";
export * from "./argument-normalizer.ts";
export * from "./tool-executor.ts";
export * from "./sandbox.ts";

import { createDefaultPtySpawner } from "./pty.ts";
import { FileTools } from "./file-tools.ts";
import { GitManager } from "./git-manager.ts";
import { ProcessManager } from "./process-manager.ts";
import { ToolExecutor } from "./tool-executor.ts";
import type { ApprovalHandler } from "./tool-executor.ts";
import type { PermissionPolicy } from "@code-agent/permission-engine";

export interface ExecutionRuntimeOptions {
  workspaceRoot: string;
  workspaceId: string;
  policy?: Partial<PermissionPolicy>;
  approval?: ApprovalHandler;
  sandbox?: boolean | import("./tool-executor.ts").SandboxExecutionConfig;
  onOutput?: (sessionId: string, processId: string, output: import("./pty.ts").PtyOutput) => void;
}

export interface ExecutionRuntime {
  fileTools: FileTools;
  gitManager: GitManager;
  processManager: ProcessManager;
  executor: ToolExecutor;
}

export function createExecutionRuntime(options: ExecutionRuntimeOptions): ExecutionRuntime {
  const fileTools = new FileTools(options.workspaceRoot);
  const gitManager = new GitManager(options.workspaceRoot);
  const processManager = new ProcessManager({
    spawner: createDefaultPtySpawner(),
    onOutput: options.onOutput,
  });
  const executor = new ToolExecutor({
    workspaceRoot: options.workspaceRoot,
    workspaceId: options.workspaceId,
    fileTools,
    gitManager,
    processManager,
    policy: options.policy,
    approval: options.approval,
    sandbox: options.sandbox,
  });
  return { fileTools, gitManager, processManager, executor };
}
