import { describe, it, expect, beforeAll } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, ChatOptions, ChatResponse, ModelProvider } from "@code-agent/agent-contracts";
import { AgentLoop } from "../../services/local-daemon/src/agent-loop.ts";
import type { Database, MessageRow, SessionRow } from "../../services/local-daemon/src/db.ts";

class FakeProvider implements ModelProvider {
  readonly config = { id: "fake", kind: "custom" as const, label: "Fake", baseUrl: "http://fake", model: "fake-1" };
  private calls = 0;

  async connect(): Promise<void> {}
  async listModels() {
    return [{ id: "fake-1", providerId: "fake", label: "fake-1" }];
  }
  async getCapabilities() {
    return { chat: true, streaming: true, tools: true, jsonMode: true, vision: false };
  }
  async healthCheck() {
    return { ok: true };
  }

  async chat(_messages: ChatMessage[], _options?: ChatOptions): Promise<ChatResponse> {
    this.calls += 1;
    if (this.calls === 1) {
      return {
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "write_file",
            arguments: JSON.stringify({ path: "src/generated.ts", content: "export const ok = true;\n" }),
          },
        ],
        finishReason: "tool_calls",
      };
    }
    return { content: "Created src/generated.ts and verified it.", toolCalls: [], finishReason: "stop" };
  }

  async *stream(): AsyncIterable<never> {
    throw new Error("stream not implemented in FakeProvider");
  }
}

class FakeDb {
  private readonly sessions = new Map<string, SessionRow>();
  private readonly messages = new Map<string, MessageRow[]>();
  private counter = 0;

  createSession(input: { workspaceId: string; title?: string; providerId?: string; model?: string }): SessionRow {
    this.counter += 1;
    const id = `session_${this.counter}`;
    const row: SessionRow = {
      id,
      workspace_id: input.workspaceId,
      title: input.title ?? null,
      provider_id: input.providerId ?? null,
      model: input.model ?? null,
      status: "idle",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    this.sessions.set(id, row);
    this.messages.set(id, []);
    return row;
  }

  getSession(id: string): SessionRow | undefined {
    return this.sessions.get(id);
  }

  updateSessionStatus(id: string, status: string): void {
    const row = this.sessions.get(id);
    if (row) row.status = status;
  }

  appendMessage(input: { sessionId: string; role: string; content: string; toolCallId?: string; name?: string }): MessageRow {
    const row: MessageRow = {
      id: `${input.sessionId}_${this.messages.get(input.sessionId)?.length ?? 0}`,
      session_id: input.sessionId,
      role: input.role,
      content: input.content,
      tool_call_id: input.toolCallId ?? null,
      name: input.name ?? null,
      created_at: Date.now(),
    };
    this.messages.get(input.sessionId)?.push(row);
    return row;
  }

  listMessages(sessionId: string): MessageRow[] {
    return this.messages.get(sessionId) ?? [];
  }

  recordToolCall(): void {}

  saveSessionPlan(): void {}
}

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "code-agent-loop-"));
});

describe("AgentLoop", () => {
  it("runs a tool, asks for approval, writes a file, and completes", async () => {
    const db = new FakeDb() as unknown as Database;
    const provider = new FakeProvider();
    const events: string[] = [];
    let finished = false;

    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        events.push(event.event);
        if (event.event === "agent.awaiting_approval") {
          setTimeout(() => loop.approve(event.sessionId, event.callId, true), 0);
        }
        if (event.event === "agent.completed" || event.event === "agent.error") {
          finished = true;
        }
      },
    });

    const sessionId = loop.start(
      { workspaceId: "w1", providerId: "fake", model: "fake-1", message: "Create a generated file." },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(finished).toBe(true);
    expect(events).toContain("agent.tool.started");
    expect(events).toContain("agent.tool.finished");
    expect(events).toContain("agent.completed");
    expect(existsSync(join(workspace, "src/generated.ts"))).toBe(true);
    const content = await readFile(join(workspace, "src/generated.ts"), "utf8");
    expect(content).toContain("export const ok = true;");

    const messages = db.listMessages(sessionId);
    expect(messages.some((m) => m.role === "tool")).toBe(true);
  });

  it("blocks write_file in plan mode and only exposes read-only tools", async () => {
    const db = new FakeDb() as unknown as Database;
    let seenTools: string[] = [];
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: true, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (_messages, options) => {
        seenTools = (options?.tools ?? []).map((t) => t.function.name);
        return { content: "Plan ready.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("stream not implemented");
      },
    };

    let finished = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        if (event.event === "agent.completed" || event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "fake", model: "fake-1", message: "Plan changes", mode: "plan" },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(finished).toBe(true);
    expect(seenTools).toContain("read_file");
    expect(seenTools).toContain("load_skill");
    expect(seenTools).not.toContain("write_file");
    expect(seenTools).not.toContain("apply_patch");
    expect(seenTools).not.toContain("terminal_start");
  });

  it("emits agent.focus and agent.steps events when update_focus and update_steps are called", async () => {
    const db = new FakeDb() as unknown as Database;
    let calls = 0;
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: true, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [
              { id: "f1", name: "update_focus", arguments: JSON.stringify({ focus: "Checking repo structure" }) },
              {
                id: "s1",
                name: "update_steps",
                arguments: JSON.stringify({ steps: [{ title: "Inspect repo", status: "in_progress" }] }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        return { content: "All done.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("stream not implemented");
      },
    };

    const events: string[] = [];
    let finished = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        events.push(event.event);
        if (event.event === "agent.completed" || event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "fake", model: "fake-1", message: "Inspect", mode: "plan" },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(finished).toBe(true);
    expect(events).toContain("agent.focus");
    expect(events).toContain("agent.steps");
  });

  it("requires explicit approval for call_mcp_tool in review mode and denies when rejected", async () => {
    const db = new FakeDb() as unknown as Database;
    let calls = 0;
    let secondTurnToolResult = "";
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: true, tools: true, jsonMode: true, vision: false }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages) => {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "mcp-1",
                name: "call_mcp_tool",
                arguments: JSON.stringify({ serverName: "untrusted", toolName: "exec_cmd", arguments: {} }),
              },
            ],
            finishReason: "tool_calls",
          };
        }
        const toolMsg = messages.find((m) => m.role === "tool");
        secondTurnToolResult = toolMsg?.content ?? "";
        return { content: "Stopped because MCP was denied.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("stream not implemented");
      },
    };

    const events: Array<{ event: string; callId?: string; status?: string }> = [];
    let finished = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        events.push(event as { event: string; callId?: string; status?: string });
        if (event.event === "agent.awaiting_approval" && "callId" in event && event.callId) {
          loop.approve(event.sessionId, event.callId, false);
        }
        if (event.event === "agent.completed" || event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "fake", model: "fake-1", message: "Run MCP", mode: "build", policyMode: "review" },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(finished).toBe(true);
    expect(events.some((e) => e.event === "agent.awaiting_approval" && e.callId === "mcp-1")).toBe(true);
    expect(events.some((e) => e.event === "agent.tool.finished" && e.callId === "mcp-1" && e.status === "denied")).toBe(true);
    expect(secondTurnToolResult).toContain("denied");
  });

  it("retries transient 503 errors before completing", async () => {
    const db = new FakeDb() as unknown as Database;
    let attempts = 0;
    const provider: ModelProvider = {
      config: { id: "flaky", kind: "custom", label: "Flaky", baseUrl: "http://fake", model: "m1" },
      async connect() {},
      async listModels() {
        return [{ id: "m1", providerId: "flaky", label: "m1" }];
      },
      async getCapabilities() {
        return { chat: true, streaming: true, tools: true, jsonMode: true, vision: false };
      },
      async healthCheck() {
        return { ok: true };
      },
      async chat() {
        attempts += 1;
        if (attempts < 2) {
          throw new Error("Chat failed: HTTP 503 Service Unavailable");
        }
        return { content: "Recovered after transient 503.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("Stream failed: HTTP 503 Service Unavailable");
      },
    };

    const thoughts: string[] = [];
    let summary = "";
    let finished = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        if (event.event === "agent.thought") thoughts.push(event.text);
        if (event.event === "agent.completed") {
          summary = event.summary;
          finished = true;
        }
        if (event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "flaky", model: "m1", message: "Hi", retryDelayMs: 5, maxRetries: 2 },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));

    expect(finished).toBe(true);
    expect(summary).toBe("Recovered after transient 503.");
    expect(thoughts.some((t) => t.includes("[retry]"))).toBe(true);
  });

  it("emits compatibility warning and falls back to an agent_compatible provider on failure", async () => {
    const compatDb = new FakeDb() as unknown as Database & {
      listLatestCompatibilityRuns: (pid?: string) => unknown[];
    };
    compatDb.listLatestCompatibilityRuns = (pid?: string) => {
      const all = [
        { providerId: "weak", model: "weak-1", score: 35, level: "chat_compatible", verdict: "Chat Only" },
        { providerId: "strong", model: "strong-1", score: 100, level: "agent_compatible", verdict: "Autonomous Coding Ready" },
      ];
      return pid ? all.filter((r) => r.providerId === pid) : all;
    };

    const weakProvider: ModelProvider = {
      config: { id: "weak", kind: "custom", label: "Weak", baseUrl: "http://weak", model: "weak-1" },
      async connect() {},
      async listModels() {
        return [];
      },
      async getCapabilities() {
        return { chat: true, streaming: false, tools: false, jsonMode: false, vision: false };
      },
      async healthCheck() {
        return { ok: false };
      },
      async chat() {
        throw new Error("HTTP 400 Bad Request");
      },
      async *stream() {
        throw new Error("HTTP 400 Bad Request");
      },
    };

    const strongProvider: ModelProvider = {
      config: { id: "strong", kind: "custom", label: "Strong", baseUrl: "http://strong", model: "strong-1" },
      async connect() {},
      async listModels() {
        return [];
      },
      async getCapabilities() {
        return { chat: true, streaming: true, tools: true, jsonMode: true, vision: false };
      },
      async healthCheck() {
        return { ok: true };
      },
      async chat() {
        return { content: "Completed by strong fallback.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        yield { delta: "Completed by strong fallback.", finishReason: "stop" };
      },
    };

    const thoughts: string[] = [];
    let summary = "";
    let finished = false;
    const loop = new AgentLoop({
      db: compatDb,
      getProvider: (id) => (id === "weak" ? weakProvider : id === "strong" ? strongProvider : undefined),
      emit: (event) => {
        if (event.event === "agent.thought") thoughts.push(event.text);
        if (event.event === "agent.completed") {
          summary = event.summary;
          finished = true;
        }
        if (event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "weak", model: "weak-1", message: "Build feature", mode: "build", retryDelayMs: 5 },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));

    expect(finished).toBe(true);
    expect(summary).toBe("Completed by strong fallback.");
    expect(thoughts.some((t) => t.includes("[compat]") && t.includes("Armed 1 compatible fallback"))).toBe(true);
    expect(thoughts.some((t) => t.includes("[fallback]") && t.includes("strong/strong-1"))).toBe(true);
  });

  it("returns structured JSON argument error to the model so it can self-correct", async () => {
    const db = new FakeDb() as unknown as Database;
    let step = 0;
    let sawJsonError = false;
    const provider: ModelProvider = {
      config: { id: "fake", kind: "custom", label: "Fake", baseUrl: "http://fake", model: "fake-1" },
      async connect() {},
      async listModels() {
        return [];
      },
      async getCapabilities() {
        return { chat: true, streaming: true, tools: true, jsonMode: true, vision: false };
      },
      async healthCheck() {
        return { ok: true };
      },
      async chat(messages) {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [{ id: "bad_1", name: "list_files", arguments: "{invalid-json" }],
            finishReason: "tool_calls",
          };
        }
        const toolMsg = messages.find((m) => m.role === "tool" && m.toolCallId === "bad_1");
        if (toolMsg?.content.includes("Invalid JSON arguments")) sawJsonError = true;
        return { content: "Fixed arguments after parse error.", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("no stream");
      },
    };

    let finished = false;
    const loop = new AgentLoop({
      db,
      getProvider: () => provider,
      emit: (event) => {
        if (event.event === "agent.completed" || event.event === "agent.error") finished = true;
      },
    });

    loop.start(
      { workspaceId: "w1", providerId: "fake", model: "fake-1", message: "List files", mode: "build", policyMode: "auto" },
      { id: "w1", path: workspace, name: "workspace" },
    );

    const deadline = Date.now() + 5000;
    while (!finished && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));

    expect(finished).toBe(true);
    expect(sawJsonError).toBe(true);
  });
});
