export const CompatibilityCategory = {
  ToolCallAccuracy: "tool_call_accuracy",
  ArgumentValidity: "argument_validity",
  ToolResultHandling: "tool_result_handling",
  MultiStepReliability: "multi_step_reliability",
  StreamingStability: "streaming_stability",
  ContextHandling: "context_handling",
} as const;

export type CompatibilityCategory = (typeof CompatibilityCategory)[keyof typeof CompatibilityCategory];

export const CATEGORY_WEIGHTS: Record<CompatibilityCategory, number> = {
  tool_call_accuracy: 0.25,
  argument_validity: 0.2,
  tool_result_handling: 0.2,
  multi_step_reliability: 0.15,
  streaming_stability: 0.1,
  context_handling: 0.1,
};

export interface TestOutcome {
  id: string;
  name: string;
  category: CompatibilityCategory;
  passed: boolean;
  detail?: string;
  durationMs?: number;
}

export type CompatibilityLevel = "incompatible" | "chat_compatible" | "coding_compatible" | "tool_compatible" | "agent_compatible";

export type LabCapabilityKey =
  | "streaming"
  | "toolCalling"
  | "sequentialTools"
  | "structuredJson"
  | "longContext"
  | "cancellationTimeout"
  | "errorRecoveryFallback";

export interface LabCapabilityStatus {
  key: LabCapabilityKey;
  label: string;
  passed: boolean;
  passedCount: number;
  totalCount: number;
  testIds: string[];
}

export interface CompatibilityReport {
  providerId: string;
  model: string;
  outcomes: TestOutcome[];
  categoryScores: Record<CompatibilityCategory, number>;
  capabilities: Record<LabCapabilityKey, LabCapabilityStatus>;
  autonomousSuitable: boolean;
  verdict: string;
  score: number;
  level: CompatibilityLevel;
  evaluatedAt: string;
}

export function categoryPassRate(outcomes: TestOutcome[], category: CompatibilityCategory): number {
  const relevant = outcomes.filter((o) => o.category === category);
  if (relevant.length === 0) return 0;
  return relevant.filter((o) => o.passed).length / relevant.length;
}

export function scoreReport(outcomes: TestOutcome[]): {
  categoryScores: Record<CompatibilityCategory, number>;
  score: number;
  level: CompatibilityLevel;
} {
  const categoryScores = {} as Record<CompatibilityCategory, number>;
  let score = 0;
  for (const category of Object.keys(CATEGORY_WEIGHTS) as CompatibilityCategory[]) {
    const rate = categoryPassRate(outcomes, category);
    categoryScores[category] = Math.round(rate * 100);
    score += rate * CATEGORY_WEIGHTS[category];
  }
  const rounded = Math.round(score * 100 * 100) / 100;
  return { categoryScores, score: rounded, level: classify(outcomes, rounded) };
}

function classify(outcomes: TestOutcome[], score: number): CompatibilityLevel {
  const has = (id: string): boolean => outcomes.find((o) => o.id === id)?.passed ?? false;
  const passRate = (category: CompatibilityCategory): number => categoryPassRate(outcomes, category);

  if (!has("01") && !has("02")) return "incompatible";
  const chatOk = has("01") && has("02");
  if (!chatOk) return "incompatible";

  const toolOk = passRate("tool_call_accuracy") >= 0.5 && passRate("argument_validity") >= 0.5;
  const codingOk = passRate("context_handling") >= 0.5;
  const agentOk =
    score >= 70 &&
    passRate("multi_step_reliability") >= 0.5 &&
    passRate("tool_result_handling") >= 0.5 &&
    toolOk;

  if (agentOk) return "agent_compatible";
  if (toolOk) return "tool_compatible";
  if (codingOk) return "coding_compatible";
  return "chat_compatible";
}

const LAB_CAPABILITY_SPEC: { key: LabCapabilityKey; label: string; testIds: string[] }[] = [
  { key: "streaming", label: "Streaming", testIds: ["02", "14"] },
  { key: "toolCalling", label: "Tool Calling", testIds: ["03", "04", "06"] },
  { key: "sequentialTools", label: "Sequential Tools", testIds: ["05", "07", "11"] },
  { key: "structuredJson", label: "Structured JSON", testIds: ["12"] },
  { key: "longContext", label: "Long Context", testIds: ["08"] },
  { key: "cancellationTimeout", label: "Cancel & Timeout", testIds: ["10", "13"] },
  { key: "errorRecoveryFallback", label: "Error Recovery", testIds: ["09"] },
];

export function summarizeCapabilities(outcomes: TestOutcome[]): Record<LabCapabilityKey, LabCapabilityStatus> {
  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const result = {} as Record<LabCapabilityKey, LabCapabilityStatus>;
  for (const spec of LAB_CAPABILITY_SPEC) {
    const present = spec.testIds.map((id) => byId.get(id)).filter((o): o is TestOutcome => Boolean(o));
    const passedCount = present.filter((o) => o.passed).length;
    const totalCount = present.length;
    result[spec.key] = {
      key: spec.key,
      label: spec.label,
      passed: totalCount > 0 && passedCount === totalCount,
      passedCount,
      totalCount,
      testIds: spec.testIds,
    };
  }
  return result;
}

export function verdictForLevel(level: CompatibilityLevel): string {
  switch (level) {
    case "agent_compatible":
      return "Autonomous Coding Ready";
    case "tool_compatible":
      return "Tool-Assisted Only";
    case "coding_compatible":
      return "Basic Coding Only";
    case "chat_compatible":
      return "Chat Only";
    default:
      return "Not Suitable";
  }
}

export function buildReport(providerId: string, model: string, outcomes: TestOutcome[]): CompatibilityReport {
  const { categoryScores, score, level } = scoreReport(outcomes);
  return {
    providerId,
    model,
    outcomes,
    categoryScores,
    capabilities: summarizeCapabilities(outcomes),
    autonomousSuitable: level === "agent_compatible",
    verdict: verdictForLevel(level),
    score,
    level,
    evaluatedAt: new Date().toISOString(),
  };
}
