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

export interface CompatibilityReport {
  providerId: string;
  model: string;
  outcomes: TestOutcome[];
  categoryScores: Record<CompatibilityCategory, number>;
  score: number;
  level: CompatibilityLevel;
  evaluatedAt: string;
}

export type CompatibilityLevel = "incompatible" | "chat_compatible" | "coding_compatible" | "tool_compatible" | "agent_compatible";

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

export function buildReport(providerId: string, model: string, outcomes: TestOutcome[]): CompatibilityReport {
  const { categoryScores, score, level } = scoreReport(outcomes);
  return {
    providerId,
    model,
    outcomes,
    categoryScores,
    score,
    level,
    evaluatedAt: new Date().toISOString(),
  };
}
