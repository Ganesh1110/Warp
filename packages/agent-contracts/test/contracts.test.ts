import { describe, expect, it } from "vitest";
import {
  AgentStep,
  ApplyPatchArgs,
  DaemonEvent,
  ListFilesArgs,
  ProviderKind,
  Role,
  SearchCodeArgs,
  SessionStatus,
  TerminalStartArgs,
  ToolArgsSchemas,
  ToolName,
} from "../src/index.ts";

describe("H-2: Zod 4 agent-contracts validation & security regressions", () => {
  it("preserves defaults and optional fields on tool argument schemas", () => {
    expect(ListFilesArgs.parse({})).toEqual({ path: ".", recursive: false, maxDepth: 2 });
    expect(SearchCodeArgs.parse({ pattern: "foo" })).toEqual({
      pattern: "foo",
      path: ".",
      maxResults: 200,
    });
    expect(TerminalStartArgs.parse({ command: "echo hi" })).toEqual({
      command: "echo hi",
      args: [],
      timeoutMs: 120000,
    });
    expect(
      ApplyPatchArgs.parse({ path: "a.ts", oldString: "old", newString: "new" }),
    ).toEqual({
      path: "a.ts",
      oldString: "old",
      newString: "new",
      replaceAll: false,
    });
  });

  it("enforces z.record key/value types in Zod 4 for tool env and event arguments", () => {
    const okTerm = TerminalStartArgs.safeParse({
      command: "node",
      args: ["-v"],
      env: { FOO: "bar" },
    });
    expect(okTerm.success).toBe(true);

    const badTerm = TerminalStartArgs.safeParse({
      command: "node",
      env: { FOO: 123 },
    });
    expect(badTerm.success).toBe(false);
    if (!badTerm.success) {
      expect(badTerm.error.issues.length).toBeGreaterThan(0);
      expect(badTerm.error.issues[0]?.path.join(".")).toBe("env.FOO");
    }

    const okEvent = DaemonEvent.safeParse({
      event: "agent.tool.started",
      sessionId: "s1",
      callId: "c1",
      tool: "read_file",
      arguments: { path: "README.md", nested: { a: 1 } },
    });
    expect(okEvent.success).toBe(true);

    const badEvent = DaemonEvent.safeParse({
      event: "agent.tool.started",
      sessionId: "s1",
      callId: "c1",
      tool: "read_file",
      arguments: "not-a-record",
    });
    expect(badEvent.success).toBe(false);
  });

  it("rejects malformed enums, unknown event discriminants, and out-of-range constraints", () => {
    expect(Role.safeParse("admin").success).toBe(false);
    expect(SessionStatus.safeParse("unknown").success).toBe(false);
    expect(ProviderKind.safeParse("nonexistent").success).toBe(false);
    expect(ToolName.safeParse("exec_shell").success).toBe(false);
    expect(AgentStep.safeParse({ title: "Do work", status: "bogus" }).success).toBe(false);
    expect(DaemonEvent.safeParse({ event: "agent.unknown", sessionId: "s1" }).success).toBe(false);

    expect(ListFilesArgs.safeParse({ maxDepth: 0 }).success).toBe(false);
    expect(ListFilesArgs.safeParse({ maxDepth: 99 }).success).toBe(false);
    expect(SearchCodeArgs.safeParse({ pattern: "" }).success).toBe(false);
    expect(SearchCodeArgs.safeParse({ pattern: "x", maxResults: 5000 }).success).toBe(false);
    expect(TerminalStartArgs.safeParse({ command: "ls", timeoutMs: 999999999 }).success).toBe(false);
  });

  it("rejects oversized invalid collections and deeply nested payloads safely", () => {
    const oversizedBadArgs = Array.from({ length: 10_000 }, (_, i) => (i === 9_999 ? 42 : "ok"));
    const res = TerminalStartArgs.safeParse({ command: "node", args: oversizedBadArgs });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((issue) => issue.path[0] === "args")).toBe(true);
    }

    // Build a deeply nested object inside an event payload and confirm safe rejection/handling
    let nested: Record<string, unknown> = { leaf: "x" };
    for (let i = 0; i < 64; i += 1) {
      nested = { child: nested };
    }
    const nestedEvent = DaemonEvent.safeParse({
      event: "agent.steps",
      sessionId: "s1",
      steps: [{ title: "bad", status: nested }],
    });
    expect(nestedEvent.success).toBe(false);

    // Every ToolName has a matching Zod schema in ToolArgsSchemas
    for (const name of ToolName.options) {
      expect(typeof ToolArgsSchemas[name].safeParse).toBe("function");
    }
  });
});
