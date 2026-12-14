import { describe, it, expect } from "vitest";
import { buildReport, scoreReport, type TestOutcome } from "../src/scoring.ts";

function outcome(id: string, category: TestOutcome["category"], passed: boolean): TestOutcome {
  return { id, name: `test ${id}`, category, passed };
}

const ALL_PASS: TestOutcome[] = [
  outcome("01", "context_handling", true),
  outcome("02", "streaming_stability", true),
  outcome("03", "tool_call_accuracy", true),
  outcome("04", "argument_validity", true),
  outcome("05", "tool_call_accuracy", true),
  outcome("06", "tool_result_handling", true),
  outcome("07", "multi_step_reliability", true),
  outcome("08", "context_handling", true),
  outcome("09", "tool_result_handling", true),
  outcome("10", "streaming_stability", true),
  outcome("11", "multi_step_reliability", true),
  outcome("12", "argument_validity", true),
];

describe("compatibility scoring", () => {
  it("scores a fully passing model at 100 and agent level", () => {
    const { score, level } = scoreReport(ALL_PASS);
    expect(score).toBe(100);
    expect(level).toBe("agent_compatible");
  });

  it("marks a no-streaming model as incompatible", () => {
    const outcomes = ALL_PASS.map((o) => (o.id === "01" || o.id === "02" ? { ...o, passed: false } : o));
    const { level, score } = scoreReport(outcomes);
    expect(level).toBe("incompatible");
    expect(score).toBeLessThan(100);
  });

  it("downgrades to chat when tools fail", () => {
    const outcomes = ALL_PASS.map((o) =>
      o.category === "tool_call_accuracy" || o.category === "argument_validity" ? { ...o, passed: false } : o,
    );
    const { level } = scoreReport(outcomes);
    expect(["chat_compatible", "coding_compatible"]).toContain(level);
  });

  it("builds a report with category scores", () => {
    const report = buildReport("p1", "m1", ALL_PASS);
    expect(report.providerId).toBe("p1");
    expect(report.categoryScores.tool_call_accuracy).toBe(100);
    expect(report.evaluatedAt).toBeTruthy();
  });
});
