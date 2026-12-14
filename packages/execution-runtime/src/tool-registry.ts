import type { ToolDefinition, ToolName } from "@code-agent/agent-contracts";

const obj = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_files",
    description: "List files and directories within the workspace.",
    parameters: obj(
      {
        path: { type: "string", description: "Directory path relative to workspace root." },
        recursive: { type: "boolean", description: "Recurse into subdirectories." },
        maxDepth: { type: "integer", minimum: 1, maximum: 20 },
      },
      [],
    ),
    requiresPermission: false,
  },
  {
    name: "read_file",
    description: "Read the contents of a file in the workspace, optionally a line range.",
    parameters: obj(
      {
        path: { type: "string" },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
      },
      ["path"],
    ),
    requiresPermission: false,
  },
  {
    name: "search_code",
    description: "Search the workspace using ripgrep. Returns matching lines with file paths.",
    parameters: obj(
      {
        pattern: { type: "string" },
        path: { type: "string" },
        glob: { type: "string" },
        maxResults: { type: "integer", minimum: 1, maximum: 2000 },
      },
      ["pattern"],
    ),
    requiresPermission: false,
  },
  {
    name: "write_file",
    description: "Create or replace a file with the given content.",
    parameters: obj(
      {
        path: { type: "string" },
        content: { type: "string" },
        createDirectories: { type: "boolean" },
      },
      ["path", "content"],
    ),
    requiresPermission: true,
  },
  {
    name: "apply_patch",
    description: "Apply a targeted string replacement to an existing file.",
    parameters: obj(
      {
        path: { type: "string" },
        oldString: { type: "string" },
        newString: { type: "string" },
        replaceAll: { type: "boolean" },
      },
      ["path", "oldString", "newString"],
    ),
    requiresPermission: true,
  },
  {
    name: "terminal_start",
    description: "Start a long-lived command in a terminal session and return a process id.",
    parameters: obj(
      {
        command: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        workingDirectory: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 1, maximum: 1800000 },
      },
      ["command"],
    ),
    requiresPermission: true,
  },
  {
    name: "terminal_input",
    description: "Send standard input to a running terminal process.",
    parameters: obj({ processId: { type: "string" }, input: { type: "string" } }, ["processId", "input"]),
    requiresPermission: true,
  },
  {
    name: "terminal_output",
    description: "Read buffered output from a terminal process since a sequence number.",
    parameters: obj({ processId: { type: "string" }, sinceSequence: { type: "integer", minimum: 0 } }, ["processId"]),
    requiresPermission: false,
  },
  {
    name: "terminal_status",
    description: "Check the state and exit code of a terminal process.",
    parameters: obj({ processId: { type: "string" } }, ["processId"]),
    requiresPermission: true,
  },
  {
    name: "terminal_stop",
    description: "Stop a running terminal process.",
    parameters: obj({ processId: { type: "string" } }, ["processId"]),
    requiresPermission: true,
  },
  {
    name: "git_status",
    description: "Show the git working tree status.",
    parameters: obj({ workingDirectory: { type: "string" } }, []),
    requiresPermission: false,
  },
  {
    name: "git_diff",
    description: "Show git diff of the working tree or staged changes.",
    parameters: obj({ workingDirectory: { type: "string" }, staged: { type: "boolean" }, path: { type: "string" } }, []),
    requiresPermission: false,
  },
  {
    name: "run_tests",
    description: "Run the project test suite and return the result when it finishes.",
    parameters: obj(
      {
        workingDirectory: { type: "string" },
        command: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 1, maximum: 1800000 },
      },
      [],
    ),
    requiresPermission: true,
  },
  {
    name: "run_build",
    description: "Run the project build and return the result when it finishes.",
    parameters: obj(
      {
        workingDirectory: { type: "string" },
        command: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 1, maximum: 1800000 },
      },
      [],
    ),
    requiresPermission: true,
  },
];

export const TOOL_DEFINITION_MAP: Record<ToolName, ToolDefinition> = Object.fromEntries(
  TOOL_DEFINITIONS.map((d) => [d.name, d]),
) as Record<ToolName, ToolDefinition>;
