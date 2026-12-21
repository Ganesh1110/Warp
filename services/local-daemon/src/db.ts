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
  policy_mode: string | null;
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
  tool_calls_json: string | null;
  images_json: string | null;
  created_at: number;
}

export interface TaskRow {
  id: string;
  session_id: string;
  title: string;
  status: string;
  created_at: number;
}

export interface TodoRow {
  id: string;
  task_id: string;
  description: string;
  status: string;
  position: number;
}

const DEFAULT_SCHEMA_PATH = fileURLToPath(new URL("../../../database/schema.sql", import.meta.url));
const SCHEMA_PATH = process.env.CODE_AGENT_SCHEMA_PATH || DEFAULT_SCHEMA_PATH;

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
    this.applyMigrations();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private applyMigrations(): void {
    this.ensureColumn("sessions", "policy_mode", "TEXT DEFAULT 'review'");
    this.ensureColumn("messages", "tool_calls_json", "TEXT");
    this.ensureColumn("messages", "images_json", "TEXT");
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

  deleteProvider(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM providers WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  createSession(input: {
    workspaceId: string;
    title?: string;
    providerId?: string;
    model?: string;
    policyMode?: string;
  }): SessionRow {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, workspace_id, title, provider_id, model, policy_mode, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'idle', ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.title ?? "Untitled session",
        input.providerId ?? null,
        input.model ?? null,
        input.policyMode ?? "review",
        ts,
        ts,
      );
    return this.getSession(id) as SessionRow;
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as unknown as SessionRow | undefined;
  }

  updateSessionStatus(id: string, status: string): void {
    this.db.prepare(`UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?`).run(status, this.now(), id);
  }

  updateSessionPolicyMode(id: string, policyMode: string): void {
    this.db.prepare(`UPDATE sessions SET policy_mode = ?, updated_at = ? WHERE id = ?`).run(policyMode, this.now(), id);
  }

  listSessions(): SessionRow[] {
    return this.db.prepare(`SELECT * FROM sessions ORDER BY updated_at DESC`).all() as unknown as SessionRow[];
  }

  deleteSession(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  appendMessage(input: {
    sessionId: string;
    role: string;
    content: string;
    toolCallId?: string;
    name?: string;
    toolCalls?: unknown;
    images?: unknown;
  }): MessageRow {
    const id = randomUUID();
    const ts = this.now();
    const toolCallsJson = input.toolCalls ? JSON.stringify(input.toolCalls) : null;
    const imagesJson = input.images ? JSON.stringify(input.images) : null;
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, tool_call_id, name, tool_calls_json, images_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.role,
        input.content,
        input.toolCallId ?? null,
        input.name ?? null,
        toolCallsJson,
        imagesJson,
        ts,
      );
    this.db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(ts, input.sessionId);
    return {
      id,
      session_id: input.sessionId,
      role: input.role,
      content: input.content,
      tool_call_id: input.toolCallId ?? null,
      name: input.name ?? null,
      tool_calls_json: toolCallsJson,
      images_json: imagesJson,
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

  listToolCalls(sessionId: string): ToolCallRow[] {
    return this.db
      .prepare(`SELECT * FROM tool_calls WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as unknown as ToolCallRow[];
  }

  saveSessionPlan(
    sessionId: string,
    steps: { title: string; status: string }[],
    title = "Execution Plan",
  ): { task: TaskRow; todos: TodoRow[] } {
    const deriveStatus = (): string => {
      if (steps.length === 0) return "pending";
      if (steps.some((s) => s.status === "failed")) return "failed";
      if (steps.every((s) => s.status === "done" || s.status === "skipped")) return "completed";
      if (steps.some((s) => s.status === "in_progress")) return "running";
      return "pending";
    };
    const taskStatus = deriveStatus();
    const ts = this.now();
    this.db.exec("BEGIN");
    try {
      const existing = this.db
        .prepare(`SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(sessionId) as unknown as TaskRow | undefined;
      let task: TaskRow;
      if (existing) {
        this.db.prepare(`UPDATE tasks SET title = ?, status = ? WHERE id = ?`).run(title, taskStatus, existing.id);
        this.db.prepare(`DELETE FROM todos WHERE task_id = ?`).run(existing.id);
        task = { ...existing, title, status: taskStatus };
      } else {
        const id = randomUUID();
        this.db
          .prepare(`INSERT INTO tasks (id, session_id, title, status, created_at) VALUES (?, ?, ?, ?, ?)`)
          .run(id, sessionId, title, taskStatus, ts);
        task = { id, session_id: sessionId, title, status: taskStatus, created_at: ts };
      }
      const insertTodo = this.db.prepare(
        `INSERT INTO todos (id, task_id, description, status, position) VALUES (?, ?, ?, ?, ?)`,
      );
      const todos: TodoRow[] = steps.map((step, index) => {
        const todoId = randomUUID();
        insertTodo.run(todoId, task.id, step.title, step.status, index);
        return { id: todoId, task_id: task.id, description: step.title, status: step.status, position: index };
      });
      this.db.exec("COMMIT");
      return { task, todos };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getSessionPlan(sessionId: string): { task: TaskRow; todos: TodoRow[] } | null {
    const task = this.db
      .prepare(`SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(sessionId) as unknown as TaskRow | undefined;
    if (!task) return null;
    const todos = this.db
      .prepare(`SELECT * FROM todos WHERE task_id = ? ORDER BY position ASC`)
      .all(task.id) as unknown as TodoRow[];
    return { task, todos };
  }

  createCheckpoint(input: { workspaceId: string; gitRef: string; label?: string }): CheckpointRow {
    const id = randomUUID();
    const ts = this.now();
    this.db
      .prepare(`INSERT INTO checkpoints (id, workspace_id, git_ref, label, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, input.workspaceId, input.gitRef, input.label ?? null, ts);
    return { id, workspace_id: input.workspaceId, git_ref: input.gitRef, label: input.label ?? null, created_at: ts };
  }

  listCheckpoints(workspaceId: string): CheckpointRow[] {
    return this.db
      .prepare(`SELECT * FROM checkpoints WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30`)
      .all(workspaceId) as unknown as CheckpointRow[];
  }

  getCheckpoint(id: string): CheckpointRow | undefined {
    return this.db.prepare(`SELECT * FROM checkpoints WHERE id = ?`).get(id) as unknown as CheckpointRow | undefined;
  }

  recordCompatibilityRun(input: { providerId: string; model: string; score: number; level: string; report: string }): void {
    this.db
      .prepare(
        `INSERT INTO compatibility_runs (id, provider_id, model, score, level, report, evaluated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), input.providerId, input.model, input.score, input.level, input.report, this.now());
  }

  listLatestCompatibilityRuns(providerId?: string): unknown[] {
    const rows = (
      providerId
        ? this.db
            .prepare(
              `SELECT provider_id, model, report, evaluated_at FROM compatibility_runs
               WHERE provider_id = ? ORDER BY evaluated_at DESC, rowid DESC`,
            )
            .all(providerId)
        : this.db
            .prepare(
              `SELECT provider_id, model, report, evaluated_at FROM compatibility_runs
               ORDER BY evaluated_at DESC, rowid DESC`,
            )
            .all()
    ) as { provider_id: string; model: string; report: string; evaluated_at: number }[];
    const seen = new Set<string>();
    const latest: unknown[] = [];
    for (const row of rows) {
      const key = `${row.provider_id}::${row.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        latest.push(JSON.parse(row.report));
      } catch {
        // Ignore malformed legacy report rows.
      }
    }
    return latest;
  }

  // ── Projects & Config ───────────────────────────────────────────────────
  upsertProject(input: { id: string; name: string; rootPath: string; description?: string; instructions?: string; settingsJson?: string }): ProjectRecord {
    const ts = this.now();
    const existing = this.getProjectByPath(input.rootPath);
    const id = existing ? existing.id : input.id;
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(root_path) DO UPDATE SET name=excluded.name`,
      )
      .run(id, input.name, input.rootPath, ts);
    this.db
      .prepare(
        `INSERT INTO project_configs (project_id, description, instructions, settings_json, last_opened_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           description=COALESCE(excluded.description, project_configs.description),
           instructions=COALESCE(excluded.instructions, project_configs.instructions),
           settings_json=COALESCE(excluded.settings_json, project_configs.settings_json),
           last_opened_at=excluded.last_opened_at,
           updated_at=excluded.updated_at`,
      )
      .run(id, input.description ?? null, input.instructions ?? null, input.settingsJson ?? null, ts, ts);
    return this.getProject(id) as ProjectRecord;
  }

  getProject(id: string): ProjectRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT p.id, p.name, p.root_path, p.created_at, c.description, c.instructions, c.settings_json, c.last_opened_at, c.updated_at
         FROM projects p LEFT JOIN project_configs c ON p.id = c.project_id WHERE p.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProjectRow(row) : undefined;
  }

  getProjectByPath(rootPath: string): ProjectRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT p.id, p.name, p.root_path, p.created_at, c.description, c.instructions, c.settings_json, c.last_opened_at, c.updated_at
         FROM projects p LEFT JOIN project_configs c ON p.id = c.project_id WHERE p.root_path = ?`,
      )
      .get(rootPath) as Record<string, unknown> | undefined;
    return row ? this.mapProjectRow(row) : undefined;
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.root_path, p.created_at, c.description, c.instructions, c.settings_json, c.last_opened_at, c.updated_at
         FROM projects p LEFT JOIN project_configs c ON p.id = c.project_id
         ORDER BY COALESCE(c.last_opened_at, p.created_at) DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapProjectRow(r));
  }

  updateProject(id: string, patch: { name?: string; description?: string; instructions?: string; settingsJson?: string }): ProjectRecord | undefined {
    const ts = this.now();
    if (patch.name !== undefined) {
      this.db.prepare(`UPDATE projects SET name = ? WHERE id = ?`).run(patch.name, id);
    }
    this.db
      .prepare(
        `INSERT INTO project_configs (project_id, description, instructions, settings_json, last_opened_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           description=COALESCE(excluded.description, project_configs.description),
           instructions=COALESCE(excluded.instructions, project_configs.instructions),
           settings_json=COALESCE(excluded.settings_json, project_configs.settings_json),
           updated_at=excluded.updated_at`,
      )
      .run(id, patch.description ?? null, patch.instructions ?? null, patch.settingsJson ?? null, ts, ts);
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  private mapProjectRow(r: Record<string, unknown>): ProjectRecord {
    return {
      id: String(r.id),
      name: String(r.name),
      rootPath: String(r.root_path),
      description: r.description ? String(r.description) : undefined,
      instructions: r.instructions ? String(r.instructions) : undefined,
      settingsJson: r.settings_json ? String(r.settings_json) : undefined,
      createdAt: Number(r.created_at),
      lastOpenedAt: r.last_opened_at ? Number(r.last_opened_at) : undefined,
      updatedAt: r.updated_at ? Number(r.updated_at) : undefined,
    };
  }

  // ── Project Index & Codebase Knowledge ──────────────────────────────────
  upsertProjectIndexMeta(meta: ProjectIndexMetaRecord): void {
    this.db
      .prepare(
        `INSERT INTO project_index_meta (project_id, summary, languages_json, frameworks_json, package_managers_json, entry_points_json, file_count, symbol_count, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           summary=excluded.summary, languages_json=excluded.languages_json, frameworks_json=excluded.frameworks_json,
           package_managers_json=excluded.package_managers_json, entry_points_json=excluded.entry_points_json,
           file_count=excluded.file_count, symbol_count=excluded.symbol_count, indexed_at=excluded.indexed_at`,
      )
      .run(
        meta.projectId,
        meta.summary,
        JSON.stringify(meta.languages),
        JSON.stringify(meta.frameworks),
        JSON.stringify(meta.packageManagers),
        JSON.stringify(meta.entryPoints),
        meta.fileCount,
        meta.symbolCount,
        meta.indexedAt,
      );
  }

  getProjectIndexMeta(projectId: string): ProjectIndexMetaRecord | undefined {
    const r = this.db.prepare(`SELECT * FROM project_index_meta WHERE project_id = ?`).get(projectId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      projectId: String(r.project_id),
      summary: String(r.summary ?? ""),
      languages: JSON.parse(String(r.languages_json ?? "[]")),
      frameworks: JSON.parse(String(r.frameworks_json ?? "[]")),
      packageManagers: JSON.parse(String(r.package_managers_json ?? "[]")),
      entryPoints: JSON.parse(String(r.entry_points_json ?? "[]")),
      fileCount: Number(r.file_count ?? 0),
      symbolCount: Number(r.symbol_count ?? 0),
      indexedAt: Number(r.indexed_at ?? 0),
    };
  }

  listProjectFiles(projectId: string): ProjectFileRecord[] {
    const rows = this.db.prepare(`SELECT * FROM project_files WHERE project_id = ? ORDER BY path ASC`).all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({
      projectId: String(r.project_id),
      path: String(r.path),
      language: r.language ? String(r.language) : undefined,
      size: Number(r.size),
      mtimeMs: Number(r.mtime_ms),
      hash: r.hash ? String(r.hash) : undefined,
      summary: r.summary ? String(r.summary) : undefined,
      updatedAt: Number(r.updated_at),
    }));
  }

  upsertProjectFile(file: ProjectFileRecord): void {
    this.db
      .prepare(
        `INSERT INTO project_files (project_id, path, language, size, mtime_ms, hash, summary, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, path) DO UPDATE SET
           language=excluded.language, size=excluded.size, mtime_ms=excluded.mtime_ms,
           hash=excluded.hash, summary=excluded.summary, updated_at=excluded.updated_at`,
      )
      .run(file.projectId, file.path, file.language ?? null, file.size, file.mtimeMs, file.hash ?? null, file.summary ?? null, file.updatedAt);
  }

  deleteProjectFile(projectId: string, filePath: string): void {
    this.db.prepare(`DELETE FROM project_files WHERE project_id = ? AND path = ?`).run(projectId, filePath);
    this.db.prepare(`DELETE FROM project_symbols WHERE project_id = ? AND file_path = ?`).run(projectId, filePath);
    this.db.prepare(`DELETE FROM project_chunks WHERE project_id = ? AND file_path = ?`).run(projectId, filePath);
  }

  replaceFileSymbolsAndChunks(
    projectId: string,
    filePath: string,
    symbols: { name: string; kind: string; line: number; signature?: string }[],
    chunks: { startLine: number; endLine: number; content: string }[],
  ): void {
    this.db.prepare(`DELETE FROM project_symbols WHERE project_id = ? AND file_path = ?`).run(projectId, filePath);
    this.db.prepare(`DELETE FROM project_chunks WHERE project_id = ? AND file_path = ?`).run(projectId, filePath);
    const insSym = this.db.prepare(
      `INSERT INTO project_symbols (id, project_id, file_path, name, kind, line, signature) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of symbols) {
      insSym.run(randomUUID(), projectId, filePath, s.name, s.kind, s.line, s.signature ?? null);
    }
    const insChunk = this.db.prepare(
      `INSERT INTO project_chunks (id, project_id, file_path, start_line, end_line, content) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const c of chunks) {
      insChunk.run(randomUUID(), projectId, filePath, c.startLine, c.endLine, c.content);
    }
  }

  listProjectSymbols(projectId: string, limit = 500): ProjectSymbolRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM project_symbols WHERE project_id = ? ORDER BY file_path ASC, line ASC LIMIT ?`)
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      filePath: String(r.file_path),
      name: String(r.name),
      kind: String(r.kind),
      line: Number(r.line),
      signature: r.signature ? String(r.signature) : undefined,
    }));
  }

  listProjectChunks(projectId: string): ProjectChunkRecord[] {
    const rows = this.db.prepare(`SELECT * FROM project_chunks WHERE project_id = ?`).all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      filePath: String(r.file_path),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      content: String(r.content),
    }));
  }

  // ── Layered Project & Session Memory ────────────────────────────────────
  upsertMemory(input: {
    id?: string;
    projectId: string;
    category: string;
    title: string;
    content: string;
    tags?: string[];
    sourceSessionId?: string;
  }): ProjectMemoryRecord {
    const id = input.id || randomUUID();
    const ts = this.now();
    const tagsStr = input.tags ? JSON.stringify(input.tags) : "[]";
    this.db
      .prepare(
        `INSERT INTO project_memories (id, project_id, category, title, content, tags, source_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           category=excluded.category, title=excluded.title, content=excluded.content,
           tags=excluded.tags, updated_at=excluded.updated_at`,
      )
      .run(id, input.projectId, input.category, input.title, input.content, tagsStr, input.sourceSessionId ?? null, ts, ts);
    return this.getMemory(id) as ProjectMemoryRecord;
  }

  getMemory(id: string): ProjectMemoryRecord | undefined {
    const r = this.db.prepare(`SELECT * FROM project_memories WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? this.mapMemoryRow(r) : undefined;
  }

  listMemories(projectId: string, category?: string): ProjectMemoryRecord[] {
    const rows = category
      ? (this.db
          .prepare(`SELECT * FROM project_memories WHERE project_id = ? AND category = ? ORDER BY updated_at DESC`)
          .all(projectId, category) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM project_memories WHERE project_id = ? ORDER BY updated_at DESC`)
          .all(projectId) as Record<string, unknown>[]);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  deleteMemory(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM project_memories WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  private mapMemoryRow(r: Record<string, unknown>): ProjectMemoryRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      category: String(r.category),
      title: String(r.title),
      content: String(r.content),
      tags: r.tags ? JSON.parse(String(r.tags)) : [],
      sourceSessionId: r.source_session_id ? String(r.source_session_id) : undefined,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  close(): void {
    this.db.close();
  }
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  description?: string;
  instructions?: string;
  settingsJson?: string;
  createdAt: number;
  lastOpenedAt?: number;
  updatedAt?: number;
}

export interface ProjectIndexMetaRecord {
  projectId: string;
  summary: string;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  entryPoints: string[];
  fileCount: number;
  symbolCount: number;
  indexedAt: number;
}

export interface ProjectFileRecord {
  projectId: string;
  path: string;
  language?: string;
  size: number;
  mtimeMs: number;
  hash?: string;
  summary?: string;
  updatedAt: number;
}

export interface ProjectSymbolRecord {
  id: string;
  projectId: string;
  filePath: string;
  name: string;
  kind: string;
  line: number;
  signature?: string;
}

export interface ProjectChunkRecord {
  id: string;
  projectId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  content: string;
}

export interface ProjectMemoryRecord {
  id: string;
  projectId: string;
  category: string;
  title: string;
  content: string;
  tags: string[];
  sourceSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ToolCallRow {
  id: string;
  session_id: string;
  tool: string;
  arguments: string;
  status: string | null;
  duration_ms: number | null;
  result: string | null;
  created_at: number;
}

export interface CheckpointRow {
  id: string;
  workspace_id: string;
  git_ref: string;
  label: string | null;
  created_at: number;
}
