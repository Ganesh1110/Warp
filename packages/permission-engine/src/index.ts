import { resolve, relative, isAbsolute, sep, dirname, basename, join } from "node:path";
import { realpath } from "node:fs/promises";

export type Permission = "fs.read" | "fs.write" | "process.exec" | "git.read" | "git.write" | "net.access";

export type Decision = "allow" | "ask" | "deny";

export type PolicyAction = Decision | { decision: Decision; reason?: string };

export interface PermissionPolicy {
  "fs.read": PolicyAction;
  "fs.write": PolicyAction;
  "process.exec": PolicyAction;
  "git.read": PolicyAction;
  "git.write": PolicyAction;
  "net.access": PolicyAction;
}

export const DEFAULT_POLICY: PermissionPolicy = {
  "fs.read": "allow",
  "fs.write": "ask",
  "process.exec": "allow",
  "git.read": "allow",
  "git.write": "ask",
  "net.access": "ask",
};

export interface EvaluationRequest {
  permission: Permission;
  workspaceRoot: string;
  /** Filesystem paths the action would touch. */
  paths?: string[];
  /** Shell command line, when the action executes a process. */
  command?: string;
  policy?: Partial<PermissionPolicy>;
}

export interface EvaluationResult {
  decision: Decision;
  reason: string;
  matchedRules: string[];
  resolvedPaths?: string[];
}

interface CommandRule {
  name: string;
  pattern: RegExp;
  decision: Decision;
  reason: string;
}

const COMMAND_RULES: CommandRule[] = [
  { name: "secrets", pattern: /\b(cat|less|more|type)\b.*(\.env|id_rsa|\.pem|credentials|secrets?)\b/i, decision: "deny", reason: "Reading secret/credential files is denied by default." },
  { name: "destructive-rm", pattern: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i, decision: "ask", reason: "Recursive force delete requires approval." },
  { name: "destructive-del", pattern: /\b(del|erase|rmdir|rd)\s+\/s|\bRemove-Item\b.*-Recurse/i, decision: "ask", reason: "Recursive delete requires approval." },
  { name: "format", pattern: /\b(mkfs|format\s+[a-z]:)\b/i, decision: "deny", reason: "Disk formatting is denied." },
  { name: "git-hard-reset", pattern: /\bgit\s+reset\s+--hard\b/i, decision: "ask", reason: "Hard reset discards work and requires approval." },
  { name: "git-clean", pattern: /\bgit\s+clean\s+-[a-z]*[fd][a-z]*\b/i, decision: "ask", reason: "git clean deletes untracked files and requires approval." },
  { name: "install", pattern: /\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\b(pip|pip3|poetry|uv)\s+(install|add)\b|\b(apt|apt-get|brew|choco|winget)\s+(install|add)\b/i, decision: "ask", reason: "Installing dependencies requires approval." },
  { name: "privilege", pattern: /\bsudo\b|\brunas\b|\bRunAs\b/i, decision: "deny", reason: "Privilege escalation is denied." },
  { name: "curl-pipe", pattern: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh|powershell|iex)\b/i, decision: "deny", reason: "Piping remote content to a shell is denied." },
  { name: "network", pattern: /\b(curl|wget|nc|ncat|ssh|scp|ftp)\b/i, decision: "ask", reason: "Network access requires approval." },
  { name: "shutdown", pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, decision: "deny", reason: "System power commands are denied." },
];

function policyValue(action: PolicyAction): Decision {
  return typeof action === "string" ? action : action.decision;
}

function policyReason(action: PolicyAction): string | undefined {
  return typeof action === "string" ? undefined : action.reason;
}

/**
 * Resolve a path and determine whether it is contained by the workspace root.
 * Symlinks are resolved when the target exists so a link cannot escape the root.
 */
export async function resolveWithinWorkspace(
  workspaceRoot: string,
  candidate: string,
): Promise<{ resolved: string; inside: boolean }> {
  const root = await safeRealpath(resolve(workspaceRoot));
  const resolved = await safeRealpath(isAbsolute(candidate) ? candidate : resolve(root, candidate));
  const inside = resolved === root || resolved.startsWith(root.endsWith(sep) ? root : root + sep);
  return { resolved, inside };
}

async function safeRealpath(targetPath: string): Promise<string> {
  const abs = resolve(targetPath);
  try {
    return await realpath(abs);
  } catch {
    // Walk up to the nearest existing ancestor so symlinked parents are still
    // canonicalized even when the final file/dir segment does not exist yet.
    const missing: string[] = [];
    let current = abs;
    while (true) {
      const parent = dirname(current);
      if (parent === current) return abs;
      missing.unshift(basename(current));
      current = parent;
      try {
        const realParent = await realpath(current);
        return join(realParent, ...missing);
      } catch {
        // Keep walking up
      }
    }
  }
}

export function analyzeCommand(command: string): { decision: Decision; rules: string[]; reason: string }[] {
  const findings: { decision: Decision; rules: string[]; reason: string }[] = [];
  for (const rule of COMMAND_RULES) {
    if (rule.pattern.test(command)) {
      findings.push({ decision: rule.decision, rules: [rule.name], reason: rule.reason });
    }
  }
  return findings;
}

function escalate(a: Decision, b: Decision): Decision {
  const rank: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export async function evaluate(request: EvaluationRequest): Promise<EvaluationResult> {
  const policy: PermissionPolicy = { ...DEFAULT_POLICY, ...request.policy };
  const base = policy[request.permission];
  let decision = policyValue(base);
  const matchedRules: string[] = [];
  const reasons: string[] = [];
  const baseReason = policyReason(base);
  if (baseReason) reasons.push(baseReason);

  const resolvedPaths: string[] = [];
  if (request.paths?.length) {
    for (const p of request.paths) {
      const { resolved, inside } = await resolveWithinWorkspace(request.workspaceRoot, p);
      resolvedPaths.push(resolved);
      if (!inside) {
        matchedRules.push("outside-workspace");
        decision = escalate(decision, "ask");
        reasons.push(`Path "${p}" is outside the workspace and requires approval.`);
      }
    }
  }

  if (request.command) {
    for (const finding of analyzeCommand(request.command)) {
      matchedRules.push(...finding.rules);
      decision = escalate(decision, finding.decision);
      reasons.push(finding.reason);
    }
  }

  if (matchedRules.length === 0) {
    matchedRules.push(`policy:${request.permission}`);
  }

  return {
    decision,
    reason: reasons.length ? reasons.join(" ") : `Permitted by default policy for ${request.permission}.`,
    matchedRules,
    resolvedPaths: resolvedPaths.length ? resolvedPaths : undefined,
  };
}

export function relativeTo(root: string, target: string): string {
  return relative(root, target) || ".";
}

const WRAPPER_BINARIES = new Set(["env", "sudo", "timeout", "xargs", "eval", "sh", "bash", "zsh", "cmd", "powershell"]);
const UNSAFE_SHELL_CONSTRUCTS = /(\$\(|`|&&|\|\||;|\||\$\{?|\{.*,.*\})/;

/**
 * Extract a prefix-matchable approval key (e.g. `npm test`, `git status`)
 * following Antigravity's auto-approval rules. Returns `null` for shell
 * wrappers or dynamic shell constructs that must be approved exact-match only.
 */
export function extractApprovalPrefix(command: string, args: string[] = []): string | null {
  const full = [command, ...args].join(" ").trim();
  if (!full || UNSAFE_SHELL_CONSTRUCTS.test(full)) return null;

  const tokens = full.split(/\s+/).filter(Boolean);
  const bin = tokens[0]?.split("/").pop();
  if (!bin || WRAPPER_BINARIES.has(bin)) return null;

  const sub = tokens[1];
  if (sub && !sub.startsWith("-")) {
    return `${bin} ${sub}`;
  }
  return bin;
}
