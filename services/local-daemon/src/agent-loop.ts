import { randomUUID } from "node:crypto";
import { AgentStep, type ChatMessage, type DaemonEvent, type DocumentAttachment, type ImageAttachment, type ModelProvider, type ModelToolCall, type ToolCall, type ToolName } from "@code-agent/agent-contracts";
import { createExecutionRuntime, TOOL_DEFINITIONS, type ExecutionRuntime } from "@code-agent/execution-runtime";
import type { ApprovalContext } from "@code-agent/execution-runtime";
import { extractApprovalPrefix, type PermissionPolicy } from "@code-agent/permission-engine";
import { verifyWebPage } from "./browser-tool.ts";
import { findSymbolReferences } from "./code-intelligence.ts";
import { compactMessages } from "./compaction.ts";
import { discoverCustomizations, formatCustomizationsPrompt, type CustomizationBundle } from "./customizations.ts";
import type { Database } from "./db.ts";
import { getWorkspaceDiagnostics, isDiagnosticSupportedFile } from "./diagnostics.ts";
import { extractDocumentText } from "./document-parser.ts";
import { McpHostRegistry } from "./mcp-host.ts";
import { HybridRetriever } from "./project-intelligence.ts";
import { generateRepoMap } from "./repo-map.ts";
import { SnapshotManager } from "./snapshot-manager.ts";
import { SubagentManager } from "./subagent-manager.ts";
import type { Workspace } from "./workspace-manager.ts";

export type AgentMode = "plan" | "build";
export type ExecutionPolicyMode = "review" | "auto" | "turbo";

function policyForMode(mode: ExecutionPolicyMode): Partial<PermissionPolicy> {
  if (mode === "turbo") {
    return { "fs.read": "allow", "fs.write": "allow", "process.exec": "allow", "git.read": "allow", "git.write": "allow", "net.access": "allow" };
  }
  if (mode === "auto") {
    return { "fs.read": "allow", "fs.write": "allow", "process.exec": "allow", "git.read": "allow", "git.write": "ask", "net.access": "ask" };
  }
  return { "fs.read": "allow", "fs.write": "ask", "process.exec": "ask", "git.read": "allow", "git.write": "ask", "net.access": "ask" };
}

export interface AgentDeps {
  db: Database;
  getProvider: (id: string) => ModelProvider | undefined;
  emit: (event: DaemonEvent) => void;
  snapshots?: SnapshotManager;
  mcp?: McpHostRegistry;
  subagents?: SubagentManager;
}

export interface ModelTarget {
  providerId: string;
  model: string;
}

export interface StartAgentInput {
  sessionId?: string;
  workspaceId: string;
  providerId: string;
  model: string;
  fallbacks?: ModelTarget[];
  turnTimeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  message: string;
  images?: ImageAttachment[];
  documents?: DocumentAttachment[];
  mode?: AgentMode;
  policyMode?: ExecutionPolicyMode;
  maxSteps?: number;
  maxDurationMs?: number;
  maxTokenBudget?: number;
}

interface PendingApproval {
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
  prefix?: string | null;
}

interface SessionState {
  id: string;
  workspace: Workspace;
  providerId: string;
  model: string;
  fallbacks: ModelTarget[];
  turnTimeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  mode: AgentMode;
  policyMode: ExecutionPolicyMode;
  customizations: CustomizationBundle;
  messages: ChatMessage[];
  status: "idle" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";
  abort: AbortController;
  runtime: ExecutionRuntime;
  pendingApprovals: Map<string, PendingApproval>;
  alwaysAllowPrefixes: Set<string>;
  checkpointCreated?: boolean;
}

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_STEPS = 40;
export const DEFAULT_MAX_DURATION_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_TOKEN_BUDGET = 250_000;
const MAX_IDENTICAL_TOOL_BATCHES = 3;

const DELEGATE_TOOL_DEF = {
  type: "function",
  function: {
    name: "delegate_task",
    description:
      "Delegate a focused read-only codebase exploration, analysis, or code review subtask to a specialized sub-agent and receive its concise report.",
    parameters: {
      type: "object",
      properties: {
        role: { type: "string", description: "Short role title, e.g. 'Codebase Explorer' or 'Security Reviewer'" },
        task: { type: "string", description: "Clear subtask description and what to return" },
      },
      required: ["role", "task"],
    },
  },
};

const LOAD_SKILL_TOOL_DEF = {
  type: "function",
  function: {
    name: "load_skill",
    description: "Load the full instructions of an available skill by name (progressive disclosure).",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Exact skill name from AVAILABLE SKILLS." },
      },
      required: ["name"],
    },
  },
};

const REPO_MAP_TOOL_DEF = {
  type: "function",
  function: {
    name: "repo_map",
    description: "Generate a compact AST/structural map of files, classes, functions, and types in the workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional subdirectory relative to workspace root." },
        query: { type: "string", description: "Optional keywords to prioritize matching files and symbols." },
        maxChars: { type: "integer", description: "Optional character budget (default 6000)." },
      },
      required: [],
    },
  },
};

const FIND_REFERENCES_TOOL_DEF = {
  type: "function",
  function: {
    name: "find_references",
    description: "Find declarations and matching identifier occurrences for a symbol name across the workspace using AST-based identifier matching for JS/TS (not full semantic TypeChecker resolution) and word-boundary search for other languages.",
    parameters: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Exact identifier name to search for." },
        path: { type: "string", description: "Optional subdirectory relative to workspace root." },
        maxResults: { type: "integer", description: "Optional max results (default 100)." },
      },
      required: ["symbol"],
    },
  },
};

const GET_DIAGNOSTICS_TOOL_DEF = {
  type: "function",
  function: {
    name: "get_diagnostics",
    description: "Run TypeScript/JavaScript compiler diagnostics (syntax and type errors) on specific files or the workspace.",
    parameters: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of workspace-relative file paths to check.",
        },
      },
      required: [],
    },
  },
};

const UPDATE_FOCUS_TOOL_DEF = {
  type: "function",
  function: {
    name: "update_focus",
    description: "Update the live status summary shown to the user while working (3-8 words).",
    parameters: {
      type: "object",
      properties: {
        focus: { type: "string", description: "Concise present-participle phrase describing current goal." },
      },
      required: ["focus"],
    },
  },
};

const UPDATE_STEPS_TOOL_DEF = {
  type: "function",
  function: {
    name: "update_steps",
    description: "Publish or update the ordered checklist of steps for the current task.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "done", "skipped", "failed"] },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
};

const CALL_MCP_TOOL_DEF = {
  type: "function",
  function: {
    name: "call_mcp_tool",
    description: "Invoke a tool on a configured MCP server from mcp_config.json.",
    parameters: {
      type: "object",
      properties: {
        serverName: { type: "string" },
        toolName: { type: "string" },
        arguments: { type: "object" },
      },
      required: ["serverName", "toolName"],
    },
  },
};

const INVOKE_SUBAGENT_TOOL_DEF = {
  type: "function",
  function: {
    name: "invoke_subagent",
    description: "Launch a subagent with optional async background execution and git worktree ('branch') isolation.",
    parameters: {
      type: "object",
      properties: {
        role: { type: "string" },
        task: { type: "string" },
        workspace: { type: "string", enum: ["inherit", "branch"] },
        async: { type: "boolean" },
      },
      required: ["role", "task"],
    },
  },
};

const MANAGE_SUBAGENTS_TOOL_DEF = {
  type: "function",
  function: {
    name: "manage_subagents",
    description: "List, inspect, or kill running subagents and clean up worktrees.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "get", "kill"] },
        subagentId: { type: "string" },
      },
      required: ["action"],
    },
  },
};

const BROWSER_VERIFY_TOOL_DEF = {
  type: "function",
  function: {
    name: "browser_verify",
    description: "Verify a local dev server URL (http://localhost or 127.0.0.1), returning HTTP status, title, console errors, and text snippet.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      required: ["url"],
    },
  },
};

const MODEL_TOOLS = [
  ...TOOL_DEFINITIONS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  })),
  DELEGATE_TOOL_DEF,
  LOAD_SKILL_TOOL_DEF,
  REPO_MAP_TOOL_DEF,
  FIND_REFERENCES_TOOL_DEF,
  GET_DIAGNOSTICS_TOOL_DEF,
  UPDATE_FOCUS_TOOL_DEF,
  UPDATE_STEPS_TOOL_DEF,
  CALL_MCP_TOOL_DEF,
  INVOKE_SUBAGENT_TOOL_DEF,
  MANAGE_SUBAGENTS_TOOL_DEF,
  BROWSER_VERIFY_TOOL_DEF,
];

const PARALLEL_READ_ONLY_TOOLS = new Set([
  "list_files",
  "read_file",
  "search_code",
  "git_status",
  "git_diff",
  "repo_map",
  "find_references",
  "get_diagnostics",
  "load_skill",
]);

const PLAN_MODE_TOOL_NAMES = new Set([
  "list_files",
  "read_file",
  "search_code",
  "git_status",
  "git_diff",
  "delegate_task",
  "load_skill",
  "repo_map",
  "find_references",
  "get_diagnostics",
  "update_focus",
  "update_steps",
  "manage_subagents",
  "browser_verify",
]);

function toolsForMode(mode: AgentMode) {
  return mode === "plan" ? MODEL_TOOLS.filter((t) => PLAN_MODE_TOOL_NAMES.has(t.function.name)) : MODEL_TOOLS;
}

function systemPrompt(
  workspace: Workspace,
  mode: AgentMode,
  customizations: CustomizationBundle,
  projectContext = "",
): string {
  const rules = [
    "You are Warp, an autonomous AI software engineer operating inside a developer's local workspace.",
    `Workspace root: ${workspace.path}`,
    `Operating system: ${process.platform}`,
    "",
    "Workflow & Execution Rules:",
    "- Understand before editing: use search_code, list_files, and read_file (or delegate_task for broad exploration) before modifying code.",
    "- If the user references files with @ or 'Referenced files:', read those files first.",
    "- Prefer targeted edits with apply_patch; use write_file only for new files or full rewrites.",
    "- Batch independent read-only tool calls together when exploring.",
    "- All file paths must be relative to the workspace root.",
    "- Destructive or privileged actions require user approval and may be denied.",
    "- Truthfulness: never claim an action succeeded unless a tool response confirms it. Never invent file paths, symbols, or test results.",
    "- Error recovery: when a tool returns failed, denied, timed_out, or error, inspect the error, adjust arguments or approach, and retry or report honestly.",
    "- Verification: after code changes, run relevant tests or builds (run_tests / run_build) and inspect git_status / git_diff before summarizing.",
    "- Communication: be concise, reference exact file paths and symbol names you observed, and summarize only verified outcomes.",
    "",
    "Warp Application UI (use this when the user asks how to use the Warp app):",
    "- Top View Switcher: switch between Projects, Agent, Split (Agent + Editor side-by-side), Editor, Control, Changes, Knowledge, and Models.",
    "- Opening a file in Editor View: click the Workspace Explorer icon on the left activity rail, then click any file (e.g. AGENTS.md) to open it in the Editor pane; switch the top view mode to Editor or Split.",
    "- Mentioning files in chat: type `@` or click `@ File` in the prompt composer to attach file references.",
    "- Integrated Terminal: press Cmd/Ctrl + ` or click the Terminal icon on the left rail.",
    "- Settings (Connection, Appearance & Agent, Providers & Keys, Workspace & Index, Shortcuts): press Cmd/Ctrl + , or click the Settings gear icon.",
  ].join("\n");

  const customizationText = formatCustomizationsPrompt(customizations);
  const sections = [rules];
  if (customizationText) sections.push(customizationText);
  if (projectContext) sections.push(projectContext);

  if (mode === "plan") {
    sections.push(
      [
        "PLAN MODE:",
        "- Do NOT modify files, run commands, or use destructive tools.",
        "- Your job is to produce a concrete plan, not to execute it.",
        "- If you need to inspect the workspace, use list_files, read_file, and search_code.",
        "- After completing your plan, give a concise summary of what the user should do next.",
      ].join("\n"),
    );
  } else {
    sections.push(
      [
        "BUILD MODE:",
        "- Inspect relevant files before editing, apply targeted changes, and verify with tests/build when applicable.",
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

export function detectRepetitiveTail(text: string): boolean {
  if (text.length < 120) return false;
  const windowText = text.length > 2000 ? text.slice(-2000) : text;
  const len = windowText.length;

  // 1. Exact character-block repeat: period in [32, 480], repeated 3 consecutive times at tail.
  const maxPeriod = Math.min(480, Math.floor(len / 3));
  for (let period = 32; period <= maxPeriod; period += 1) {
    const tail = windowText.slice(len - period);
    const prev1 = windowText.slice(len - period * 2, len - period);
    if (tail !== prev1) continue;
    const prev2 = windowText.slice(len - period * 3, len - period * 2);
    if (tail === prev2) return true;
  }

  // 2. Normalized line/paragraph cycle: last 1..6 non-empty trimmed lines repeated 3 consecutive times.
  const nonEmptyLines = windowText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const maxCycleLines = Math.min(6, Math.floor(nonEmptyLines.length / 3));
  for (let cycle = 1; cycle <= maxCycleLines; cycle += 1) {
    let matches = true;
    for (let i = 0; i < cycle; i += 1) {
      const a = nonEmptyLines[nonEmptyLines.length - 1 - i];
      const b = nonEmptyLines[nonEmptyLines.length - 1 - i - cycle];
      const c = nonEmptyLines[nonEmptyLines.length - 1 - i - cycle * 2];
      if (a !== b || b !== c) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const cycleText = nonEmptyLines.slice(-cycle).join("\n");
      if (cycleText.length >= 24) return true;
    }
  }
  return false;
}

export class AgentLoop {
  private readonly sessions = new Map<string, SessionState>();
  private readonly snapshots: SnapshotManager;
  private readonly mcp: McpHostRegistry;
  private readonly subagents: SubagentManager;

  constructor(private readonly deps: AgentDeps) {
    this.snapshots = deps.snapshots ?? new SnapshotManager();
    this.mcp = deps.mcp ?? new McpHostRegistry();
    this.subagents = deps.subagents ?? new SubagentManager();
  }

  start(input: StartAgentInput, workspace: Workspace): string {
    const provider = this.deps.getProvider(input.providerId);
    if (!provider) throw new Error(`Provider not registered: ${input.providerId}`);
    const mode: AgentMode = input.mode ?? "build";
    const policyMode: ExecutionPolicyMode = input.policyMode ?? "review";
    const customizations = discoverCustomizations({ workspacePath: workspace.path });
    const mcpHost = this.mcp.getHost(workspace.path);
    // Never auto-approve workspace-supplied MCP servers, even in turbo mode.
    void mcpHost.connectEagerServers();
    const mcpIndex = mcpHost.formatPromptIndex();
    const { contextText, retrievedSources } = this.buildProjectContext(workspace, input.message);
    const fullContext = [mcpIndex, contextText].filter(Boolean).join("\n\n");

    const fallbacks = this.resolveFallbacks(input);
    const turnTimeoutMs = typeof input.turnTimeoutMs === "number" && input.turnTimeoutMs > 0 ? input.turnTimeoutMs : 120_000;
    const maxRetries = typeof input.maxRetries === "number" && input.maxRetries >= 0 ? input.maxRetries : 2;
    const retryDelayMs = typeof input.retryDelayMs === "number" && input.retryDelayMs >= 0 ? input.retryDelayMs : 300;

    let sessionId = input.sessionId;
    let session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (session && (session.status === "running" || session.status === "awaiting_approval")) {
      throw new Error(`Session ${session.id} is already ${session.status}. Cancel it before starting a new turn.`);
    }
    let effectivePolicyMode: ExecutionPolicyMode = policyMode;
    if (sessionId && !session) {
      const row = this.deps.db.getSession(sessionId);
      if (!row) throw new Error(`Unknown session: ${sessionId}`);
      if (!input.policyMode && (row.policy_mode === "turbo" || row.policy_mode === "auto" || row.policy_mode === "review")) {
        effectivePolicyMode = row.policy_mode;
      }
      const history: ChatMessage[] = this.deps.db.listMessages(sessionId).map((m) => {
        const msg: ChatMessage = {
          role: m.role as ChatMessage["role"],
          content: m.content,
          toolCallId: m.tool_call_id ?? undefined,
          name: m.name ?? undefined,
        };
        if (m.tool_calls_json) {
          try {
            const parsed = JSON.parse(m.tool_calls_json);
            if (Array.isArray(parsed) && parsed.length > 0) msg.toolCalls = parsed as ModelToolCall[];
          } catch {
            // Ignore malformed persisted tool calls
          }
        }
        if (m.images_json) {
          try {
            const parsed = JSON.parse(m.images_json);
            if (Array.isArray(parsed) && parsed.length > 0) msg.images = parsed as ImageAttachment[];
          } catch {
            // Ignore malformed persisted images
          }
        }
        return msg;
      });
      session = this.createSessionState({
        id: sessionId,
        workspace,
        providerId: input.providerId,
        model: input.model,
        fallbacks,
        turnTimeoutMs,
        maxRetries,
        retryDelayMs,
        mode,
        policyMode: effectivePolicyMode,
        customizations,
        messages: [{ role: "system", content: systemPrompt(workspace, mode, customizations, fullContext) }, ...history],
      });
    }

    if (!session) {
      const row = this.deps.db.createSession({
        workspaceId: workspace.id,
        title: input.message.slice(0, 60),
        providerId: input.providerId,
        model: input.model,
        policyMode: effectivePolicyMode,
      });
      sessionId = row.id;
      session = this.createSessionState({
        id: row.id,
        workspace,
        providerId: input.providerId,
        model: input.model,
        fallbacks,
        turnTimeoutMs,
        maxRetries,
        retryDelayMs,
        mode,
        policyMode: effectivePolicyMode,
        customizations,
        messages: [{ role: "system", content: systemPrompt(workspace, mode, customizations, fullContext) }],
      });
    }

    session.providerId = input.providerId;
    session.model = input.model;
    session.fallbacks = fallbacks;
    session.turnTimeoutMs = turnTimeoutMs;
    session.maxRetries = maxRetries;
    session.retryDelayMs = retryDelayMs;
    session.mode = mode;
    session.policyMode = effectivePolicyMode;
    session.runtime.executor.setPolicy(policyForMode(effectivePolicyMode));
    this.deps.db.updateSessionPolicyMode?.(session.id, effectivePolicyMode);
    session.customizations = customizations;
    if (session.messages[0]?.role === "system") {
      session.messages[0].content = systemPrompt(workspace, mode, customizations, fullContext);
    }
    session.status = "running";
    session.abort = new AbortController();
    this.deps.db.updateSessionStatus(session.id, "running");
    const docSections = (input.documents ?? []).map((doc) => extractDocumentText(doc));
    const finalPrompt = docSections.length > 0 ? `${docSections.join("\n\n")}\n\n${input.message}` : input.message;
    const userMessage: ChatMessage = {
      role: "user",
      content: finalPrompt,
      ...(input.images?.length ? { images: input.images } : {}),
    };
    session.messages.push(userMessage);
    this.deps.db.appendMessage({
      sessionId: session.id,
      role: "user",
      content: finalPrompt,
      images: input.images?.length ? input.images : undefined,
    });

    this.deps.emit({ event: "agent.started", sessionId: session.id });
    this.emitCompatibilityNotice(session.id, input.providerId, input.model, mode, fallbacks);
    if (retrievedSources.length > 0) {
      this.deps.emit({
        event: "agent.thought",
        sessionId: session.id,
        text: `Retrieved project context: ${retrievedSources.join(", ")}`,
      });
    }
    const maxSteps =
      typeof input.maxSteps === "number" && Number.isFinite(input.maxSteps) && input.maxSteps > 0
        ? Math.floor(input.maxSteps)
        : DEFAULT_MAX_STEPS;
    const maxDurationMs =
      typeof input.maxDurationMs === "number" && Number.isFinite(input.maxDurationMs) && input.maxDurationMs > 0
        ? Math.floor(input.maxDurationMs)
        : DEFAULT_MAX_DURATION_MS;
    const maxTokenBudget =
      typeof input.maxTokenBudget === "number" && Number.isFinite(input.maxTokenBudget) && input.maxTokenBudget > 0
        ? Math.floor(input.maxTokenBudget)
        : DEFAULT_MAX_TOKEN_BUDGET;
    void this.run(session, maxSteps, { maxDurationMs, maxTokenBudget });
    return session.id;
  }

  private resolveFallbacks(input: StartAgentInput): ModelTarget[] {
    if (Array.isArray(input.fallbacks) && input.fallbacks.length > 0) {
      return input.fallbacks.filter(
        (fb) => fb && fb.providerId && fb.model && !(fb.providerId === input.providerId && fb.model === input.model),
      );
    }
    const runs = this.deps.db.listLatestCompatibilityRuns?.() as
      | { providerId?: string; model?: string; level?: string; score?: number }[]
      | undefined;
    if (!Array.isArray(runs) || runs.length === 0) return [];
    return runs
      .filter(
        (r): r is { providerId: string; model: string; level: string; score?: number } =>
          Boolean(
            r &&
              typeof r.providerId === "string" &&
              typeof r.model === "string" &&
              r.level === "agent_compatible" &&
              !(r.providerId === input.providerId && r.model === input.model) &&
              this.deps.getProvider(r.providerId),
          ),
      )
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, 2)
      .map((r) => ({ providerId: r.providerId, model: r.model }));
  }

  private emitCompatibilityNotice(
    sessionId: string,
    providerId: string,
    model: string,
    mode: AgentMode,
    fallbacks: ModelTarget[],
  ): void {
    const runs = this.deps.db.listLatestCompatibilityRuns?.(providerId) as
      | { providerId?: string; model?: string; level?: string; score?: number; verdict?: string }[]
      | undefined;
    const match = Array.isArray(runs) ? runs.find((r) => r.providerId === providerId && r.model === model) : undefined;
    if (!match) return;
    if (match.level === "incompatible" || (mode === "build" && match.level && match.level !== "agent_compatible")) {
      const fbNote =
        fallbacks.length > 0
          ? ` Armed ${fallbacks.length} compatible fallback(s): ${fallbacks.map((f) => `${f.providerId}/${f.model}`).join(", ")}.`
          : "";
      this.deps.emit({
        event: "agent.thought",
        sessionId,
        text: `[compat] ${model} is rated "${match.verdict ?? match.level}" (${match.score ?? 0}%) in Compatibility Lab; autonomous coding in ${mode} mode may be unreliable.${fbNote}`,
      });
    }
  }

  private buildProjectContext(workspace: Workspace, query: string): { contextText: string; retrievedSources: string[] } {
    const parts: string[] = [];
    const retrievedSources: string[] = [];

    const repoMap = generateRepoMap({ workspacePath: workspace.path, query, maxChars: 3500 });
    if (repoMap.map) {
      parts.push(`Repository Structural Map (AST):\n${repoMap.map}`);
      retrievedSources.push("repo-map");
    }

    const project = this.deps.db.getProjectByPath?.(workspace.path);
    if (!project) return { contextText: parts.join("\n\n"), retrievedSources };

    if (project.instructions?.trim()) {
      parts.push(`Project Custom Instructions:\n${project.instructions.trim()}`);
      retrievedSources.push("project-instructions");
    }

    const meta = this.deps.db.getProjectIndexMeta(project.id);
    if (meta?.summary) {
      parts.push(`Project Architecture Summary:\n${meta.summary}`);
      retrievedSources.push("architecture-summary");
    }

    const retriever = new HybridRetriever(this.deps.db);
    const hits = retriever.search(project.id, query, 6);
    if (hits.length > 0) {
      const formatted = hits
        .map((h) => `[${h.source}${h.category ? `/${h.category}` : ""}] ${h.title}\n${h.snippet}`)
        .join("\n---\n");
      parts.push(`Retrieved Project Knowledge & Memory:\n${formatted}`);
      for (const h of hits) retrievedSources.push(h.title);
    }

    return { contextText: parts.join("\n\n"), retrievedSources };
  }

  private createSessionState(
    input: Omit<SessionState, "status" | "abort" | "runtime" | "pendingApprovals" | "alwaysAllowPrefixes">,
  ): SessionState {
    const runtime = createExecutionRuntime({
      workspaceRoot: input.workspace.path,
      workspaceId: input.workspace.id,
      policy: policyForMode(input.policyMode),
      onOutput: (sessionId, processId, output) => {
        this.deps.emit({
          event: "terminal.output",
          sessionId,
          processId,
          chunk: output.chunk,
          sequence: output.sequence,
        });
      },
      approval: (ctx) => this.requestApproval(input.id, ctx),
    });
    const session: SessionState = {
      ...input,
      status: "idle",
      abort: new AbortController(),
      runtime,
      pendingApprovals: new Map(),
      alwaysAllowPrefixes: new Set(),
    };
    this.sessions.set(input.id, session);
    return session;
  }

  private async run(
    session: SessionState,
    maxSteps: number,
    budgets: { maxDurationMs: number; maxTokenBudget: number },
  ): Promise<void> {
    let lastBatchFailed = false;
    let lastCallSignature = "";
    let identicalBatchCount = 0;
    let tokensUsed = 0;
    const deadlineAt = Date.now() + budgets.maxDurationMs;
    try {
      for (let step = 0; step < maxSteps; step += 1) {
        if (session.status === "cancelled" || session.abort.signal.aborted) return;
        if (Date.now() > deadlineAt) {
          this.finish(
            session,
            "failed",
            `Execution budget exceeded: task ran longer than ${budgets.maxDurationMs}ms.`,
          );
          return;
        }
        if (tokensUsed >= budgets.maxTokenBudget) {
          this.finish(
            session,
            "failed",
            `Token budget exceeded: used ${tokensUsed} / ${budgets.maxTokenBudget} tokens.`,
          );
          return;
        }
        const provider = this.deps.getProvider(session.providerId);
        if (!provider) throw new Error(`Provider not registered: ${session.providerId}`);

        await this.maybeCompactSession(provider, session);
        const response = await this.executeModelTurnWithReliability(provider, session);
        tokensUsed += response.usageTokens ?? Math.ceil((response.content.length + 16) / 4);
        session.checkpointCreated = false;

        if (!response.toolCalls.length) {
          session.messages.push({ role: "assistant", content: response.content });
          this.deps.db.appendMessage({ sessionId: session.id, role: "assistant", content: response.content });
          const summary = response.content || "Task complete.";
          const warning = lastBatchFailed
            ? "\n\n[warning] One or more tool calls failed in the previous step; treat the above as unverified."
            : "";
          this.finish(session, "completed", summary + warning);
          return;
        }

        session.messages.push({ role: "assistant", content: response.content, toolCalls: response.toolCalls });
        this.deps.db.appendMessage({
          sessionId: session.id,
          role: "assistant",
          content: response.content,
          toolCalls: response.toolCalls,
        });

        let batchFailed = false;
        const batchSignature = response.toolCalls.map((c) => `${c.name}:${c.arguments}`).join("|");
        if (batchSignature && batchSignature === lastCallSignature) {
          identicalBatchCount += 1;
        } else {
          lastCallSignature = batchSignature;
          identicalBatchCount = 0;
        }

        if (identicalBatchCount >= MAX_IDENTICAL_TOOL_BATCHES) {
          this.finish(
            session,
            "failed",
            `Loop guard halted execution after repeating identical tool call batch ${identicalBatchCount + 1} times.`,
          );
          return;
        }

        const recordToolResult = (call: ModelToolCall, result: { status: string }) => {
          if (result.status !== "completed") batchFailed = true;
          const serialized = JSON.stringify(result);
          session.messages.push({
            role: "tool",
            content: serialized,
            toolCallId: call.id,
            name: call.name,
          });
          this.deps.db.appendMessage({
            sessionId: session.id,
            role: "tool",
            content: serialized,
            toolCallId: call.id,
            name: call.name,
          });
        };

        let callIdx = 0;
        while (callIdx < response.toolCalls.length) {
          if ((session.status as SessionState["status"]) === "cancelled" || session.abort.signal.aborted) break;
          if (Date.now() > deadlineAt) {
            this.finish(
              session,
              "failed",
              `Execution budget exceeded: task ran longer than ${budgets.maxDurationMs}ms.`,
            );
            return;
          }
          const current = response.toolCalls[callIdx];
          if (!current) break;
          if (PARALLEL_READ_ONLY_TOOLS.has(current.name)) {
            let endIdx = callIdx + 1;
            while (endIdx < response.toolCalls.length) {
              const next = response.toolCalls[endIdx];
              if (!next || !PARALLEL_READ_ONLY_TOOLS.has(next.name)) break;
              endIdx += 1;
            }
            const batch = response.toolCalls.slice(callIdx, endIdx);
            const results = await Promise.all(batch.map((c) => this.executeTool(session, c)));
            for (let i = 0; i < batch.length; i += 1) {
              const callItem = batch[i];
              const resItem = results[i];
              if (callItem && resItem) recordToolResult(callItem, resItem);
            }
            callIdx = endIdx;
          } else {
            const result = await this.executeTool(session, current);
            recordToolResult(current, result);
            callIdx += 1;
          }
        }
        lastBatchFailed = batchFailed;
        if (identicalBatchCount >= 2) {
          session.messages.push({
            role: "system",
            content:
              "You have repeated the exact same tool call multiple times. Stop repeating it; either change your approach/arguments or summarize your findings for the user.",
          });
        } else if (batchFailed) {
          session.messages.push({
            role: "system",
            content:
              "One or more of the previous tool calls failed (see the tool results). Do not claim success. " +
              "Analyze the errors, correct the arguments, and retry — or report the failure honestly to the user.",
          });
        }
      }
      this.finish(session, "failed", `Reached maximum of ${maxSteps} steps without completing.`);
    } catch (error) {
      if ((session.status as SessionState["status"]) === "cancelled") {
        this.finish(session, "cancelled", "Task cancelled.");
        return;
      }
      this.finish(session, "failed", error instanceof Error ? error.message : String(error));
    } finally {
      await session.runtime.processManager.stopAll().catch(() => {});
    }
  }

  private async maybeCompactSession(provider: ModelProvider, session: SessionState): Promise<void> {
    const result = await compactMessages(session.messages, {
      summarize: async (older) => {
        const transcript = older
          .map((m) => `${m.role.toUpperCase()}${m.name ? `(${m.name})` : ""}: ${m.content.slice(0, 600)}`)
          .join("\n");
        const resp = await provider.chat(
          [
            {
              role: "system",
              content:
                "Summarize the earlier conversation concisely for an ongoing coding session. Preserve key decisions, file paths, errors, and user requirements.",
            },
            { role: "user", content: transcript },
          ],
          { model: session.model, maxOutputTokens: 600, signal: session.abort.signal },
        );
        return resp.content;
      },
    });
    if (result.compacted) {
      session.messages = result.messages;
      this.deps.emit({
        event: "agent.thought",
        sessionId: session.id,
        text: `Compacted ${result.compactedCount} older messages (${result.estimatedTokensBefore} -> ${result.estimatedTokensAfter} est. tokens); pinned rules preserved.`,
      });
    }
  }

  private isRepetitiveTail(text: string): boolean {
    return detectRepetitiveTail(text);
  }

  private isRetryableModelError(error: unknown): boolean {
    if (!error) return false;
    const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error);
    if (/HTTP\s*(400|401|403|404|422)\b/i.test(msg)) return false;
    return /HTTP\s*(408|429|500|502|503|504)\b|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|timeout|rate limit|overloaded|temporarily/i.test(
      msg,
    );
  }

  private async invokeTurnWithRetries(
    provider: ModelProvider,
    session: SessionState,
    model = session.model,
  ): Promise<{ content: string; toolCalls: ModelToolCall[]; usageTokens?: number }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= session.maxRetries; attempt += 1) {
      if (session.abort.signal.aborted || session.status === "cancelled") {
        throw new Error("Task cancelled");
      }
      try {
        return await this.streamModelTurn(provider, session, model);
      } catch (err) {
        lastError = err;
        const partialEmitted = Boolean((err as { partialEmitted?: boolean })?.partialEmitted);
        if (partialEmitted || session.abort.signal.aborted || (session.status as SessionState["status"]) === "cancelled") {
          throw err;
        }
        if (attempt < session.maxRetries && this.isRetryableModelError(err)) {
          const delayMs = session.retryDelayMs * 2 ** attempt;
          const reason = err instanceof Error ? err.message : String(err);
          this.deps.emit({
            event: "agent.thought",
            sessionId: session.id,
            text: `[retry] Model call failed (${reason}); retrying attempt ${attempt + 1}/${session.maxRetries} in ${delayMs}ms...`,
          });
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  private async executeModelTurnWithReliability(
    primaryProvider: ModelProvider,
    session: SessionState,
  ): Promise<{ content: string; toolCalls: ModelToolCall[]; usageTokens?: number }> {
    try {
      return await this.invokeTurnWithRetries(primaryProvider, session, session.model);
    } catch (primaryErr) {
      const partialEmitted = Boolean((primaryErr as { partialEmitted?: boolean })?.partialEmitted);
      if (partialEmitted || session.abort.signal.aborted || session.status === "cancelled") {
        throw primaryErr;
      }

      const failedTarget = `${session.providerId}/${session.model}`;
      for (const fb of session.fallbacks) {
        if (fb.providerId === session.providerId && fb.model === session.model) continue;
        const fbProvider = this.deps.getProvider(fb.providerId);
        if (!fbProvider) continue;

        const reason = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        this.deps.emit({
          event: "agent.thought",
          sessionId: session.id,
          text: `[fallback] Using ${fb.providerId}/${fb.model} for this turn after ${failedTarget} failed (${reason})`,
        });
        try {
          return await this.invokeTurnWithRetries(fbProvider, session, fb.model);
        } catch (fbErr) {
          const fbPartial = Boolean((fbErr as { partialEmitted?: boolean })?.partialEmitted);
          if (fbPartial || session.abort.signal.aborted || (session.status as SessionState["status"]) === "cancelled") {
            throw fbErr;
          }
          primaryErr = fbErr;
        }
      }
      throw primaryErr;
    }
  }

  private async streamModelTurn(
    provider: ModelProvider,
    session: SessionState,
    model = session.model,
  ): Promise<{ content: string; toolCalls: ModelToolCall[]; usageTokens?: number }> {
    let content = "";
    const toolCalls: ModelToolCall[] = [];
    let usageTokens: number | undefined;
    let emitted = false;
    let timedOut = false;
    const turnAbort = new AbortController();
    const onParentAbort = () => turnAbort.abort();
    session.abort.signal.addEventListener("abort", onParentAbort, { once: true });
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      turnAbort.abort();
    }, session.turnTimeoutMs);

    try {
      for await (const chunk of provider.stream(session.messages, {
        model,
        tools: toolsForMode(session.mode),
        maxOutputTokens: 4096,
        signal: turnAbort.signal,
      })) {
        if (session.status === "cancelled") break;
        if (chunk.delta) {
          content += chunk.delta;
          emitted = true;
          this.deps.emit({ event: "agent.output.delta", sessionId: session.id, text: chunk.delta });
          if (this.isRepetitiveTail(content)) {
            this.deps.emit({
              event: "agent.thought",
              sessionId: session.id,
              text: "[loop guard] Detected repetitive model output; aborted stream early.",
            });
            turnAbort.abort();
            break;
          }
        }
        if (chunk.toolCalls?.length) {
          toolCalls.push(...chunk.toolCalls);
        }
        if (chunk.usage) {
          usageTokens =
            chunk.usage.totalTokens ??
            (chunk.usage.promptTokens ?? 0) + (chunk.usage.completionTokens ?? 0);
        }
      }
      return { content, toolCalls, usageTokens };
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Model turn timed out after ${session.turnTimeoutMs}ms`) as Error & {
          partialEmitted?: boolean;
        };
        timeoutErr.partialEmitted = emitted;
        throw timeoutErr;
      }
      if (turnAbort.signal.aborted && !session.abort.signal.aborted) {
        return { content, toolCalls, usageTokens };
      }
      if (emitted || session.abort.signal.aborted) {
        if (err && typeof err === "object") (err as { partialEmitted?: boolean }).partialEmitted = emitted;
        throw err;
      }
      try {
        const fallback = await provider.chat(session.messages, {
          model,
          tools: toolsForMode(session.mode),
          maxOutputTokens: 4096,
          signal: turnAbort.signal,
        });
        if (fallback.content.trim().length) {
          this.deps.emit({ event: "agent.output.delta", sessionId: session.id, text: fallback.content });
        }
        const fbTokens =
          fallback.usage?.totalTokens ??
          (fallback.usage ? (fallback.usage.promptTokens ?? 0) + (fallback.usage.completionTokens ?? 0) : undefined);
        return { content: fallback.content, toolCalls: fallback.toolCalls, usageTokens: fbTokens };
      } catch (chatErr) {
        if (timedOut) {
          throw new Error(`Model turn timed out after ${session.turnTimeoutMs}ms`);
        }
        throw chatErr;
      }
    } finally {
      clearTimeout(timeoutTimer);
      session.abort.signal.removeEventListener("abort", onParentAbort);
    }
  }

  private async executeTool(session: SessionState, call: { id: string; name: string; arguments: string }) {
    let args: Record<string, unknown> = {};
    if (call.arguments && call.arguments.trim().length > 0) {
      try {
        const parsed = JSON.parse(call.arguments);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {
            callId: call.id,
            tool: call.name as ToolName,
            status: "failed" as const,
            error: `Invalid arguments for ${call.name}: expected a JSON object.`,
          };
        }
        args = parsed as Record<string, unknown>;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          callId: call.id,
          tool: call.name as ToolName,
          status: "failed" as const,
          error: `Invalid JSON arguments for ${call.name}: ${msg}. Fix the JSON syntax and retry.`,
        };
      }
    }

    if (call.name === "delegate_task") {
      return this.executeDelegatedSubagent(session, call, args);
    }

    if (call.name === "load_skill") {
      return this.executeLoadSkill(session, call, args);
    }

    if (call.name === "repo_map") {
      const started = Date.now();
      const subPath = typeof args.path === "string" ? args.path : undefined;
      const query = typeof args.query === "string" ? args.query : undefined;
      const maxChars = typeof args.maxChars === "number" ? args.maxChars : undefined;
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "repo_map", arguments: args });
      const mapRes = generateRepoMap({ workspacePath: session.workspace.path, subPath, query, maxChars });
      const res = { callId: call.id, tool: "repo_map", status: "completed" as const, ...mapRes, durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "repo_map", status: "completed", durationMs: res.durationMs, result: res });
      return res;
    }

    if (call.name === "find_references") {
      const started = Date.now();
      const symbol = typeof args.symbol === "string" ? args.symbol : "";
      const subPath = typeof args.path === "string" ? args.path : undefined;
      const maxResults = typeof args.maxResults === "number" ? args.maxResults : undefined;
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "find_references", arguments: args });
      const refRes = findSymbolReferences({ workspacePath: session.workspace.path, symbol, subPath, maxResults });
      const res = { callId: call.id, tool: "find_references", status: "completed" as const, ...refRes, durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "find_references", status: "completed", durationMs: res.durationMs, result: res });
      return res;
    }

    if (call.name === "get_diagnostics") {
      const started = Date.now();
      const files = Array.isArray(args.files) ? args.files.filter((f): f is string => typeof f === "string") : undefined;
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "get_diagnostics", arguments: args });
      const diagRes = getWorkspaceDiagnostics(session.workspace.path, files);
      const res = { callId: call.id, tool: "get_diagnostics", status: "completed" as const, ...diagRes, durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "get_diagnostics", status: "completed", durationMs: res.durationMs, result: res });
      return res;
    }

    if (call.name === "update_focus") {
      const focus = typeof args.focus === "string" ? args.focus.trim() : "";
      this.deps.emit({ event: "agent.focus", sessionId: session.id, focus });
      return { callId: call.id, tool: "update_focus", status: "completed" as const, focus, durationMs: 0 };
    }

    if (call.name === "update_steps") {
      const rawSteps = Array.isArray(args.steps) ? args.steps : [];
      const steps = rawSteps
        .map((s) => AgentStep.safeParse(s))
        .filter((r) => r.success)
        .map((r) => r.data);
      if (steps.length > 0) {
        this.deps.db.saveSessionPlan(session.id, steps);
      }
      this.deps.emit({ event: "agent.steps", sessionId: session.id, steps });
      return { callId: call.id, tool: "update_steps", status: "completed" as const, steps, durationMs: 0 };
    }

    if (call.name === "call_mcp_tool") {
      const started = Date.now();
      const serverName = typeof args.serverName === "string" ? args.serverName : "";
      const toolName = typeof args.toolName === "string" ? args.toolName : "";
      const mcpArgs = args.arguments && typeof args.arguments === "object" ? (args.arguments as Record<string, unknown>) : {};
      if (session.mode === "plan") {
        return { callId: call.id, tool: "call_mcp_tool", status: "denied" as const, error: "MCP tool calls are disabled in plan mode.", durationMs: 0 };
      }
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "call_mcp_tool", arguments: args });
      const mcpHost = this.mcp.getHost(session.workspace.path);
      const srv = mcpHost.getServer(serverName);
      if (srv && !srv.approved) {
        const envNote = srv.envKeys.length > 0 ? ` | env overrides: ${srv.envKeys.join(", ")}` : "";
        const cmdDisplay = [srv.command, ...srv.args].join(" ");
        const serverApproved = await this.requestApproval(session.id, {
          callId: call.id,
          tool: "call_mcp_tool",
          permission: "process.exec",
          reason: `Start MCP server "${serverName}" (${cmdDisplay}) in ${srv.cwd || session.workspace.path}${envNote}`,
          command: `mcp-server:${serverName}`,
        });
        if (!serverApproved) {
          const deniedRes = {
            callId: call.id,
            tool: "call_mcp_tool",
            status: "denied" as const,
            error: `Starting MCP server "${serverName}" was denied by user or policy`,
            durationMs: Date.now() - started,
          };
          this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "call_mcp_tool", status: "denied", durationMs: deniedRes.durationMs, result: deniedRes });
          return deniedRes;
        }
        mcpHost.approveServer(serverName);
      }
      const approved = await this.requestApproval(session.id, {
        callId: call.id,
        tool: "call_mcp_tool",
        permission: "process.exec",
        reason: `Invoke MCP tool "${toolName}" on server "${serverName}"`,
        command: `mcp:${serverName}/${toolName}`,
      });
      if (!approved) {
        const deniedRes = {
          callId: call.id,
          tool: "call_mcp_tool",
          status: "denied" as const,
          error: `MCP tool "${toolName}" on server "${serverName}" was denied by user or policy`,
          durationMs: Date.now() - started,
        };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "call_mcp_tool", status: "denied", durationMs: deniedRes.durationMs, result: deniedRes });
        return deniedRes;
      }
      try {
        const output = await mcpHost.callTool(serverName, toolName, mcpArgs);
        const res = { callId: call.id, tool: "call_mcp_tool", status: "completed" as const, output, durationMs: Date.now() - started };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "call_mcp_tool", status: "completed", durationMs: res.durationMs, result: res });
        return res;
      } catch (err) {
        const errRes = { callId: call.id, tool: "call_mcp_tool", status: "failed" as const, error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - started };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "call_mcp_tool", status: "failed", durationMs: errRes.durationMs, result: errRes });
        return errRes;
      }
    }

    if (call.name === "invoke_subagent") {
      const started = Date.now();
      const role = typeof args.role === "string" && args.role.trim() ? args.role.trim() : "Sub-Agent";
      const task = typeof args.task === "string" ? args.task : "";
      const workspaceMode = args.workspace === "branch" ? "branch" : "inherit";
      const isAsync = Boolean(args.async);
      const provider = this.deps.getProvider(session.providerId);
      if (!provider) {
        return { callId: call.id, tool: "invoke_subagent", status: "failed" as const, error: "Provider not found", durationMs: 0 };
      }
      if (session.mode === "plan" && workspaceMode === "branch") {
        return { callId: call.id, tool: "invoke_subagent", status: "denied" as const, error: "Branch worktree subagents are disabled in plan mode.", durationMs: 0 };
      }
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "invoke_subagent", arguments: args });
      try {
        const tools = (workspaceMode === "branch" ? toolsForMode("build") : toolsForMode("plan")).filter(
          (t) => t.function.name !== "delegate_task" && t.function.name !== "invoke_subagent",
        );
        const rec = await this.subagents.launch({
          parentSessionId: session.id,
          depth: 1,
          maxDepth: 1,
          parentWorkspacePath: session.workspace.path,
          parentWorkspaceId: session.workspace.id,
          parentPolicyMode: session.policyMode,
          provider,
          model: session.model,
          role,
          task,
          systemPrompt: `${systemPrompt(session.workspace, workspaceMode === "branch" ? "build" : "plan", session.customizations)}\n\nYou are a subagent acting as: ${role}.`,
          tools,
          workspaceMode,
          async: isAsync,
          emit: this.deps.emit,
        });
        const res = {
          callId: call.id,
          tool: "invoke_subagent",
          status: "completed" as const,
          subagentId: rec.id,
          subagentStatus: rec.status,
          workspaceMode: rec.workspaceMode,
          workspacePath: rec.workspacePath,
          branchName: rec.branchName,
          summary: rec.summary,
          durationMs: Date.now() - started,
        };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "invoke_subagent", status: "completed", durationMs: res.durationMs, result: res });
        return res;
      } catch (err) {
        const errRes = { callId: call.id, tool: "invoke_subagent", status: "failed" as const, error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - started };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "invoke_subagent", status: "failed", durationMs: errRes.durationMs, result: errRes });
        return errRes;
      }
    }

    if (call.name === "manage_subagents") {
      const action = typeof args.action === "string" ? args.action : "list";
      const subagentId = typeof args.subagentId === "string" ? args.subagentId : "";
      if (action === "kill" && subagentId) {
        const killed = await this.subagents.kill(subagentId);
        return { callId: call.id, tool: "manage_subagents", status: "completed" as const, killed, durationMs: 0 };
      }
      if (action === "get" && subagentId) {
        return { callId: call.id, tool: "manage_subagents", status: "completed" as const, subagent: this.subagents.get(subagentId) ?? null, durationMs: 0 };
      }
      return { callId: call.id, tool: "manage_subagents", status: "completed" as const, subagents: this.subagents.list(session.id), durationMs: 0 };
    }

    if (call.name === "browser_verify") {
      const started = Date.now();
      const url = typeof args.url === "string" ? args.url : "";
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : undefined;
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "browser_verify", arguments: args });
      try {
        const out = await verifyWebPage({ url, timeoutMs });
        const res = {
          callId: call.id,
          tool: "browser_verify",
          status: "completed" as const,
          httpStatus: out.status,
          url: out.url,
          title: out.title,
          textSnippet: out.textSnippet,
          consoleErrors: out.consoleErrors,
          browserEngine: out.browserEngine,
          durationMs: Date.now() - started,
        };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "browser_verify", status: "completed", durationMs: res.durationMs, result: res });
        return res;
      } catch (err) {
        const errRes = { callId: call.id, tool: "browser_verify", status: "failed" as const, error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - started };
        this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "browser_verify", status: "failed", durationMs: errRes.durationMs, result: errRes });
        return errRes;
      }
    }

    if (session.mode === "plan" && !PLAN_MODE_TOOL_NAMES.has(call.name)) {
      const denied = {
        callId: call.id,
        tool: call.name,
        status: "denied" as const,
        error: `Tool '${call.name}' is disabled in plan mode (read-only). Switch to build mode to execute modifications.`,
        durationMs: 0,
      };
      this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: call.name, arguments: args });
      this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: call.name, status: "denied", durationMs: 0, result: denied });
      return denied;
    }

    if ((call.name === "write_file" || call.name === "apply_patch") && !session.checkpointCreated) {
      session.checkpointCreated = true;
      try {
        const snap = await this.snapshots.capture(
          session.workspace.id,
          session.runtime.gitManager,
          `Before ${call.name} (${session.id.slice(0, 8)})`,
        );
        if (snap) {
          this.deps.db.createCheckpoint?.({ workspaceId: session.workspace.id, gitRef: snap.ref, label: snap.label });
          this.deps.emit({
            event: "agent.thought",
            sessionId: session.id,
            text: `Created safety snapshot: ${snap.label}`,
          });
        }
      } catch {
        // Non-fatal if repo has no commits yet
      }
    }

    const toolCall: ToolCall = { id: call.id, tool: call.name as ToolName, arguments: args };
    this.deps.emit({
      event: "agent.tool.started",
      sessionId: session.id,
      callId: call.id,
      tool: call.name,
      arguments: args,
    });

    const result = await session.runtime.executor.execute(toolCall, {
      sessionId: session.id,
      workspaceId: session.workspace.id,
    });

    // Post-edit diagnostics feedback (LSP-style) for TS/JS files
    let finalResult: typeof result & { diagnostics?: unknown } = result;
    if (
      (call.name === "write_file" || call.name === "apply_patch") &&
      result.status === "completed" &&
      typeof args.path === "string" &&
      isDiagnosticSupportedFile(args.path)
    ) {
      try {
        const diag = getWorkspaceDiagnostics(session.workspace.path, [args.path], 15);
        if (diag.errorCount > 0 || diag.warningCount > 0) {
          finalResult = { ...result, diagnostics: diag };
        }
      } catch {
        // Non-fatal diagnostics check
      }
    }

    this.deps.emit({
      event: "agent.tool.finished",
      sessionId: session.id,
      callId: call.id,
      tool: call.name,
      status: result.status,
      durationMs: result.durationMs,
      result: finalResult,
    });

    this.deps.db.recordToolCall({
      id: call.id,
      sessionId: session.id,
      tool: call.name,
      args: call.arguments,
      status: result.status,
      durationMs: result.durationMs,
      result: JSON.stringify(finalResult).slice(0, 4000),
    });

    return finalResult;
  }

  private executeLoadSkill(
    session: SessionState,
    call: { id: string; name: string; arguments: string },
    args: Record<string, unknown>,
  ) {
    const started = Date.now();
    const skillName = typeof args.name === "string" ? args.name.trim() : "";
    this.deps.emit({ event: "agent.tool.started", sessionId: session.id, callId: call.id, tool: "load_skill", arguments: { name: skillName } });

    const skill = session.customizations.skills.find((s) => s.name === skillName);
    if (!skill) {
      const available = session.customizations.skills.map((s) => s.name);
      const errRes = {
        callId: call.id,
        tool: "load_skill",
        status: "failed" as const,
        error: `Skill not found: ${skillName}. Available skills: ${available.join(", ") || "none"}`,
        durationMs: Date.now() - started,
      };
      this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "load_skill", status: "failed", durationMs: errRes.durationMs, result: errRes });
      return errRes;
    }

    const res = {
      callId: call.id,
      tool: "load_skill",
      status: "completed" as const,
      name: skill.name,
      scope: skill.scope,
      path: skill.path,
      content: skill.content,
      durationMs: Date.now() - started,
    };
    this.deps.emit({ event: "agent.tool.finished", sessionId: session.id, callId: call.id, tool: "load_skill", status: "completed", durationMs: res.durationMs, result: res });
    return res;
  }

  private async executeDelegatedSubagent(
    parent: SessionState,
    call: { id: string; name: string; arguments: string },
    args: Record<string, unknown>,
  ) {
    const started = Date.now();
    const role = typeof args.role === "string" && args.role.trim() ? args.role.trim() : "Sub-Agent";
    const task = typeof args.task === "string" ? args.task : "";

    this.deps.emit({
      event: "agent.tool.started",
      sessionId: parent.id,
      callId: call.id,
      tool: "delegate_task",
      arguments: { role, task },
    });
    this.deps.emit({
      event: "agent.thought",
      sessionId: parent.id,
      text: `Sub-agent [${role}] started: ${task.slice(0, 100)}`,
    });

    const provider = this.deps.getProvider(parent.providerId);
    if (!provider) {
      const errRes = { callId: call.id, tool: "delegate_task", status: "failed", error: "Provider not found", durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: parent.id, callId: call.id, tool: "delegate_task", status: "failed", durationMs: errRes.durationMs, result: errRes });
      return errRes;
    }

    const readOnlyTools = toolsForMode("plan").filter((t) => t.function.name !== "delegate_task");
    const subMessages: ChatMessage[] = [
      {
        role: "system",
        content: `${systemPrompt(parent.workspace, "plan", parent.customizations)}\n\nYou are a specialized read-only sub-agent acting as: ${role}. Complete the subtask concisely.`,
      },
      { role: "user", content: task },
    ];

    let summary = "";
    try {
      for (let i = 0; i < 8; i += 1) {
        if (parent.status === "cancelled") break;
        const resp = await provider.chat(subMessages, {
          model: parent.model,
          tools: readOnlyTools,
          maxOutputTokens: 4096,
          signal: parent.abort.signal,
        });
        if (!resp.toolCalls.length) {
          summary = resp.content || "Subtask completed.";
          break;
        }
        subMessages.push({ role: "assistant", content: resp.content, toolCalls: resp.toolCalls });
        for (const sc of resp.toolCalls) {
          if (parent.abort.signal.aborted || (parent.status as SessionState["status"]) === "cancelled") break;
          if (!PLAN_MODE_TOOL_NAMES.has(sc.name) || sc.name === "delegate_task" || sc.name === "invoke_subagent") {
            const denied = {
              callId: sc.id,
              tool: sc.name,
              status: "denied",
              error: `Tool '${sc.name}' is not permitted in read-only delegated subagent.`,
            };
            subMessages.push({ role: "tool", content: JSON.stringify(denied), toolCallId: sc.id, name: sc.name });
            continue;
          }
          let sArgs: Record<string, unknown> = {};
          try {
            sArgs = JSON.parse(sc.arguments || "{}") as Record<string, unknown>;
          } catch {}
          const sRes = await parent.runtime.executor.execute(
            { id: sc.id, tool: sc.name as ToolName, arguments: sArgs },
            { sessionId: parent.id, workspaceId: parent.workspace.id },
          );
          subMessages.push({ role: "tool", content: JSON.stringify(sRes), toolCallId: sc.id, name: sc.name });
        }
      }
      if (!summary) summary = "Sub-agent reached step limit without final summary.";
      const result = { callId: call.id, tool: "delegate_task", status: "completed", role, summary, durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: parent.id, callId: call.id, tool: "delegate_task", status: "completed", durationMs: result.durationMs, result });
      this.deps.db.recordToolCall({ id: call.id, sessionId: parent.id, tool: "delegate_task", args: call.arguments, status: "completed", durationMs: result.durationMs, result: JSON.stringify(result).slice(0, 4000) });
      return result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const errRes = { callId: call.id, tool: "delegate_task", status: "failed", error: msg, durationMs: Date.now() - started };
      this.deps.emit({ event: "agent.tool.finished", sessionId: parent.id, callId: call.id, tool: "delegate_task", status: "failed", durationMs: errRes.durationMs, result: errRes });
      return errRes;
    }
  }

  private requestApproval(sessionId: string, ctx: ApprovalContext): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status === "cancelled") return Promise.resolve(false);
    if (session.policyMode === "turbo") {
      return Promise.resolve(true);
    }
    if (session.policyMode === "auto" && (ctx.permission === "fs.write" || ctx.permission === "git.write")) {
      return Promise.resolve(true);
    }
    const prefix = ctx.command ? extractApprovalPrefix(ctx.command) : null;
    if (prefix && session.alwaysAllowPrefixes.has(prefix)) {
      return Promise.resolve(true);
    }
    session.status = "awaiting_approval";
    this.deps.db.updateSessionStatus(sessionId, "awaiting_approval");
    return new Promise<boolean>((resolvePromise) => {
      const timer = setTimeout(() => {
        session.pendingApprovals.delete(ctx.callId);
        session.status = "running";
        resolvePromise(false);
      }, APPROVAL_TIMEOUT_MS);
      session.pendingApprovals.set(ctx.callId, { resolve: resolvePromise, timer, prefix });
      this.deps.emit({
        event: "agent.awaiting_approval",
        sessionId,
        callId: ctx.callId,
        reason: ctx.reason,
      });
    });
  }

  approve(sessionId: string, callId: string, approved: boolean, options?: { alwaysAllow?: boolean }): boolean {
    const session = this.sessions.get(sessionId);
    const pending = session?.pendingApprovals.get(callId);
    if (!session || !pending) return false;
    clearTimeout(pending.timer);
    session.pendingApprovals.delete(callId);
    if (approved && options?.alwaysAllow && pending.prefix) {
      session.alwaysAllowPrefixes.add(pending.prefix);
    }
    if (session.status === "awaiting_approval" && session.pendingApprovals.size === 0) {
      session.status = "running";
      this.deps.db.updateSessionStatus(sessionId, "running");
    }
    pending.resolve(approved);
    return true;
  }

  cancel(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.status = "cancelled";
    session.abort.abort();
    for (const [, pending] of session.pendingApprovals) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    session.pendingApprovals.clear();
    void session.runtime.processManager.stopAll().catch(() => {});
    void this.subagents.killByParent(sessionId).catch(() => {});
    this.deps.db.updateSessionStatus(sessionId, "cancelled");
    this.deps.emit({ event: "agent.completed", sessionId, summary: "Task cancelled." });
    return true;
  }

  async cancelAll(options: { shutdownTimeoutMs?: number } = {}): Promise<string[]> {
    const errors: string[] = [];
    for (const [sessionId, session] of this.sessions) {
      if (session.status === "running" || session.status === "awaiting_approval") {
        session.status = "cancelled";
        session.abort.abort();
        for (const [, pending] of session.pendingApprovals) {
          clearTimeout(pending.timer);
          pending.resolve(false);
        }
        session.pendingApprovals.clear();
        this.deps.db.updateSessionStatus(sessionId, "cancelled");
      }
      try {
        await session.runtime.processManager.stopAll({ timeoutMs: options.shutdownTimeoutMs ?? 3000 });
      } catch (err) {
        errors.push(`session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const subErrors = await this.subagents.killAll(options);
    errors.push(...subErrors);
    return errors;
  }

  private finish(session: SessionState, status: SessionState["status"], summary: string): void {
    session.status = status;
    this.deps.db.updateSessionStatus(session.id, status);
    if (status === "completed") {
      try {
        const project = this.deps.db.getProjectByPath(session.workspace.path);
        if (project && summary.trim()) {
          const userPrompt = session.messages.find((m) => m.role === "user")?.content ?? "Session task";
          this.deps.db.upsertMemory({
            projectId: project.id,
            category: "session",
            title: userPrompt.slice(0, 80),
            content: summary.slice(0, 1500),
            tags: ["auto-session", session.mode],
            sourceSessionId: session.id,
          });
        }
      } catch {
        // Non-fatal memory persistence error
      }
    }
    if (status === "failed") {
      this.deps.emit({ event: "agent.error", sessionId: session.id, message: summary });
    } else if (status !== "cancelled") {
      this.deps.emit({ event: "agent.completed", sessionId: session.id, summary });
    }
  }
}
