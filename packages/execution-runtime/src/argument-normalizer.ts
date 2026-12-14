import type { ToolName } from "@code-agent/agent-contracts";

const BOOLEAN_FIELDS = new Set(["createDirectories", "replaceAll", "recursive", "staged"]);
const NUMBER_FIELDS = new Set(["maxDepth", "startLine", "endLine", "maxResults", "timeoutMs", "sinceSequence"]);
const ARRAY_FIELDS = new Set(["args"]);
const OBJECT_FIELDS = new Set(["env"]);

function looseParse(value: string): unknown {
  const trimmed = value.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Models sometimes emit Python-style single-quoted structures.
    try {
      return JSON.parse(trimmed.replace(/'/g, '"'));
    } catch {
      return undefined;
    }
  }
}

function toBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "1", "yes", "y"].includes(v)) return true;
    if (["false", "0", "no", "n", ""].includes(v)) return false;
  }
  return value;
}

function toNumber(value: unknown): unknown {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return value;
}

function toStringArray(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : String(v)));
  if (typeof value === "string") {
    const parsed = looseParse(value);
    if (Array.isArray(parsed)) return parsed.map((v) => (typeof v === "string" ? v : String(v)));
    if (value.trim() === "") return [];
    return value.trim().split(/\s+/);
  }
  return value;
}

function toObject(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    const parsed = looseParse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  }
  return value;
}

/**
 * Models frequently return scalar tool arguments inside strings (e.g. `"true"`,
 * `"30000"`, `"['run','test']"`). Coerce the known fields before schema
 * validation so a valid intent is not rejected on a type technicality. String
 * fields (paths, file content, commands) are never altered.
 */
export function normalizeToolArguments(_tool: ToolName, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  for (const key of Object.keys(out)) {
    const value = out[key];
    if (BOOLEAN_FIELDS.has(key)) out[key] = toBoolean(value);
    else if (NUMBER_FIELDS.has(key)) out[key] = toNumber(value);
    else if (ARRAY_FIELDS.has(key)) out[key] = toStringArray(value);
    else if (OBJECT_FIELDS.has(key)) out[key] = toObject(value);
  }
  return out;
}
