import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ChatMessage, DaemonEvent, ModelProvider, ToolName } from "@code-agent/agent-contracts";
import { createExecutionRuntime, type ExecutionRuntime, type WorkspaceTrustLevel } from "@code-agent/execution-runtime";

const execFileAsync = promisify(execFile);

export type SubagentWorkspaceMode = "inherit" | "branch";
export type SubagentStatus = "running" | "completed" | "failed" | "killed";

export const DEFAULT_MAX_SUBAGENT_DEPTH = 1;
export const DEFAULT_SUBAGENT_MAX_DURATION_MS = 5 * 60 * 1000;
export const DEFAULT_SUBAGENT_MAX_TOKEN_BUDGET = 100_000;

export interface SubagentRecord {
  id: string;
  parentSessionId: string;
  parentSubagentId?: string;
  depth: number;
  role: string;
  task: string;
  workspaceMode: SubagentWorkspaceMode;
  workspacePath: string;
  branchName?: string;
  status: SubagentStatus;
  summary?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  abort: AbortController;
}

export interface LaunchSubagentInput {
  parentSessionId: string;
  parentSubagentId?: string;
  depth?: number;
  maxDepth?: number;
  maxDurationMs?: number;
  maxTokenBudget?: number;
  parentWorkspacePath: string;
  parentWorkspaceId: string;
  parentPolicyMode?: "review" | "auto" | "turbo";
  trustLevel?: WorkspaceTrustLevel;
  provider: ModelProvider;
  model: string;
  role: string;
  task: string;
  systemPrompt: string;
  tools: { type: string; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
  workspaceMode: SubagentWorkspaceMode;
  async?: boolean;
  maxSteps?: number;
  emit: (event: DaemonEvent) => void;
}

async function createGitWorktree(repoRoot: string, id: string): Promise<{ path: string; branch: string }> {
  const baseDir = join(tmpdir(), "code-agent-worktrees");
  mkdirSync(baseDir, { recursive: true });
  const wtPath = join(baseDir, id);
  const branch = `code-agent/sub-${id.slice(0, 8)}`;
  await execFileAsync("git", ["worktree", "add", "-b", branch, wtPath, "HEAD"], { cwd: repoRoot });
  return { path: wtPath, branch };
}

async function removeGitWorktree(repoRoot: string, wtPath: string, branch?: string): Promise<void> {
  try {
    await execFileAsync("git", ["worktree", "remove", "--force", wtPath], { cwd: repoRoot });
  } catch {
    if (existsSync(wtPath)) {
      rmSync(wtPath, { recursive: true, force: true });
    }
  }
  if (branch) {
    try {
      await execFileAsync("git", ["branch", "-D", branch], { cwd: repoRoot });
    } catch {
      // Ignore if branch already deleted
    }
  }
}

export class SubagentManager {
  private readonly subagents = new Map<string, SubagentRecord>();
  private readonly repoRoots = new Map<string, string>();
  private readonly runners = new Map<string, Promise<void>>();
  private readonly runtimes = new Map<string, ExecutionRuntime>();
  private readonly killing = new Map<string, Promise<boolean>>();

  async launch(input: LaunchSubagentInput): Promise<SubagentRecord> {
    const depth = input.depth ?? 0;
    const maxDepth = input.maxDepth ?? DEFAULT_MAX_SUBAGENT_DEPTH;
    if (depth > maxDepth) {
      throw new Error(`Maximum subagent delegation depth exceeded (${depth} > ${maxDepth}).`);
    }
    const id = randomUUID();
    let workspacePath = input.parentWorkspacePath;
    let branchName: string | undefined;

    if (input.workspaceMode === "branch") {
      const wt = await createGitWorktree(input.parentWorkspacePath, id);
      workspacePath = wt.path;
      branchName = wt.branch;
      this.repoRoots.set(id, input.parentWorkspacePath);
    }

    const record: SubagentRecord = {
      id,
      parentSessionId: input.parentSessionId,
      parentSubagentId: input.parentSubagentId,
      depth,
      role: input.role,
      task: input.task,
      workspaceMode: input.workspaceMode,
      workspacePath,
      branchName,
      status: "running",
      startedAt: Date.now(),
      abort: new AbortController(),
    };
    this.subagents.set(id, record);

    input.emit({
      event: "agent.subagent.updated",
      sessionId: input.parentSessionId,
      subagentId: id,
      role: input.role,
      status: "running",
      workspaceMode: input.workspaceMode,
    });

    const runner = this.runSubagent(record, input);
    this.runners.set(id, runner);
    if (!input.async) {
      await runner;
    } else {
      void runner;
    }
    return record;
  }

  private async runSubagent(record: SubagentRecord, input: LaunchSubagentInput): Promise<void> {
    let runtime: ExecutionRuntime | null = null;
    try {
      const policyMode = input.parentPolicyMode ?? "review";
      const subagentPolicy =
        record.workspaceMode === "branch"
          ? policyMode === "turbo"
            ? { "fs.read": "allow" as const, "fs.write": "allow" as const, "process.exec": "allow" as const, "git.read": "allow" as const, "git.write": "allow" as const, "net.access": "deny" as const }
            : policyMode === "auto"
              ? { "fs.read": "allow" as const, "fs.write": "allow" as const, "process.exec": "deny" as const, "git.read": "allow" as const, "git.write": "deny" as const, "net.access": "deny" as const }
              : { "fs.read": "allow" as const, "fs.write": "deny" as const, "process.exec": "deny" as const, "git.read": "allow" as const, "git.write": "deny" as const, "net.access": "deny" as const }
          : { "fs.read": "allow" as const, "fs.write": "deny" as const, "process.exec": "deny" as const, "git.read": "allow" as const, "git.write": "deny" as const, "net.access": "deny" as const };

      const subWorkspaceId = `${input.parentWorkspaceId}:sub:${record.id.slice(0, 8)}`;
      runtime = createExecutionRuntime({
        workspaceRoot: record.workspacePath,
        workspaceId: subWorkspaceId,
        policy: subagentPolicy,
        sandbox: { trustLevel: input.trustLevel ?? "untrusted" },
      });
      this.runtimes.set(record.id, runtime);

      const messages: ChatMessage[] = [
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.task },
      ];

      const maxSteps = input.maxSteps ?? 8;
      const maxDurationMs = input.maxDurationMs ?? DEFAULT_SUBAGENT_MAX_DURATION_MS;
      const maxTokenBudget = input.maxTokenBudget ?? DEFAULT_SUBAGENT_MAX_TOKEN_BUDGET;
      const deadlineAt = Date.now() + maxDurationMs;
      const allowedToolNames = new Set(input.tools.map((t) => t.function.name));
      let tokensUsed = 0;
      let summary = "";
      for (let i = 0; i < maxSteps; i += 1) {
        if (record.abort.signal.aborted) {
          record.status = "killed";
          record.finishedAt = Date.now();
          return;
        }
        if (Date.now() > deadlineAt) {
          throw new Error(`Subagent execution duration budget exceeded (${maxDurationMs}ms).`);
        }
        if (tokensUsed >= maxTokenBudget) {
          throw new Error(`Subagent token budget exceeded (${tokensUsed}/${maxTokenBudget}).`);
        }
        const resp = await input.provider.chat(messages, {
          model: input.model,
          tools: input.tools,
          maxOutputTokens: 4096,
          signal: record.abort.signal,
        });
        tokensUsed +=
          resp.usage?.totalTokens ??
          (resp.usage ? (resp.usage.promptTokens ?? 0) + (resp.usage.completionTokens ?? 0) : Math.ceil((resp.content.length + 16) / 4));
        if (!resp.toolCalls.length) {
          summary = resp.content || "Subtask completed.";
          break;
        }
        messages.push({ role: "assistant", content: resp.content, toolCalls: resp.toolCalls });
        for (const sc of resp.toolCalls) {
          if (record.abort.signal.aborted) break;
          if (allowedToolNames.size > 0 && !allowedToolNames.has(sc.name)) {
            messages.push({
              role: "tool",
              content: JSON.stringify({
                callId: sc.id,
                tool: sc.name,
                status: "denied",
                error: `Tool '${sc.name}' is not in this subagent's allowlist.`,
              }),
              toolCallId: sc.id,
              name: sc.name,
            });
            continue;
          }
          let sArgs: Record<string, unknown> = {};
          try {
            sArgs = JSON.parse(sc.arguments || "{}") as Record<string, unknown>;
          } catch {}
          const sRes = await runtime.executor.execute(
            { id: sc.id, tool: sc.name as ToolName, arguments: sArgs },
            { sessionId: input.parentSessionId, workspaceId: subWorkspaceId },
          );
          messages.push({ role: "tool", content: JSON.stringify(sRes), toolCallId: sc.id, name: sc.name });
        }
      }

      if (!summary) summary = "Sub-agent reached step limit without final summary.";
      record.status = "completed";
      record.summary = summary;
      record.finishedAt = Date.now();

      input.emit({
        event: "agent.subagent.updated",
        sessionId: input.parentSessionId,
        subagentId: record.id,
        role: record.role,
        status: "completed",
        workspaceMode: record.workspaceMode,
        summary,
      });
    } catch (error) {
      if (record.abort.signal.aborted) {
        record.status = "killed";
      } else {
        record.status = "failed";
        record.error = error instanceof Error ? error.message : String(error);
      }
      record.finishedAt = Date.now();
      input.emit({
        event: "agent.subagent.updated",
        sessionId: input.parentSessionId,
        subagentId: record.id,
        role: record.role,
        status: record.status,
        workspaceMode: record.workspaceMode,
        summary: record.error,
      });
    } finally {
      try {
        await runtime?.processManager.stopAll();
      } catch {
        // Process shutdown errors are surfaced by kill() directly
      }
      this.runtimes.delete(record.id);
      this.runners.delete(record.id);
    }
  }

  list(parentSessionId?: string): Omit<SubagentRecord, "abort">[] {
    const out: Omit<SubagentRecord, "abort">[] = [];
    for (const s of this.subagents.values()) {
      if (parentSessionId && s.parentSessionId !== parentSessionId) continue;
      const { abort: _abort, ...rest } = s;
      out.push(rest);
    }
    return out;
  }

  get(subagentId: string): Omit<SubagentRecord, "abort"> | undefined {
    const s = this.subagents.get(subagentId);
    if (!s) return undefined;
    const { abort: _abort, ...rest } = s;
    return rest;
  }

  async kill(subagentId: string, options: { shutdownTimeoutMs?: number } = {}): Promise<boolean> {
    const existing = this.killing.get(subagentId);
    if (existing) return existing;

    const s = this.subagents.get(subagentId);
    if (!s) return false;

    const task = (async (): Promise<boolean> => {
      s.abort.abort();
      s.status = "killed";
      s.finishedAt = s.finishedAt ?? Date.now();

      // Recursively cancel any child subagents before tearing down parent worktree.
      const children = [...this.subagents.values()].filter(
        (c) => c.parentSubagentId === subagentId && c.status === "running",
      );
      for (const child of children) {
        await this.kill(child.id, options);
      }

      const timeoutMs = options.shutdownTimeoutMs ?? 3000;
      const rt = this.runtimes.get(subagentId);
      if (rt) {
        await rt.processManager.stopAll({ timeoutMs });
      }

      const runner = this.runners.get(subagentId);
      if (runner) {
        let timer: NodeJS.Timeout | undefined;
        const completed = await Promise.race([
          runner.then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
            timer.unref?.();
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (!completed) {
          throw new Error(`Subagent ${subagentId} runner did not finish within ${timeoutMs}ms`);
        }
      }

      const repoRoot = this.repoRoots.get(subagentId);
      if (repoRoot && s.workspaceMode === "branch") {
        await removeGitWorktree(repoRoot, s.workspacePath, s.branchName);
        this.repoRoots.delete(subagentId);
      }
      return true;
    })();

    this.killing.set(subagentId, task);
    try {
      return await task;
    } finally {
      this.killing.delete(subagentId);
    }
  }

  async killByParent(parentSessionId: string, options: { shutdownTimeoutMs?: number } = {}): Promise<string[]> {
    const errors: string[] = [];
    const targets = [...this.subagents.values()].filter(
      (s) => s.parentSessionId === parentSessionId && s.status === "running",
    );
    for (const target of targets) {
      try {
        await this.kill(target.id, options);
      } catch (err) {
        errors.push(`subagent ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return errors;
  }

  async killAll(options: { shutdownTimeoutMs?: number } = {}): Promise<string[]> {
    const errors: string[] = [];
    const targets = [...this.subagents.values()].filter((s) => s.status === "running");
    for (const target of targets) {
      try {
        await this.kill(target.id, options);
      } catch (err) {
        errors.push(`subagent ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return errors;
  }
}
