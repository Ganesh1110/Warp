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
  outcome("13", "streaming_stability", true),
  outcome("14", "tool_call_accuracy", true),
];

describe("compatibility scoring", () => {
  it("scores a fully passing model at 100 and agent level with zero blocking reasons", () => {
    const report = buildReport("p1", "m1", ALL_PASS);
    expect(report.score).toBe(100);
    expect(report.level).toBe("agent_compatible");
    expect(report.autonomousSuitable).toBe(true);
    expect(report.blockingReasons).toEqual([]);
  });

  it("never classifies an untested model as autonomous-ready", () => {
    const report = buildReport("p1", "untested", []);
    expect(report.level).toBe("incompatible");
    expect(report.autonomousSuitable).toBe(false);
    expect(report.blockingReasons.length).toBeGreaterThan(0);
  });

  it("does not allow a high weighted score to override any failed mandatory gate", () => {
    const criticalIds = ["03", "04", "05", "06", "07", "08", "09", "10", "11", "12", "13", "14"];
    for (const failId of criticalIds) {
      const outcomes = ALL_PASS.map((o) => (o.id === failId ? { ...o, passed: false } : o));
      const report = buildReport("p1", `fail-${failId}`, outcomes);
      expect(report.score).toBeGreaterThan(80); // high weighted score
      expect(report.level).not.toBe("agent_compatible");
      expect(report.autonomousSuitable).toBe(false);
      expect(report.blockingReasons.some((r) => r.includes(failId))).toBe(true);
    }
  });

  it("treats missing mandatory test results as failing rather than passed", () => {
    const missingTwo = ALL_PASS.filter((o) => o.id !== "13" && o.id !== "14");
    const report = buildReport("p1", "partial", missingTwo);
    expect(report.level).not.toBe("agent_compatible");
    expect(report.capabilities.cancellationTimeout.missingTestIds).toContain("13");
    expect(report.capabilities.streaming.missingTestIds).toContain("14");
    expect(report.blockingReasons.length).toBeGreaterThanOrEqual(2);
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
