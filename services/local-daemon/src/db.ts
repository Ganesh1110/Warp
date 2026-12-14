import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProviderConfig } from "@code-agent/agent-contracts";

export interface SessionRow {
  id: string;
  workspace_id: string | null;
  title: string | null;
  provider_id: string | null;
  model: string | null;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_call_id: string | null;
  name: string | null;
  created_at: number;
}

const SCHEMA_PATH = fileURLToPath(new URL("../../../database/schema.sql", import.meta.url));

export class Database {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.applySchema();
  }

  private applySchema(): void {
    const schema = readFileSync(SCHEMA_PATH, "utf8");
    this.db.exec(schema);
  }

  private now(): number {
    return Date.now();
  }

  upsertProvider(config: ProviderConfig): void {
    this.db
      .prepare(
        `INSERT INTO providers (id, kind, label, base_url, api_key_ref, model, context_length, max_output_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, label=excluded.label, base_url=excluded.base_url,
           api_key_ref=excluded.api_key_ref, model=excluded.model, context_length=excluded.context_length,
           max_output_tokens=excluded.max_output_tokens`,
      )
      .run(
        config.id,
        config.kind,
        config.label,
        config.baseUrl,
        config.apiKeyRef ?? null,
        config.model ?? null,
        config.contextLength ?? null,
        config.maxOutputTokens ?? null,
        this.now(),
      );
  }

  listProviders(): ProviderConfig[] {
    const rows = this.db.prepare(`SELECT * FROM providers`).all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as ProviderConfig["kind"],
      label: String(r.label),
      baseUrl: String(r.base_url),
      apiKeyRef: r.api_key_ref ? String(r.api_key_ref) : undefined,
      model: r.model ? String(r.model) : undefined,
      contextLength: r.context_length ? Number(r.context_length) : undefined,
      maxOutputTokens: r.max_output_tokens ? Number(r.max_output_tokens) : undefined,
    }));
  }

  createSession(input: { workspaceId: string; title?: string; providerId?: string; model?: string }): SessionRow {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, workspace_id, title, provider_id, model, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'idle', ?, ?)`,
      )
      .run(id, input.workspaceId, input.title ?? "Untitled session", input.providerId ?? null, input.model ?? null, ts, ts);
    return this.getSession(id) as SessionRow;
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as unknown as SessionRow | undefined;
  }

  updateSessionStatus(id: string, status: string): void {
    this.db.prepare(`UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?`).run(status, this.now(), id);
  }

  listSessions(): SessionRow[] {
    return this.db.prepare(`SELECT * FROM sessions ORDER BY updated_at DESC`).all() as unknown as SessionRow[];
  }

  appendMessage(input: { sessionId: string; role: string; content: string; toolCallId?: string; name?: string }): MessageRow {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, tool_call_id, name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.sessionId, input.role, input.content, input.toolCallId ?? null, input.name ?? null, ts);
    this.db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(ts, input.sessionId);
    return {
      id,
      session_id: input.sessionId,
      role: input.role,
      content: input.content,
      tool_call_id: input.toolCallId ?? null,
      name: input.name ?? null,
      created_at: ts,
    };
  }

  listMessages(sessionId: string): MessageRow[] {
    return this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as unknown as MessageRow[];
  }

  recordToolCall(input: {
    id: string;
    sessionId: string;
    tool: string;
    args: string;
    status?: string;
    durationMs?: number;
    result?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO tool_calls (id, session_id, tool, arguments, status, duration_ms, result, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status=excluded.status, duration_ms=excluded.duration_ms, result=excluded.result`,
      )
      .run(
        input.id,
        input.sessionId,
        input.tool,
        input.args,
        input.status ?? null,
        input.durationMs ?? null,
        input.result ?? null,
        this.now(),
      );
  }

  recordCompatibilityRun(input: { providerId: string; model: string; score: number; level: string; report: string }): void {
    this.db
      .prepare(
        `INSERT INTO compatibility_runs (id, provider_id, model, score, level, report, evaluated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), input.providerId, input.model, input.score, input.level, input.report, this.now());
  }

  close(): void {
    this.db.close();
  }
}
