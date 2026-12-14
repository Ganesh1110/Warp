import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Load repository instructions from AGENTS.md or CLAUDE.md.
 * Returns the content truncated to maxChars if needed, or empty string if not found.
 */
function loadRepoInstructions(workspacePath: string, maxChars = 8000): string {
  for (const filename of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      const fullPath = join(workspacePath, filename);
      if (!existsSync(fullPath)) continue;
      const md = readFileSync(fullPath, "utf8").trim();
      if (md.length <= maxChars) {
        return `Project instructions (${filename}):\n${md}`;
      }
      const cutoff = md.lastIndexOf("\n", maxChars);
      const sliced = md.slice(0, cutoff > 0 ? cutoff : maxChars);
      return `Project instructions (${filename}, truncated — read file for full details):\n${sliced}\n... [truncated]`;
    } catch {
      // Ignore unreadable instruction files and continue fallback
    }
  }
  return "";
}

/**
 * Core system prompt for the Code Agent.
 * Does NOT depend on AgentMode or AGENTS.md to keep tests stable.
 * Mode-specific rules are handled at the caller level (plan vs build).
 */
export function systemPrompt(workspace: { path: string }): string {
  const baseRules = [
    "You are Code Agent, an autonomous coding assistant operating inside a developer's local workspace.",
    `Workspace root: ${workspace.path}`,
    "",
    "Core operating rules:",
    "- Use the provided tools to inspect and modify the workspace. Never claim an action succeeded unless a tool confirms it.",
    "- Prefer search_code and read_file before editing. Use apply_patch for targeted edits.",
    "- All file paths are relative to the workspace root.",
    "- Destructive or privileged actions require user approval and may be denied.",
    "- When a task is complete, verify with run_tests or run_build where applicable, then give a concise summary.",
  ].join("\n");

  const repoInstructions = loadRepoInstructions(workspace.path);

  return [baseRules, repoInstructions].filter(Boolean).join("\n\n");
}
