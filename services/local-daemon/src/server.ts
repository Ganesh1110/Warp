import { createServer, type IncomingMessage, type ServerResponse, type Server as HttpServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { dirname } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import type { ProviderConfig } from "@code-agent/agent-contracts";
import { ProviderRegistry } from "@code-agent/model-adapters";
import { ChildProcessSpawner, FileTools, GitManager, ProcessManager, TOOL_DEFINITIONS, wrapSandboxedCommand } from "@code-agent/execution-runtime";
import { evaluate, resolveWithinWorkspace } from "@code-agent/permission-engine";
import { DEFAULT_TESTS, runCompatibilitySuite } from "@code-agent/compatibility-tests";
import { Database } from "./db.ts";
import { analyzeDependencies, findSymbolReferences } from "./code-intelligence.ts";
import { getWorkspaceDiagnostics } from "./diagnostics.ts";
import { McpHostRegistry } from "./mcp-host.ts";
import { WorkspaceManager } from "./workspace-manager.ts";
import { AgentLoop } from "./agent-loop.ts";
import { HybridRetriever, ProjectIndexer } from "./project-intelligence.ts";
import { generateRepoMap } from "./repo-map.ts";
import { SecretStore, type SecretBackend } from "./secret-store.ts";
import { SnapshotManager } from "./snapshot-manager.ts";
import { SubagentManager } from "./subagent-manager.ts";

export interface ServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  token?: string;
  authDisabled?: boolean;
  secretBackend?: SecretBackend;
  log?: (message: string) => void;
}

interface RpcRequest {
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export class DaemonServer {
  private readonly http: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<WebSocket>();
  private readonly db: Database;
  private readonly registry: ProviderRegistry;
  private readonly workspaces = new WorkspaceManager();
  private readonly agents: AgentLoop;
  private readonly indexer: ProjectIndexer;
  private readonly retriever: HybridRetriever;
  private readonly snapshots = new SnapshotManager();
  private readonly mcp = new McpHostRegistry();
  private readonly subagents = new SubagentManager();
  private readonly userProcesses: ProcessManager;
  private readonly startedAt = Date.now();
  private readonly secretStore: SecretStore;
  readonly token: string;
  private readonly authDisabled: boolean;
  private readonly port: number;
  private readonly host: string;
  private readonly log: (message: string) => void;

  constructor(options: ServerOptions = {}) {
    this.port = options.port ?? Number(process.env.CODE_AGENT_PORT ?? 4319);
    this.host = options.host ?? "127.0.0.1";
    this.authDisabled = options.authDisabled ?? false;
    this.token = options.token ?? process.env.CODE_AGENT_TOKEN ?? randomUUID();
    this.log = options.log ?? ((m) => console.log(`[daemon] ${m}`));

    const dbPath = options.dbPath ?? process.env.CODE_AGENT_DB ?? ":memory:";
    this.secretStore = new SecretStore({
      dataDir: dbPath !== ":memory:" ? dirname(dbPath) : null,
      backend: options.secretBackend,
      log: this.log,
    });
    this.db = new Database(dbPath);
    this.indexer = new ProjectIndexer(this.db);
    this.retriever = new HybridRetriever(this.db);
    this.userProcesses = new ProcessManager({
      spawner: new ChildProcessSpawner(),
      onOutput: (sessionId, processId, output) => {
        this.broadcast({
          kind: "event",
          event: { event: "terminal.output", sessionId, processId, chunk: output.chunk, sequence: output.sequence },
        });
      },
    });
    this.registry = new ProviderRegistry({
      resolve: async (ref) => this.resolveSecret(ref),
    });
    this.agents = new AgentLoop({
      db: this.db,
      getProvider: (id) => this.registry.get(id),
      emit: (event) => this.broadcast({ kind: "event", event }),
      snapshots: this.snapshots,
      mcp: this.mcp,
      subagents: this.subagents,
    });

    this.http = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ server: this.http });
    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
  }

  private async bootstrapFromDb(): Promise<void> {
    for (const config of this.db.listProviders()) {
      try {
        await this.registry.register(config);
      } catch (err) {
        this.log(`failed to register provider ${config.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async start(): Promise<{ port: number; host: string; token: string }> {
    await this.bootstrapFromDb();
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.http.once("error", rejectPromise);
      this.http.listen(this.port, this.host, () => {
        this.http.off("error", rejectPromise);
        resolvePromise();
      });
    });
    this.log(`listening on http://${this.host}:${this.port}`);
    if (!this.authDisabled) {
      this.log(
        process.env.CODE_AGENT_MASK_TOKEN_LOG === "1"
          ? "auth token: [configured]"
          : `auth token: ${this.token}`,
      );
    }
    return { port: this.port, host: this.host, token: this.token };
  }

  async stop(): Promise<{ cleanupErrors: string[] }> {
    const cleanupErrors: string[] = [];
    try {
      const agentErrors = await this.agents.cancelAll({ shutdownTimeoutMs: 3000 });
      cleanupErrors.push(...agentErrors);
    } catch (err) {
      cleanupErrors.push(`agents: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await this.userProcesses.stopAll({ timeoutMs: 3000 });
    } catch (err) {
      cleanupErrors.push(`userProcesses: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const mcpErrors = await this.mcp.closeAllAsync(2000);
      cleanupErrors.push(...mcpErrors);
    } catch (err) {
      cleanupErrors.push(`mcp: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const ws of this.clients) ws.close();
    await new Promise<void>((resolvePromise) => this.wss.close(() => resolvePromise()));
    await new Promise<void>((resolvePromise) => this.http.close(() => resolvePromise()));
    this.db.close();
    for (const err of cleanupErrors) {
      this.log(`shutdown cleanup warning: ${err}`);
    }
    return { cleanupErrors };
  }

  private saveLocalSecret(keyName: string, value: string): void {
    this.secretStore.set(keyName, value);
  }

  private resolveSecret(ref: string): string | undefined {
    return this.secretStore.resolve(ref);
  }

  private authorized(req: IncomingMessage): boolean {
    if (this.authDisabled) return true;
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const queryToken = url.searchParams.get("token");
    const header = req.headers.authorization;
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const presented = queryToken ?? bearer ?? "";
    const expectedBuf = Buffer.from(this.token, "utf8");
    const presentedBuf = Buffer.from(presented, "utf8");
    if (expectedBuf.length !== presentedBuf.length) return false;
    return timingSafeEqual(expectedBuf, presentedBuf);
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname === "/") {
      this.json(res, 200, {
        service: "code-agent-daemon",
        status: "ok",
        endpoints: {
          health: "GET /health",
          status: "GET /status (token required)",
          websocket: "WS /?token=<token> (JSON-RPC)",
        },
      });
      return;
    }
    if (url.pathname === "/health") {
      this.json(res, 200, { ok: true, uptimeMs: Date.now() - this.startedAt });
      return;
    }
    if (url.pathname === "/status") {
      if (!this.authorized(req)) {
        this.json(res, 401, { error: "unauthorized" });
        return;
      }
      this.json(res, 200, {
        uptimeMs: Date.now() - this.startedAt,
        workspaces: this.workspaces.list(),
        providers: this.registry.list().map((p) => ({ id: p.config.id, kind: p.config.kind, label: p.config.label })),
      });
      return;
    }
    this.json(res, 404, { error: "not found" });
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(payload);
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    if (!this.authorized(req)) {
      ws.close(4001, "unauthorized");
      return;
    }
    this.clients.add(ws);
    ws.on("close", () => this.clients.delete(ws));
    ws.on("message", (data) => {
      void this.handleMessage(ws, data.toString());
    });
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let request: RpcRequest;
    try {
      request = JSON.parse(raw) as RpcRequest;
    } catch {
      ws.send(JSON.stringify({ error: { code: -32700, message: "Parse error" } }));
      return;
    }
    try {
      const result = await this.dispatch(request);
      ws.send(JSON.stringify({ id: request.id ?? null, result }));
    } catch (error) {
      ws.send(
        JSON.stringify({
          id: request.id ?? null,
          error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
        }),
      );
    }
  }

  private broadcast(message: { kind: "event"; event: unknown }): void {
    const payload = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }

  async dispatch(request: RpcRequest): Promise<unknown> {
    const params = request.params ?? {};
    switch (request.method) {
      case "ping":
        return { ok: true, time: new Date().toISOString() };
      case "status":
        return {
          uptimeMs: Date.now() - this.startedAt,
          workspaces: this.workspaces.list(),
          providers: this.registry.list().map((p) => ({ id: p.config.id, kind: p.config.kind, label: p.config.label })),
        };
      case "tools.list":
        return TOOL_DEFINITIONS;
      case "workspace.open": {
        const workspace = await this.workspaces.open(String(params.path));
        return workspace;
      }
      case "workspace.list":
        return this.workspaces.list();
      case "project.list":
        return this.db.listProjects().map((p) => ({
          ...p,
          meta: this.db.getProjectIndexMeta(p.id),
        }));
      case "project.open": {
        const workspace = await this.workspaces.open(String(params.path));
        const project = this.db.upsertProject({
          id: workspace.id,
          name: typeof params.name === "string" && params.name.trim() ? params.name.trim() : workspace.name,
          rootPath: workspace.path,
        });
        let meta = this.db.getProjectIndexMeta(project.id);
        if (!meta) {
          const report = await this.indexer.indexProject(project.id, project.rootPath, false);
          meta = report.meta;
        }
        return { project, workspace, meta };
      }
      case "project.get": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        return { project, meta: this.db.getProjectIndexMeta(project.id) };
      }
      case "project.update": {
        const updated = this.db.updateProject(String(params.projectId), {
          name: typeof params.name === "string" ? params.name : undefined,
          description: typeof params.description === "string" ? params.description : undefined,
          instructions: typeof params.instructions === "string" ? params.instructions : undefined,
          settingsJson: typeof params.settingsJson === "string" ? params.settingsJson : undefined,
        });
        if (!updated) throw new Error("Project not found");
        return updated;
      }
      case "project.delete": {
        const proj = this.db.getProject(String(params.projectId));
        if (proj) this.mcp.closeWorkspace(proj.rootPath);
        return { ok: this.db.deleteProject(String(params.projectId)) };
      }
      case "project.index": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        return this.indexer.indexProject(project.id, project.rootPath, Boolean(params.force));
      }
      case "project.knowledge": {
        const projectId = String(params.projectId);
        return {
          meta: this.db.getProjectIndexMeta(projectId),
          files: this.db.listProjectFiles(projectId),
          symbols: this.db.listProjectSymbols(projectId, 400),
          memories: this.db.listMemories(projectId),
        };
      }
      case "project.search":
        return this.retriever.search(
          String(params.projectId),
          String(params.query ?? ""),
          typeof params.limit === "number" ? params.limit : 12,
        );
      case "project.tree": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ft = new FileTools(project.rootPath);
        return ft.listFiles({
          path: typeof params.path === "string" ? params.path : ".",
          recursive: true,
          maxDepth: typeof params.maxDepth === "number" ? params.maxDepth : 3,
        });
      }
      case "project.readFile": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ft = new FileTools(project.rootPath);
        return ft.readFile({ path: String(params.path) });
      }
      case "project.writeFile": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ft = new FileTools(project.rootPath);
        return ft.writeFile({
          path: String(params.path),
          content: String(params.content ?? ""),
          createDirectories: true,
        });
      }
      case "project.checkpoints": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        return this.db.listCheckpoints(project.id);
      }
      case "project.createCheckpoint": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const gm = new GitManager(project.rootPath);
        if (!(await gm.isRepo())) throw new Error("Project is not a Git repository");
        const cp = await gm.createCheckpoint(typeof params.label === "string" && params.label ? params.label : "Manual checkpoint");
        return this.db.createCheckpoint({ workspaceId: project.id, gitRef: cp.ref, label: cp.label });
      }
      case "project.rollback": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const cp = this.db.getCheckpoint(String(params.checkpointId));
        if (!cp || cp.workspace_id !== project.id) throw new Error("Checkpoint not found");
        const gm = new GitManager(project.rootPath);
        await gm.restoreCheckpoint(cp.git_ref);
        return { ok: true, gitRef: cp.git_ref };
      }
      case "project.revertFile": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const targetPath = String(params.path ?? "").trim();
        if (!targetPath) throw new Error("File path is required");
        const { inside } = await resolveWithinWorkspace(project.rootPath, targetPath);
        if (!inside) throw new Error(`Refusing to revert path outside workspace: ${targetPath}`);
        const gm = new GitManager(project.rootPath);
        if (!(await gm.isRepo())) throw new Error("Project is not a Git repository");
        return gm.revertFile(targetPath);
      }
      case "project.undo": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ws = await this.workspaces.open(project.rootPath);
        const res = await this.snapshots.undo(ws.id, new GitManager(project.rootPath));
        if (!res) throw new Error("Nothing to undo");
        return res;
      }
      case "project.redo": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ws = await this.workspaces.open(project.rootPath);
        const res = await this.snapshots.redo(ws.id, new GitManager(project.rootPath));
        if (!res) throw new Error("Nothing to redo");
        return res;
      }
      case "project.snapshots": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const ws = await this.workspaces.open(project.rootPath);
        return this.snapshots.list(ws.id);
      }
      case "project.repoMap": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        return generateRepoMap({
          workspacePath: project.rootPath,
          subPath: typeof params.subPath === "string" ? params.subPath : undefined,
          query: typeof params.query === "string" ? params.query : undefined,
          maxChars: typeof params.maxChars === "number" ? params.maxChars : undefined,
        });
      }
      case "project.diagnostics": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const files = Array.isArray(params.files) ? params.files.filter((f): f is string => typeof f === "string") : undefined;
        return getWorkspaceDiagnostics(project.rootPath, files);
      }
      case "project.findReferences": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const symbol = String(params.symbol ?? "").trim();
        if (!symbol) throw new Error("Symbol name is required");
        return findSymbolReferences({
          workspacePath: project.rootPath,
          symbol,
          subPath: typeof params.subPath === "string" ? params.subPath : undefined,
          maxResults: typeof params.maxResults === "number" ? params.maxResults : undefined,
        });
      }
      case "project.dependencies": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        return analyzeDependencies({
          workspacePath: project.rootPath,
          subPath: typeof params.subPath === "string" ? params.subPath : undefined,
          maxFiles: typeof params.maxFiles === "number" ? params.maxFiles : undefined,
        });
      }
      case "terminal.exec": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const cmdLine = String(params.command ?? "").trim();
        if (!cmdLine) throw new Error("Command is required");
        const requestedCwd =
          typeof params.cwd === "string" && params.cwd.trim() ? params.cwd.trim() : project.rootPath;
        const { resolved: cwd, inside } = await resolveWithinWorkspace(project.rootPath, requestedCwd);
        if (!inside) {
          throw new Error(`Permission denied: working directory "${requestedCwd}" is outside workspace root.`);
        }
        const decision = await evaluate({
          permission: "process.exec",
          workspaceRoot: project.rootPath,
          paths: [cwd],
          command: cmdLine,
          policy: { "process.exec": "allow" },
        });
        if (decision.decision === "deny") {
          throw new Error(`Permission denied: ${decision.reason}`);
        }
        if (decision.decision === "ask" && params.approved !== true) {
          throw new Error(`Approval required: ${decision.reason}`);
        }
        const isWin = process.platform === "win32";
        const shell = isWin ? "cmd.exe" : "/bin/sh";
        const shellArgs = isWin ? ["/c", cmdLine] : ["-c", cmdLine];
        // Trust level must never be elevated by a caller-supplied RPC parameter.
        // Resolve from daemon-controlled workspace state (currently fail-closed to "untrusted").
        const trustLevel: "untrusted" | "restricted" = "untrusted";
        const wrapped = wrapSandboxedCommand(shell, shellArgs, {
          workspaceRoot: project.rootPath,
          allowNetwork: false,
        });
        if ((trustLevel === "untrusted" || trustLevel === "restricted") && !wrapped.sandboxed) {
          throw new Error(
            `Required OS sandbox unavailable on platform '${process.platform}' for '${trustLevel}' workspace.`,
          );
        }
        const info = this.userProcesses.start(
          {
            command: wrapped.command,
            args: wrapped.args,
            cwd,
          },
          {
            sessionId: "user-terminal",
            workspaceId: project.id,
            timeoutMs: 5 * 60 * 1000,
          },
        );
        return { ...info, sandboxed: wrapped.sandboxed, sandboxBackend: wrapped.backend, trustLevel };
      }
      case "terminal.input": {
        this.userProcesses.input(String(params.processId), String(params.input ?? ""));
        return { ok: true };
      }
      case "terminal.stop":
        return { ok: this.userProcesses.stop(String(params.processId)) };
      case "project.gitStatus": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const gm = new GitManager(project.rootPath);
        if (!(await gm.isRepo())) return { isRepo: false, branch: null, clean: true, entries: [] };
        return { isRepo: true, ...(await gm.status()) };
      }
      case "project.gitDiff": {
        const project = this.db.getProject(String(params.projectId));
        if (!project) throw new Error("Project not found");
        const gm = new GitManager(project.rootPath);
        if (!(await gm.isRepo())) return { diff: "", truncated: false };
        return gm.diff({
          staged: Boolean(params.staged),
          path: typeof params.path === "string" ? params.path : undefined,
        });
      }
      case "memory.list":
        return this.db.listMemories(
          String(params.projectId),
          typeof params.category === "string" ? params.category : undefined,
        );
      case "memory.upsert":
        return this.db.upsertMemory({
          id: typeof params.id === "string" ? params.id : undefined,
          projectId: String(params.projectId),
          category: String(params.category ?? "architecture"),
          title: String(params.title ?? "Note"),
          content: String(params.content ?? ""),
          tags: Array.isArray(params.tags) ? params.tags.map(String) : [],
        });
      case "memory.delete":
        return { ok: this.db.deleteMemory(String(params.id)) };
      case "memory.search":
        return this.retriever.search(
          String(params.projectId),
          String(params.query ?? ""),
          typeof params.limit === "number" ? params.limit : 10,
        );
      case "provider.register": {
        const rawConfig = params.config as ProviderConfig;
        if (!rawConfig?.id || !rawConfig.baseUrl || !rawConfig.kind) throw new Error("Invalid provider config");
        const apiKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";
        const existing = this.db.listProviders().find((p) => p.id === rawConfig.id);
        const config: ProviderConfig = {
          ...rawConfig,
          apiKeyRef: rawConfig.apiKeyRef || existing?.apiKeyRef,
        };
        if (apiKey) {
          const ref = config.apiKeyRef || `secure-store:${config.id}`;
          config.apiKeyRef = ref;
          const name = ref.startsWith("secure-store:")
            ? `CODE_AGENT_SECRET_${ref.slice("secure-store:".length).replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`
            : ref;
          this.saveLocalSecret(name, apiKey);
        } else {
          const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(config.baseUrl);
          if (!isLocal && (!config.apiKeyRef || !this.resolveSecret(config.apiKeyRef))) {
            throw new Error(`API key is required for ${config.label || config.id}. Enter your API key in Models → Add Provider.`);
          }
        }
        this.db.upsertProvider(config);
        await this.registry.register(config);
        return { id: config.id };
      }
      case "provider.setApiKey": {
        const providerId = String(params.providerId ?? "").trim();
        const apiKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";
        if (!providerId) throw new Error("providerId is required");
        if (!apiKey) throw new Error("API key cannot be empty");
        const existing = this.db.listProviders().find((p) => p.id === providerId);
        if (!existing) throw new Error(`Provider not found: ${providerId}`);
        const ref = existing.apiKeyRef || `secure-store:${existing.id}`;
        const name = ref.startsWith("secure-store:")
          ? `CODE_AGENT_SECRET_${ref.slice("secure-store:".length).replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`
          : ref;
        this.saveLocalSecret(name, apiKey);
        const updated: ProviderConfig = { ...existing, apiKeyRef: ref };
        this.db.upsertProvider(updated);
        await this.registry.register(updated);
        return { ok: true, id: updated.id, apiKeyRef: ref };
      }
      case "provider.deleteApiKey": {
        const providerId = String(params.providerId ?? "").trim();
        if (!providerId) throw new Error("providerId is required");
        const existing = this.db.listProviders().find((p) => p.id === providerId);
        if (!existing) throw new Error(`Provider not found: ${providerId}`);
        if (existing.apiKeyRef) {
          const name = existing.apiKeyRef.startsWith("secure-store:")
            ? `CODE_AGENT_SECRET_${existing.apiKeyRef.slice("secure-store:".length).replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`
            : existing.apiKeyRef;
          this.secretStore.delete(name);
        }
        const updated: ProviderConfig = { ...existing, apiKeyRef: undefined };
        this.db.upsertProvider(updated);
        await this.registry.register(updated);
        return { ok: true, id: updated.id };
      }
      case "provider.delete": {
        const providerId = String(params.providerId ?? "").trim();
        if (!providerId) throw new Error("providerId is required");
        const existing = this.db.listProviders().find((p) => p.id === providerId);
        if (existing?.apiKeyRef?.startsWith("secure-store:")) {
          const name = `CODE_AGENT_SECRET_${existing.apiKeyRef.slice("secure-store:".length).replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`;
          this.secretStore.delete(name);
        }
        const deleted = this.db.deleteProvider(providerId);
        this.registry.unregister(providerId);
        return { ok: deleted, id: providerId };
      }
      case "provider.list":
        return this.db.listProviders();
      case "provider.health": {
        if (typeof params.providerId === "string") {
          return { [params.providerId]: await this.registry.require(params.providerId).healthCheck() };
        }
        return this.registry.healthCheckAll();
      }
      case "model.list": {
        const provider = this.registry.require(String(params.providerId));
        return provider.listModels();
      }
      case "compat.list": {
        const providerId = typeof params.providerId === "string" ? params.providerId : undefined;
        return this.db.listLatestCompatibilityRuns(providerId);
      }
      case "compat.run": {
        const providerId = String(params.providerId);
        const model = String(params.model);
        const provider = this.registry.require(providerId);
        const report = await runCompatibilitySuite(provider, model, DEFAULT_TESTS);
        this.db.recordCompatibilityRun({
          providerId,
          model,
          score: report.score,
          level: report.level,
          report: JSON.stringify(report),
        });
        return report;
      }
      case "agent.start": {
        const workspaceId = String(params.workspaceId);
        const workspace = this.workspaces.require(workspaceId);
        const rawImages = Array.isArray(params.images) ? params.images : [];
        const images = rawImages
          .filter(
            (img): img is { dataUrl: string; name?: string; mimeType?: string } =>
              Boolean(img && typeof img === "object" && typeof (img as { dataUrl?: unknown }).dataUrl === "string"),
          )
          .slice(0, 5);
        const rawDocs = Array.isArray(params.documents) ? params.documents : [];
        const documents = rawDocs
          .filter(
            (doc): doc is { name: string; mimeType?: string; dataBase64: string } =>
              Boolean(
                doc &&
                  typeof doc === "object" &&
                  typeof (doc as { name?: unknown }).name === "string" &&
                  typeof (doc as { dataBase64?: unknown }).dataBase64 === "string",
              ),
          )
          .slice(0, 5);
        const rawFallbacks = Array.isArray(params.fallbacks) ? params.fallbacks : [];
        const fallbacks = rawFallbacks
          .filter(
            (fb): fb is { providerId: string; model: string } =>
              Boolean(
                fb &&
                  typeof fb === "object" &&
                  typeof (fb as { providerId?: unknown }).providerId === "string" &&
                  typeof (fb as { model?: unknown }).model === "string",
              ),
          )
          .slice(0, 5);
        const sessionId = this.agents.start(
          {
            sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined,
            workspaceId,
            providerId: String(params.providerId),
            model: String(params.model),
            fallbacks: fallbacks.length ? fallbacks : undefined,
            turnTimeoutMs: typeof params.turnTimeoutMs === "number" ? params.turnTimeoutMs : undefined,
            maxRetries: typeof params.maxRetries === "number" ? params.maxRetries : undefined,
            message: String(params.message),
            images: images.length ? images : undefined,
            documents: documents.length ? documents : undefined,
            mode: params.mode === "plan" ? "plan" : "build",
            policyMode:
              params.policyMode === "turbo" || params.policyMode === "auto" || params.policyMode === "review"
                ? params.policyMode
                : "review",
            maxSteps: typeof params.maxSteps === "number" ? params.maxSteps : undefined,
            maxDurationMs: typeof params.maxDurationMs === "number" ? params.maxDurationMs : undefined,
            maxTokenBudget: typeof params.maxTokenBudget === "number" ? params.maxTokenBudget : undefined,
          },
          workspace,
        );
        return { sessionId };
      }
      case "agent.approve":
        return {
          ok: this.agents.approve(String(params.sessionId), String(params.callId), Boolean(params.approved)),
        };
      case "agent.cancel":
        return { ok: this.agents.cancel(String(params.sessionId)) };
      case "session.list":
        return this.db.listSessions();
      case "session.get": {
        const id = String(params.sessionId);
        return {
          session: this.db.getSession(id),
          messages: this.db.listMessages(id),
          toolCalls: this.db.listToolCalls(id),
          plan: this.db.getSessionPlan(id),
        };
      }
      case "session.delete":
        return { ok: this.db.deleteSession(String(params.sessionId)) };
      case "mcp.list": {
        if (typeof params.projectId === "string") {
          const project = this.db.getProject(params.projectId);
          if (project) return this.mcp.getHost(project.rootPath).listServers();
        }
        return [];
      }
      case "mcp.approve": {
        const name = String(params.serverName ?? "");
        const project = typeof params.projectId === "string" ? this.db.getProject(params.projectId) : undefined;
        if (!project) return { ok: false, servers: [] };
        const host = this.mcp.getHost(project.rootPath);
        const ok = host.approveServer(name);
        return { ok, servers: host.listServers() };
      }
      case "mcp.revoke": {
        const name = String(params.serverName ?? "");
        const project = typeof params.projectId === "string" ? this.db.getProject(params.projectId) : undefined;
        if (!project) return { ok: false, servers: [] };
        const host = this.mcp.getHost(project.rootPath);
        const ok = host.revokeServer(name);
        return { ok, servers: host.listServers() };
      }
      case "subagents.list":
        return this.subagents.list(typeof params.sessionId === "string" ? params.sessionId : undefined);
      case "subagents.kill":
        return { ok: await this.subagents.kill(String(params.subagentId)) };
      default:
        throw new Error(`Unknown method: ${request.method}`);
    }
  }
}
