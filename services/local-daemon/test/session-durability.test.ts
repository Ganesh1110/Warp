import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, DaemonEvent, ModelProvider } from "@code-agent/agent-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(import.meta.url)("node:sqlite");
});

import { AgentLoop } from "../src/agent-loop.ts";
import { Database } from "../src/db.ts";
import { WorkspaceManager } from "../src/workspace-manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function waitForDone(events: DaemonEvent[], timeoutMs = 4000): Promise<DaemonEvent | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const end = events.find((e) => e.event === "agent.completed" || e.event === "agent.error");
    if (end) return end;
    await new Promise((r) => setTimeout(r, 15));
  }
  return undefined;
}

describe("P0-5: Session durability & safe SQLite migrations", () => {
  it("migrates legacy DB without losing existing sessions or messages", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-db-migrate-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "legacy.db");

    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT,
        title TEXT,
        provider_id TEXT,
        model TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_call_id TEXT,
        name TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO sessions (id, workspace_id, title, provider_id, model, status, created_at, updated_at)
        VALUES ('sess-1', 'ws-1', 'Legacy chat', 'ollama', 'qwen', 'completed', 1000, 1000);
      INSERT INTO messages (id, session_id, role, content, created_at)
        VALUES ('msg-1', 'sess-1', 'user', 'Hello legacy', 1000);
    `);
    raw.close();

    const db = new Database(dbPath);
    const session = db.getSession("sess-1");
    expect(session?.title).toBe("Legacy chat");
    expect(session?.policy_mode).toBe("review");

    const msgs = db.listMessages("sess-1");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.content).toBe("Hello legacy");
    expect(msgs[0]?.tool_calls_json).toBeNull();
    expect(msgs[0]?.images_json).toBeNull();
    db.close();
  });

  it("persists and restores toolCalls, images, and syncs policyMode across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-session-roundtrip-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "code-agent.db");
    const wsDir = join(dir, "ws");
    const workspaces = new WorkspaceManager();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(wsDir, { recursive: true });
    const workspace = await workspaces.open(wsDir);

    const db1 = new Database(dbPath);
    let turn1 = 0;
    const provider1: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: true }),
      healthCheck: async () => ({ ok: true }),
      chat: async () => {
        turn1 += 1;
        if (turn1 === 1) {
          return {
            content: "Checking files",
            toolCalls: [{ id: "tc_1", name: "list_files", arguments: '{"path":"."}' }],
            finishReason: "tool_calls",
          };
        }
        return { content: "All checked", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events1: DaemonEvent[] = [];
    const loop1 = new AgentLoop({ db: db1, getProvider: () => provider1, emit: (e) => events1.push(e) });
    const sessionId = loop1.start(
      {
        workspaceId: workspace.id,
        providerId: "m",
        model: "m1",
        message: "Inspect screenshot",
        policyMode: "turbo",
        images: [{ name: "ui.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }],
      },
      workspace,
    );
    expect((await waitForDone(events1))?.event).toBe("agent.completed");
    expect(db1.getSession(sessionId)?.policy_mode).toBe("turbo");
    db1.close();

    // Simulate daemon restart with a brand new Database + AgentLoop instance
    const db2 = new Database(dbPath);
    let restoredMessages: ChatMessage[] = [];
    let sawApprovalOnWrite = false;
    let turn2 = 0;

    const provider2: ModelProvider = {
      config: { id: "m", kind: "custom", label: "M", baseUrl: "http://localhost", model: "m1" },
      connect: async () => {},
      listModels: async () => [],
      getCapabilities: async () => ({ chat: true, streaming: false, tools: true, jsonMode: true, vision: true }),
      healthCheck: async () => ({ ok: true }),
      chat: async (messages) => {
        turn2 += 1;
        if (turn2 === 1) {
          restoredMessages = messages;
          return {
            content: "",
            toolCalls: [{ id: "w_after", name: "write_file", arguments: JSON.stringify({ path: "note.txt", content: "hi" }) }],
            finishReason: "tool_calls",
          };
        }
        return { content: "done", toolCalls: [], finishReason: "stop" };
      },
      async *stream() {
        throw new Error("use chat");
      },
    };

    const events2: DaemonEvent[] = [];
    const loop2 = new AgentLoop({
      db: db2,
      getProvider: () => provider2,
      emit: (e) => {
        events2.push(e);
        if (e.event === "agent.awaiting_approval") {
          sawApprovalOnWrite = true;
          loop2.approve(e.sessionId, e.callId, false);
        }
      },
    });
    loop2.start(
      {
        sessionId,
        workspaceId: workspace.id,
        providerId: "m",
        model: "m1",
        message: "Now write note.txt",
        policyMode: "review", // downgrade from turbo -> review must sync to ToolExecutor!
      },
      workspace,
    );

    expect((await waitForDone(events2))?.event).toBe("agent.completed");
    expect(sawApprovalOnWrite).toBe(true);
    expect(db2.getSession(sessionId)?.policy_mode).toBe("review");

    const userMsgWithImg = restoredMessages.find((m) => m.role === "user" && m.content.includes("Inspect screenshot"));
    expect(userMsgWithImg?.images?.[0]?.name).toBe("ui.png");

    const assistantWithTool = restoredMessages.find((m) => m.role === "assistant" && m.toolCalls?.length);
    expect(assistantWithTool?.toolCalls?.[0]?.id).toBe("tc_1");
    expect(assistantWithTool?.toolCalls?.[0]?.name).toBe("list_files");

    db2.close();
  });
});
