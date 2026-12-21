import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

export type RuleTrigger = "always_on" | "model_decision" | "manual";

export interface DiscoveredRule {
  name: string;
  path: string;
  realPath: string;
  scope: "workspace" | "global";
  trigger: RuleTrigger;
  description?: string;
  content: string;
}

export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  realPath: string;
  scope: "workspace" | "global";
  content: string;
}

export interface CustomizationBundle {
  alwaysOnRules: DiscoveredRule[];
  modelDecisionRules: DiscoveredRule[];
  skills: DiscoveredSkill[];
}

export interface DiscoveryOptions {
  workspacePath: string;
  globalConfigDir?: string;
  includeGlobal?: boolean;
  maxRuleChars?: number;
}

const DEFAULT_MAX_RULE_CHARS = 6000;

/**
 * Parse simple YAML frontmatter (`--- ... ---`) without external dependencies.
 */
export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const metaBlock = match[1] ?? "";
  const body = match[2] ?? "";
  const meta: Record<string, string> = {};
  let currentKey: string | null = null;
  let multiline = false;

  for (const line of metaBlock.split(/\r?\n/)) {
    if (multiline && currentKey && (/^\s+/.test(line) || line.trim() === "")) {
      meta[currentKey] = `${meta[currentKey] ?? ""} ${line.trim()}`.trim();
      continue;
    }
    multiline = false;
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv || !kv[1]) continue;
    currentKey = kv[1].trim();
    const val = (kv[2] ?? "").trim();
    if (val === ">-" || val === ">" || val === "|" || val === "|-") {
      meta[currentKey] = "";
      multiline = true;
    } else {
      meta[currentKey] = val.replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body };
}

function safeRealPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

/**
 * Walk upward from `workspacePath` to the `.git` repository root (inclusive).
 * If no `.git` directory is found, returns `[resolve(workspacePath)]`.
 */
export function collectAncestorDirs(workspacePath: string): string[] {
  const start = resolve(workspacePath);
  const dirs: string[] = [];
  let current = start;
  while (true) {
    dirs.push(current);
    if (existsSync(join(current, ".git"))) break;
    const parent = dirname(current);
    if (parent === current) {
      // No .git found up to filesystem root; keep only workspacePath itself.
      return [start];
    }
    current = parent;
  }
  // Return root-to-leaf order so closer directories appear later (higher specificity).
  return dirs.reverse();
}

function isWithinDir(candidateReal: string, allowedRootReal: string): boolean {
  const rootPrefix = allowedRootReal.endsWith(sep) ? allowedRootReal : `${allowedRootReal}${sep}`;
  return candidateReal === allowedRootReal || candidateReal.startsWith(rootPrefix);
}

function readRuleFile(
  filePath: string,
  name: string,
  scope: "workspace" | "global",
  defaultTrigger: RuleTrigger,
  maxChars: number,
  seenRealPaths: Set<string>,
  allowedRootReal?: string,
): DiscoveredRule | null {
  if (!existsSync(filePath)) return null;
  const realPath = safeRealPath(filePath);
  if (allowedRootReal && !isWithinDir(realPath, allowedRootReal)) return null;
  if (seenRealPaths.has(realPath)) return null;
  seenRealPaths.add(realPath);

  try {
    const raw = readFileSync(filePath, "utf8");
    const { meta, body } = parseFrontmatter(raw);
    const triggerRaw = (meta.trigger ?? "").toLowerCase();
    const trigger: RuleTrigger =
      triggerRaw === "model_decision" || triggerRaw === "manual" || triggerRaw === "always_on"
        ? triggerRaw
        : defaultTrigger;
    const trimmed = body.trim();
    if (!trimmed) return null;
    const content = trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}...` : trimmed;
    return {
      name: meta.name?.trim() || name,
      path: filePath,
      realPath,
      scope,
      trigger,
      description: meta.description?.trim() || undefined,
      content,
    };
  } catch {
    return null;
  }
}

function discoverRulesInDir(
  dir: string,
  scope: "workspace" | "global",
  maxChars: number,
  seenRealPaths: Set<string>,
  allowedRootReal?: string,
): DiscoveredRule[] {
  const found: DiscoveredRule[] = [];
  for (const filename of ["GEMINI.md", "AGENTS.md", "CLAUDE.md"]) {
    const rule = readRuleFile(join(dir, filename), filename, scope, "always_on", maxChars, seenRealPaths, allowedRootReal);
    if (rule) found.push(rule);
  }
  for (const sub of [".agents/rules", ".agent/rules", "rules"]) {
    // Only check bare `rules/` inside globalConfigDir, not arbitrary workspace roots.
    if (sub === "rules" && scope === "workspace") continue;
    const rulesDir = join(dir, sub);
    if (!existsSync(rulesDir)) continue;
    try {
      const entries = readdirSync(rulesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        const rule = readRuleFile(
          join(rulesDir, entry.name),
          basename(entry.name, ".md"),
          scope,
          "always_on",
          maxChars,
          seenRealPaths,
          allowedRootReal,
        );
        if (rule) found.push(rule);
      }
    } catch {
      // Ignore unreadable directories
    }
  }
  return found;
}

function discoverSkillsInDir(
  skillsRoot: string,
  scope: "workspace" | "global",
  skillsByName: Map<string, DiscoveredSkill>,
  allowedRootReal?: string,
): void {
  if (!existsSync(skillsRoot)) return;
  try {
    const entries = readdirSync(skillsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = join(skillsRoot, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      const realPath = safeRealPath(skillFile);
      if (allowedRootReal && !isWithinDir(realPath, allowedRootReal)) continue;
      try {
        const raw = readFileSync(skillFile, "utf8");
        const { meta, body } = parseFrontmatter(raw);
        const name = meta.name?.trim() || entry.name;
        const description = meta.description?.trim() || "No description provided.";
        const content = body.trim();
        if (!content) continue;
        // Higher-precedence scope (workspace) overwrites lower-precedence (global)
        skillsByName.set(name, {
          name,
          description,
          path: skillFile,
          realPath,
          scope,
          content,
        });
      } catch {
        // Ignore unreadable skill file
      }
    }
  } catch {
    // Ignore unreadable skills directory
  }
}

/**
 * Discover Antigravity-standard rules and skills hierarchically:
 * 1. Global `~/.gemini/config/` (lowest precedence)
 * 2. Ancestor directories from `.git` root down to `workspacePath` (highest precedence)
 */
export function discoverCustomizations(options: DiscoveryOptions): CustomizationBundle {
  const maxChars = options.maxRuleChars ?? DEFAULT_MAX_RULE_CHARS;
  const includeGlobal = options.includeGlobal ?? true;
  const globalDir = options.globalConfigDir ?? join(homedir(), ".gemini", "config");

  const seenRulePaths = new Set<string>();
  const allRules: DiscoveredRule[] = [];
  const skillsByName = new Map<string, DiscoveredSkill>();

  if (includeGlobal && existsSync(globalDir)) {
    allRules.push(...discoverRulesInDir(globalDir, "global", maxChars, seenRulePaths));
    discoverSkillsInDir(join(globalDir, "skills"), "global", skillsByName);
  }

  const ancestorDirs = collectAncestorDirs(options.workspacePath);
  const repoRootReal = ancestorDirs[0] ? safeRealPath(ancestorDirs[0]) : safeRealPath(options.workspacePath);
  for (const dir of ancestorDirs) {
    allRules.push(...discoverRulesInDir(dir, "workspace", maxChars, seenRulePaths, repoRootReal));
    for (const sub of [".agents/skills", ".agent/skills"]) {
      discoverSkillsInDir(join(dir, sub), "workspace", skillsByName, repoRootReal);
    }
  }

  return {
    alwaysOnRules: allRules.filter((r) => r.trigger === "always_on"),
    modelDecisionRules: allRules.filter((r) => r.trigger === "model_decision"),
    skills: Array.from(skillsByName.values()),
  };
}

/**
 * Format discovered rules and progressive-disclosure skill index for the system prompt.
 */
export function formatCustomizationsPrompt(bundle: CustomizationBundle): string {
  const sections: string[] = [];

  if (bundle.alwaysOnRules.length > 0) {
    const ruleBlocks = bundle.alwaysOnRules.map((r) => `### Rule: ${r.name} (${r.scope})\n${r.content}`);
    sections.push(`PINNED PROJECT & GLOBAL RULES:\n${ruleBlocks.join("\n\n")}`);
  }

  if (bundle.modelDecisionRules.length > 0) {
    const list = bundle.modelDecisionRules
      .map((r) => `- ${r.name}: ${r.description ?? "Contextual rule"} (${r.path})`)
      .join("\n");
    sections.push(`CONTEXTUAL RULES (read with read_file if relevant):\n${list}`);
  }

  if (bundle.skills.length > 0) {
    const skillList = bundle.skills.map((s) => `- ${s.name}: ${s.description}`).join("\n");
    sections.push(
      `AVAILABLE SKILLS (progressive disclosure — call load_skill(name) before following a skill):\n${skillList}`,
    );
  }

  return sections.join("\n\n");
}
