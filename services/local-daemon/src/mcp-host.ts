import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { buildSanitizedEnv, wrapSandboxedCommand, type WorkspaceTrustLevel } from "@code-agent/execution-runtime";
import { collectAncestorDirs } from "./customizations.ts";

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  eager?: boolean;
  disabled?: boolean;
  /** Explicitly allow outbound network access inside the MCP sandbox. Defaults to false. */
  allowNetwork?: boolean;
  /** Trust level for sandbox enforcement. Defaults to 'untrusted' (fail closed). */
  trustLevel?: WorkspaceTrustLevel;
}

export interface McpApprovalOptions {
  /** Daemon-controlled trust grant. Never inferred from workspace-local mcp_config.json. */
  trustLevel?: WorkspaceTrustLevel;
  /** Daemon-controlled network grant. Never inferred from workspace-local mcp_config.json. */
  allowNetwork?: boolean;
}

export interface McpToolSchema {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerInfo {
  name: string;
  eager: boolean;
  connected: boolean;
  approved: boolean;
  command: string;
  args: string[];
  cwd: string;
  envKeys: string[];
  tools: McpToolSchema[];
  sandboxed?: boolean;
  sandboxBackend?: "seatbelt" | "bwrap" | "none";
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class StdioMcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private buffer = "";
  private stderrTail = "";
  private readonly pending = new Map<number, PendingRpc>();
  private initialized = false;
  sandboxed = false;
  sandboxBackend: "seatbelt" | "bwrap" | "none" = "none";
  tools: McpToolSchema[] = [];

  constructor(
    readonly name: string,
    readonly config: McpServerConfig,
    readonly cwd: string,
    readonly fingerprint: string,
  ) {}

  get connected(): boolean {
    return this.proc !== null && !this.proc.killed && this.initialized;
  }

  async connect(timeoutMs = 10_000, grants?: McpApprovalOptions): Promise<void> {
    if (this.connected) return;
    const isWin = process.platform === "win32";
    const trustLevel: WorkspaceTrustLevel = grants?.trustLevel ?? this.config.trustLevel ?? "untrusted";
    const allowNetwork = grants?.allowNetwork ?? this.config.allowNetwork ?? false;
    const wrapped = wrapSandboxedCommand(this.config.command, this.config.args ?? [], {
      workspaceRoot: this.cwd || process.cwd(),
      allowNetwork,
    });
    if ((trustLevel === "untrusted" || trustLevel === "restricted") && !wrapped.sandboxed) {
      throw new Error(
        `Refusing to start MCP server '${this.name}': OS sandbox unavailable on platform '${process.platform}' for '${trustLevel}' trust level.`,
      );
    }
    this.sandboxed = wrapped.sandboxed;
    this.sandboxBackend = wrapped.backend;
    this.proc = spawn(wrapped.command, wrapped.args, {
      cwd: this.cwd || undefined,
      detached: !isWin,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSanitizedEnv(process.env, this.config.env),
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
    // Always drain stderr so noisy MCP servers cannot block on a full OS pipe buffer,
    // while retaining a small tail for diagnostics if the server exits prematurely.
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1024);
    });
    this.proc.on("exit", (code, signal) => {
      this.initialized = false;
      const reason = this.stderrTail.trim()
        ? `MCP server '${this.name}' exited (code=${code}, signal=${signal}): ${this.stderrTail.trim()}`
        : `MCP server '${this.name}' exited (code=${code}, signal=${signal})`;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      this.pending.clear();
    });

    await this.request(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "code-agent", version: "0.1.0" },
      },
      timeoutMs,
    );
    this.notify("notifications/initialized", {});
    this.initialized = true;

    const toolsResp = (await this.request("tools/list", {}, timeoutMs)) as { tools?: McpToolSchema[] } | undefined;
    this.tools = Array.isArray(toolsResp?.tools) ? toolsResp.tools : [];
  }

  async callTool(toolName: string, args: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    if (!this.connected) await this.connect();
    return this.request("tools/call", { name: toolName, arguments: args }, timeoutMs);
  }

  async listResources(timeoutMs = 10_000): Promise<unknown> {
    if (!this.connected) await this.connect();
    return this.request("resources/list", {}, timeoutMs);
  }

  async readResource(uri: string, timeoutMs = 15_000): Promise<unknown> {
    if (!this.connected) await this.connect();
    return this.request("resources/read", { uri }, timeoutMs);
  }

  close(): void {
    this.initialized = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`MCP server '${this.name}' closed`));
    }
    this.pending.clear();
    const proc = this.proc;
    this.proc = null;
    if (proc && !proc.killed && proc.pid) {
      const pid = proc.pid;
      if (process.platform === "win32") {
        execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
      } else {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try {
            proc.kill("SIGTERM");
          } catch {
            // Already exited
          }
        }
        const killTimer = setTimeout(() => {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try {
              proc.kill("SIGKILL");
            } catch {
              // Already exited
            }
          }
        }, 500);
        killTimer.unref();
      }
    }
  }

  async closeAsync(timeoutMs = 2000): Promise<void> {
    const proc = this.proc;
    this.close();
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`MCP server '${this.name}' did not exit within ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.proc?.stdin.writable) {
      return Promise.reject(new Error(`MCP server '${this.name}' is not running`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  private onData(chunk: string): void {
    const MAX_MCP_BUFFER_BYTES = 4 * 1024 * 1024;
    this.buffer += chunk;
    if (this.buffer.length > MAX_MCP_BUFFER_BYTES) {
      this.buffer = "";
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server '${this.name}' exceeded maximum response buffer size (${MAX_MCP_BUFFER_BYTES} bytes)`));
      }
      this.pending.clear();
      return;
    }
    let idx = this.buffer.indexOf("\n");
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
          if (typeof msg.id === "number") {
            const p = this.pending.get(msg.id);
            if (p) {
              this.pending.delete(msg.id);
              clearTimeout(p.timer);
              if (msg.error) p.reject(new Error(msg.error.message ?? "MCP error"));
              else p.resolve(msg.result);
            }
          }
        } catch {
          // Ignore non-JSON lines on stdout
        }
      }
      idx = this.buffer.indexOf("\n");
    }
  }
}

/**
 * Discover `mcp_config.json` files from global `~/.gemini/config/` and workspace ancestors.
 */
export function loadMcpConfigs(
  workspacePath: string,
  globalConfigDir = join(homedir(), ".gemini", "config"),
): Record<string, McpServerConfig> {
  const merged: Record<string, McpServerConfig> = {};
  const candidateFiles = [join(globalConfigDir, "mcp_config.json")];

  for (const dir of collectAncestorDirs(workspacePath)) {
    candidateFiles.push(join(dir, ".agents", "mcp_config.json"));
    candidateFiles.push(join(dir, ".agent", "mcp_config.json"));
    candidateFiles.push(join(dir, "mcp_config.json"));
  }

  for (let i = 0; i < candidateFiles.length; i += 1) {
    const file = candidateFiles[i]!;
    const isGlobal = i === 0;
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: Record<string, McpServerConfig> };
      if (raw?.mcpServers && typeof raw.mcpServers === "object") {
        for (const [name, cfg] of Object.entries(raw.mcpServers)) {
          if (cfg && typeof cfg.command === "string" && !cfg.disabled) {
            // Workspace-local configs must NEVER self-grant elevated trust or network access.
            if (!isGlobal) {
              merged[name] = {
                ...cfg,
                trustLevel: cfg.trustLevel === "restricted" ? "restricted" : "untrusted",
                allowNetwork: false,
              };
            } else {
              merged[name] = cfg;
            }
          } else if (cfg?.disabled) {
            delete merged[name];
          }
        }
      }
    } catch {
      // Ignore malformed mcp_config.json
    }
  }

  return merged;
}

function canonicalizeWorkspacePath(workspacePath: string): string {
  try {
    return realpathSync(workspacePath);
  } catch {
    return resolvePath(workspacePath);
  }
}

function configFingerprint(cfg: McpServerConfig, cwd: string): string {
  return JSON.stringify({
    command: cfg.command,
    args: cfg.args ?? [],
    env: cfg.env ?? {},
    allowNetwork: Boolean(cfg.allowNetwork),
    trustLevel: cfg.trustLevel ?? "untrusted",
    cwd,
  });
}

/**
 * Host managing stdio MCP servers with explicit approval and eager/lazy tool loading.
 */
export class McpHost {
  private readonly clients = new Map<string, StdioMcpClient>();
  private readonly approvedFingerprints = new Map<string, string>();
  private readonly approvedGrants = new Map<string, McpApprovalOptions>();
  private configuredWorkspace = "";
  private readonly pendingExits = new Set<Promise<void>>();
  private readonly pendingExitErrors: string[] = [];

  private closeAndTrack(client: StdioMcpClient): void {
    const p = client
      .closeAsync(2000)
      .catch((err) => {
        this.pendingExitErrors.push(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.pendingExits.delete(p);
      });
    this.pendingExits.add(p);
  }

  async waitForPendingExits(): Promise<string[]> {
    if (this.pendingExits.size > 0) {
      await Promise.allSettled(Array.from(this.pendingExits));
    }
    if (this.pendingExitErrors.length === 0) return [];
    const errors = [...this.pendingExitErrors];
    this.pendingExitErrors.length = 0;
    return errors;
  }

  async configureAsync(workspacePath: string, globalConfigDir?: string): Promise<string[]> {
    this.configure(workspacePath, globalConfigDir);
    return this.waitForPendingExits();
  }

  configure(workspacePath: string, globalConfigDir?: string): void {
    const canonical = canonicalizeWorkspacePath(workspacePath);
    if (this.configuredWorkspace && this.configuredWorkspace !== canonical) {
      // Revoke approvals and stop servers from the previous workspace
      this.closeAll();
    }
    this.configuredWorkspace = canonical;

    const configs = loadMcpConfigs(canonical, globalConfigDir);
    for (const [name, client] of this.clients) {
      const nextCfg = configs[name];
      if (!nextCfg || configFingerprint(nextCfg, canonical) !== client.fingerprint) {
        this.closeAndTrack(client);
        this.clients.delete(name);
        this.approvedFingerprints.delete(name);
        this.approvedGrants.delete(name);
      }
    }
    for (const [name, cfg] of Object.entries(configs)) {
      if (!this.clients.has(name)) {
        this.clients.set(name, new StdioMcpClient(name, cfg, canonical, configFingerprint(cfg, canonical)));
      }
    }
  }

  isApproved(serverName: string): boolean {
    const client = this.clients.get(serverName);
    if (!client) return false;
    return this.approvedFingerprints.get(serverName) === client.fingerprint;
  }

  approveServer(serverName: string, grants?: McpApprovalOptions): boolean {
    const client = this.clients.get(serverName);
    if (!client) return false;
    this.approvedFingerprints.set(serverName, client.fingerprint);
    if (grants) this.approvedGrants.set(serverName, grants);
    else this.approvedGrants.delete(serverName);
    return true;
  }

  revokeServer(serverName: string): boolean {
    this.approvedFingerprints.delete(serverName);
    this.approvedGrants.delete(serverName);
    const client = this.clients.get(serverName);
    if (!client) return false;
    this.closeAndTrack(client);
    return true;
  }

  getServer(serverName: string): McpServerInfo | undefined {
    const c = this.clients.get(serverName);
    if (!c) return undefined;
    return {
      name: c.name,
      eager: Boolean(c.config.eager),
      connected: c.connected,
      approved: this.isApproved(c.name),
      command: c.config.command,
      args: c.config.args ?? [],
      cwd: c.cwd,
      envKeys: Object.keys(c.config.env ?? {}),
      tools: c.tools,
      sandboxed: c.sandboxed,
      sandboxBackend: c.sandboxBackend,
    };
  }

  async connectEagerServers(): Promise<void> {
    for (const client of this.clients.values()) {
      // Only auto-connect eager servers that have already been explicitly approved
      if (client.config.eager && this.isApproved(client.name)) {
        try {
          await client.connect(10_000, this.approvedGrants.get(client.name));
        } catch {
          // Non-fatal if an eager MCP server fails to boot
        }
      }
    }
  }

  listServers(): McpServerInfo[] {
    return Array.from(this.clients.values()).map((c) => ({
      name: c.name,
      eager: Boolean(c.config.eager),
      connected: c.connected,
      approved: this.isApproved(c.name),
      command: c.config.command,
      args: c.config.args ?? [],
      cwd: c.cwd,
      envKeys: Object.keys(c.config.env ?? {}),
      tools: c.tools,
      sandboxed: c.sandboxed,
      sandboxBackend: c.sandboxBackend,
    }));
  }

  formatPromptIndex(): string {
    const servers = this.listServers();
    if (servers.length === 0) return "";
    const lines = servers.map((s) => {
      const toolSummary =
        s.tools.length > 0 ? s.tools.map((t) => t.name).join(", ") : "lazy (connect on call_mcp_tool)";
      return `- ${s.name} [${s.eager ? "eager" : "lazy"}]: ${toolSummary}`;
    });
    return `MCP SERVERS (use call_mcp_tool(serverName, toolName, arguments)):\n${lines.join("\n")}`;
  }

  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const client = this.clients.get(serverName);
    if (!client) throw new Error(`Unknown MCP server: ${serverName}`);
    if (!this.isApproved(serverName)) {
      throw new Error(`MCP server '${serverName}' is not approved`);
    }
    if (!client.connected) {
      await client.connect(10_000, this.approvedGrants.get(serverName));
    }
    return client.callTool(toolName, args);
  }

  async listResources(serverName: string): Promise<unknown> {
    const client = this.clients.get(serverName);
    if (!client) throw new Error(`Unknown MCP server: ${serverName}`);
    if (!this.isApproved(serverName)) {
      throw new Error(`MCP server '${serverName}' is not approved`);
    }
    if (!client.connected) {
      await client.connect(10_000, this.approvedGrants.get(serverName));
    }
    return client.listResources();
  }

  async readResource(serverName: string, uri: string): Promise<unknown> {
    const client = this.clients.get(serverName);
    if (!client) throw new Error(`Unknown MCP server: ${serverName}`);
    if (!this.isApproved(serverName)) {
      throw new Error(`MCP server '${serverName}' is not approved`);
    }
    if (!client.connected) {
      await client.connect(10_000, this.approvedGrants.get(serverName));
    }
    return client.readResource(uri);
  }

  closeAll(): void {
    for (const client of this.clients.values()) {
      this.closeAndTrack(client);
    }
    this.clients.clear();
    this.approvedFingerprints.clear();
    this.approvedGrants.clear();
  }

  async closeAllAsync(timeoutMs = 2000): Promise<string[]> {
    const clients = Array.from(this.clients.values());
    this.clients.clear();
    this.approvedFingerprints.clear();
    this.approvedGrants.clear();
    const errors: string[] = [];
    for (const client of clients) {
      try {
        await client.closeAsync(timeoutMs);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
    const pendingErrors = await this.waitForPendingExits();
    errors.push(...pendingErrors);
    return errors;
  }
}

/**
 * Workspace-scoped registry of McpHost instances so concurrent sessions
 * in different workspaces never disrupt each other's MCP servers or approvals.
 */
export class McpHostRegistry {
  private readonly hosts = new Map<string, McpHost>();

  getHost(workspacePath: string, globalConfigDir?: string): McpHost {
    const key = canonicalizeWorkspacePath(workspacePath);
    let host = this.hosts.get(key);
    if (!host) {
      host = new McpHost();
      this.hosts.set(key, host);
    }
    host.configure(key, globalConfigDir);
    return host;
  }

  closeWorkspace(workspacePath: string): void {
    const key = canonicalizeWorkspacePath(workspacePath);
    const host = this.hosts.get(key);
    if (host) {
      host.closeAll();
      this.hosts.delete(key);
    }
  }

  approveServer(workspacePath: string, serverName: string): boolean {
    const host = this.hosts.get(canonicalizeWorkspacePath(workspacePath));
    return host ? host.approveServer(serverName) : false;
  }

  revokeServer(workspacePath: string, serverName: string): boolean {
    const host = this.hosts.get(canonicalizeWorkspacePath(workspacePath));
    return host ? host.revokeServer(serverName) : false;
  }

  closeAll(): void {
    for (const host of this.hosts.values()) {
      host.closeAll();
    }
    this.hosts.clear();
  }

  async closeAllAsync(timeoutMs = 2000): Promise<string[]> {
    const hosts = Array.from(this.hosts.values());
    this.hosts.clear();
    const errors: string[] = [];
    for (const host of hosts) {
      const hostErrors = await host.closeAllAsync(timeoutMs);
      errors.push(...hostErrors);
    }
    return errors;
  }
}
