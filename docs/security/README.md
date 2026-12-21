# Security model

The daemon is the security boundary. Models do not execute anything directly;
they emit tool calls that are validated and permission-checked.

## Network

- Bind to `127.0.0.1` only.
- Require a per-process token (generated at startup or `CODE_AGENT_TOKEN`).
- Clients authenticate with `?token=` or `Authorization: Bearer`.
- `--no-auth` exists for local development and should not be used for shared
  machines.

## Filesystem

- `FileTools` resolves symlinks and refuses any path outside the workspace root.
- Reads inside the workspace are allowed by default.

## Default policy

| Action | Default |
| --- | --- |
| Read files inside workspace | allow |
| Search workspace | allow |
| Edit workspace files | ask |
| Run tests/build | allow (then command rules apply) |
| Install dependencies | ask |
| Delete files | ask |
| Access outside workspace | ask |
| Privilege escalation (`sudo`, `runas`) | deny |
| Read secrets / credentials | deny |
| Pipe remote content to a shell | deny |
| System power commands | deny |
| Network access | ask |

Command rules are defined in `packages/permission-engine/src/index.ts`
(`COMMAND_RULES`). Policies are per-permission and can be overridden per
runtime via `ToolExecutorOptions.policy`.

## Approvals

When a decision is `ask`, the agent loop emits `agent.awaiting_approval` and
waits for `agent.approve` (`{ sessionId, callId, approved }`). Unanswered
requests time out to **denied**.

## MCP Server Lifecycle Security

Workspace `mcp_config.json` configurations are treated as **untrusted by default**:

- **No unapproved eager startup**: `connectEagerServers()` skips any server that has not been explicitly approved, **including in `turbo` mode**.
- **OS sandbox isolation**: `StdioMcpClient.connect()` wraps stdio MCP servers via `wrapSandboxedCommand()` (default `allowNetwork: false`, `trustLevel: "untrusted"` — failing closed when no OS sandbox backend is available).
- **Environment scrubbing**: Spawned MCP servers, terminals, `rg`, and agent commands receive only `buildSanitizedEnv(process.env, overrides)` — daemon secrets and tokens are never inherited.
- **Host-boundary enforcement**: `McpHost.callTool()`, `listResources()`, and `readResource()` reject unapproved servers independently of the caller.
- **Explicit startup & per-tool approval**: Before starting an unapproved MCP server, `AgentLoop` requests approval displaying the executable, arguments, working directory (`cwd`), and environment override keys, followed by per-tool approval.
- **Configuration fingerprinting**: Approvals are bound to a fingerprint of `{ command, args, env, allowNetwork, trustLevel, cwd }`. Any edit invalidates the previous approval and closes the old process.
- **Workspace isolation & async process-tree cleanup**: `McpHostRegistry` isolates MCP hosts per canonicalized workspace path. `DaemonServer.stop()` awaits `closeAllAsync()` (POSIX process-group `SIGTERM` → `SIGKILL`; Windows `taskkill /T /F`).

## Subagent Policy Inheritance

- `inherit`-mode subagents are strictly read-only (`fs.write: deny`, `process.exec: deny`, `git.write: deny`, `net.access: deny`).
- `branch`-mode subagents run in an isolated git worktree with child workspace ownership (`<parentWorkspaceId>:sub:<id>`) and inherit the parent session's `policyMode` (`review` denies writes & exec; `auto` allows worktree writes but denies exec; only `turbo` allows both).
- Subagents enforce `maxDepth`, `maxDurationMs`, `maxTokenBudget`, runtime tool allowlists (stripping `delegate_task` and `invoke_subagent`), and recursive parent→child tree cancellation. All subagent processes are stopped before worktree removal.

## OS Sandbox Backends & Trust Levels

- **macOS (`darwin`)**: `/usr/bin/sandbox-exec` (Seatbelt) — denies filesystem writes outside workspace/`/tmp`/`/dev`, denies reads of sensitive credential paths (`~/.ssh`, `~/.aws`, `~/.gnupg`, `Library/Keychains`, `~/.npmrc`, `~/.netrc`, etc.), and denies outbound network when `allowNetwork: false`. Nested Seatbelt execution fails closed (`sandbox_apply: Operation not permitted`).
- **Linux (`linux`)**: `/usr/bin/bwrap` (Bubblewrap) — mounts `--ro-bind / /`, `--dev /dev`, and `--tmpfs /tmp` **before** binding the workspace root so `/tmp` workspaces remain visible, masks sensitive credential paths with `--tmpfs`/`/dev/null` **after** binding the workspace, enables `--die-with-parent`, and adds `--unshare-net` when `allowNetwork: false`.
- **Windows (`win32`)**: No OS-level filesystem/network sandbox (`backend: "none"`). `untrusted` and `restricted` workspaces **fail closed**; only explicitly marked `trusted` workspaces execute commands (reported honestly as `sandboxed: false`).

## Electron

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The preload exposes only the minimal `window.codeAgent` IPC bridge (`getConfig`, `selectDirectory`, updater status/actions, `confirmUninstall`, `performUninstall`).
- Electron passes the daemon auth token via `CODE_AGENT_TOKEN` environment variable (cleared immediately by the daemon on startup, never passed in `--token` argv) and masks it in logs.
- `performUninstall()` awaits `stopBundledDaemonAsync()` before removing SQLite DB/WAL/SHM files.

## Secrets

Provider config stores `apiKeyRef`, never the key. `SecretStore` backs `secure-store:*` with OS-native secure storage:
- macOS: Keychain via `/usr/bin/security -i` (stdin, never `-w` argv).
- Linux: Secret Service via `secret-tool`.
- Windows: DPAPI-encrypted `secrets.dpapi.json`.
- Fallback: session-only in-memory storage (never writes plaintext to disk).

Legacy plaintext `secrets.json` files are migrated automatically with rollback on mid-way failure and deleted only after confirmed persistent migration.
