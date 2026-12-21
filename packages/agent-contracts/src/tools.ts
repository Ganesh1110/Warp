import { z } from "zod";

export const ToolName = z.enum([
  "list_files",
  "read_file",
  "search_code",
  "write_file",
  "apply_patch",
  "terminal_start",
  "terminal_input",
  "terminal_output",
  "terminal_status",
  "terminal_stop",
  "git_status",
  "git_diff",
  "run_tests",
  "run_build",
]);

export type ToolName = z.infer<typeof ToolName>;

export const ListFilesArgs = z.object({
  path: z.string().default("."),
  recursive: z.boolean().default(false),
  maxDepth: z.number().int().min(1).max(20).default(2),
});

export const ReadFileArgs = z.object({
  path: z.string(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

export const SearchCodeArgs = z.object({
  pattern: z.string().min(1),
  path: z.string().default("."),
  glob: z.string().optional(),
  maxResults: z.number().int().min(1).max(2000).default(200),
});

export const WriteFileArgs = z.object({
  path: z.string(),
  content: z.string(),
  createDirectories: z.boolean().default(true),
});

export const ApplyPatchArgs = z.object({
  path: z.string(),
  oldString: z.string().min(1),
  newString: z.string(),
  replaceAll: z.boolean().default(false),
});

export const TerminalStartArgs = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  workingDirectory: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().min(1).max(30 * 60 * 1000).default(120000),
});

export const TerminalInputArgs = z.object({
  processId: z.string(),
  input: z.string(),
});

export const TerminalOutputArgs = z.object({
  processId: z.string(),
  sinceSequence: z.number().int().min(0).default(0),
});

export const TerminalProcessArgs = z.object({
  processId: z.string(),
});

export const GitStatusArgs = z.object({
  workingDirectory: z.string().optional(),
});

export const GitDiffArgs = z.object({
  workingDirectory: z.string().optional(),
  staged: z.boolean().default(false),
  path: z.string().optional(),
});

export const RunTestsArgs = z.object({
  workingDirectory: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  timeoutMs: z.number().int().min(1).max(30 * 60 * 1000).default(300000),
});

export const RunBuildArgs = z.object({
  workingDirectory: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  timeoutMs: z.number().int().min(1).max(30 * 60 * 1000).default(300000),
});

export const ToolArgsSchemas = {
  list_files: ListFilesArgs,
  read_file: ReadFileArgs,
  search_code: SearchCodeArgs,
  write_file: WriteFileArgs,
  apply_patch: ApplyPatchArgs,
  terminal_start: TerminalStartArgs,
  terminal_input: TerminalInputArgs,
  terminal_output: TerminalOutputArgs,
  terminal_status: TerminalProcessArgs,
  terminal_stop: TerminalProcessArgs,
  git_status: GitStatusArgs,
  git_diff: GitDiffArgs,
  run_tests: RunTestsArgs,
  run_build: RunBuildArgs,
} satisfies Record<ToolName, z.ZodType>;

export type ToolArgsMap = {
  [K in ToolName]: z.infer<(typeof ToolArgsSchemas)[K]>;
};

export interface ToolCall {
  id: string;
  tool: ToolName;
  arguments: Record<string, unknown>;
}

export type ToolResultStatus = "completed" | "failed" | "timed_out" | "denied" | "error";

export interface ToolResult {
  callId: string;
  tool: ToolName;
  status: ToolResultStatus;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  data?: unknown;
  durationMs: number;
  error?: string;
}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  parameters: Record<string, unknown>;
  requiresPermission: boolean;
}

export const ToolPermissions: Record<ToolName, string> = {
  list_files: "fs.read",
  read_file: "fs.read",
  search_code: "fs.read",
  write_file: "fs.write",
  apply_patch: "fs.write",
  terminal_start: "process.exec",
  terminal_input: "process.exec",
  terminal_output: "fs.read",
  terminal_status: "process.exec",
  terminal_stop: "process.exec",
  git_status: "git.read",
  git_diff: "git.read",
  run_tests: "process.exec",
  run_build: "process.exec",
};
