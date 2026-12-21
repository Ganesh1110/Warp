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
  missingTestIds: string[];
  failedTestIds: string[];
}

export interface CompatibilityReport {
  providerId: string;
  model: string;
  outcomes: TestOutcome[];
  categoryScores: Record<CompatibilityCategory, number>;
  capabilities: Record<LabCapabilityKey, LabCapabilityStatus>;
  autonomousSuitable: boolean;
  blockingReasons: string[];
  verdict: string;
  score: number;
  level: CompatibilityLevel;
  evaluatedAt: string;
}

export const MANDATORY_AUTONOMOUS_CAPABILITIES: readonly LabCapabilityKey[] = [
  "streaming",
  "toolCalling",
  "sequentialTools",
  "structuredJson",
  "longContext",
  "cancellationTimeout",
  "errorRecoveryFallback",
];

export function categoryPassRate(outcomes: TestOutcome[], category: CompatibilityCategory): number {
  const relevant = outcomes.filter((o) => o.category === category);
  if (relevant.length === 0) return 0;
  return relevant.filter((o) => o.passed).length / relevant.length;
}

export function getAutonomousBlockingReasons(
  outcomes: TestOutcome[],
  capabilities: Record<LabCapabilityKey, LabCapabilityStatus> = summarizeCapabilities(outcomes),
): string[] {
  const reasons: string[] = [];
  if (outcomes.length === 0) {
    return ["No compatibility tests have been executed."];
  }
  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const chat = byId.get("01");
  if (!chat) reasons.push("Missing mandatory test 01 (Basic completion).");
  else if (!chat.passed) reasons.push("Failed mandatory test 01 (Basic completion).");

  for (const key of MANDATORY_AUTONOMOUS_CAPABILITIES) {
    const cap = capabilities[key];
    if (!cap.passed) {
      const parts: string[] = [];
      if (cap.failedTestIds.length > 0) parts.push(`failed: ${cap.failedTestIds.join(", ")}`);
      if (cap.missingTestIds.length > 0) parts.push(`missing: ${cap.missingTestIds.join(", ")}`);
      reasons.push(`${cap.label} (${parts.join("; ")})`);
    }
  }
  return reasons;
}

export function scoreReport(outcomes: TestOutcome[]): {
  categoryScores: Record<CompatibilityCategory, number>;
  score: number;
  level: CompatibilityLevel;
  blockingReasons: string[];
} {
  const categoryScores = {} as Record<CompatibilityCategory, number>;
  let score = 0;
  for (const category of Object.keys(CATEGORY_WEIGHTS) as CompatibilityCategory[]) {
    const rate = categoryPassRate(outcomes, category);
    categoryScores[category] = Math.round(rate * 100);
    score += rate * CATEGORY_WEIGHTS[category];
  }
  const rounded = Math.round(score * 100 * 100) / 100;
  const capabilities = summarizeCapabilities(outcomes);
  const blockingReasons = getAutonomousBlockingReasons(outcomes, capabilities);
  return { categoryScores, score: rounded, level: classify(outcomes, rounded, blockingReasons), blockingReasons };
}

function classify(
  outcomes: TestOutcome[],
  score: number,
  blockingReasons: string[],
): CompatibilityLevel {
  const has = (id: string): boolean => outcomes.find((o) => o.id === id)?.passed ?? false;
  const passRate = (category: CompatibilityCategory): number => categoryPassRate(outcomes, category);

  if (!has("01") || !has("02")) return "incompatible";

  const toolOk = passRate("tool_call_accuracy") >= 0.5 && passRate("argument_validity") >= 0.5;
  const codingOk = passRate("context_handling") >= 0.5;

  // A high weighted score MUST NEVER override a failed or missing mandatory capability.
  const agentOk = score >= 70 && blockingReasons.length === 0 && toolOk;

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
    const missingTestIds: string[] = [];
    const failedTestIds: string[] = [];
    let passedCount = 0;
    for (const id of spec.testIds) {
      const outcome = byId.get(id);
      if (!outcome) {
        missingTestIds.push(id);
      } else if (outcome.passed) {
        passedCount += 1;
      } else {
        failedTestIds.push(id);
      }
    }
    const totalCount = spec.testIds.length;
    result[spec.key] = {
      key: spec.key,
      label: spec.label,
      passed: missingTestIds.length === 0 && failedTestIds.length === 0 && passedCount === totalCount,
      passedCount,
      totalCount,
      testIds: spec.testIds,
      missingTestIds,
      failedTestIds,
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
  const capabilities = summarizeCapabilities(outcomes);
  const { categoryScores, score, level, blockingReasons } = scoreReport(outcomes);
  return {
    providerId,
    model,
    outcomes,
    categoryScores,
    capabilities,
    autonomousSuitable: level === "agent_compatible",
    blockingReasons,
    verdict: verdictForLevel(level),
    score,
    level,
    evaluatedAt: new Date().toISOString(),
  };
}
