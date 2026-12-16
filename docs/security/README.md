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

- **No unapproved eager startup**: `connectEagerServers()` skips any server that has not been explicitly approved (except in explicit `turbo` mode).
- **Host-boundary enforcement**: `McpHost.callTool()`, `listResources()`, and `readResource()` reject unapproved servers independently of the caller.
- **Explicit startup & per-tool approval**: Before starting an unapproved MCP server, `AgentLoop` requests approval displaying the executable, arguments, working directory (`cwd`), and environment override keys, followed by per-tool approval.
- **Configuration fingerprinting**: Approvals are bound to a fingerprint of `{ command, args, env, cwd }`. Any edit to `mcp_config.json` invalidates the previous approval and closes the old process.
- **Workspace isolation & process-tree cleanup**: `McpHostRegistry` isolates MCP hosts per canonicalized workspace path. Revoking a server or closing a workspace terminates the server process tree (POSIX process-group `SIGTERM` with `SIGKILL` fallback; `taskkill /T /F` on Windows).

## Subagent Policy Inheritance

- `inherit`-mode subagents are strictly read-only (`fs.write: deny`, `process.exec: deny`, `git.write: deny`, `net.access: deny`).
- `branch`-mode subagents run in an isolated git worktree with child workspace ownership (`<parentWorkspaceId>:sub:<id>`) and inherit the parent session's `policyMode` (`review` denies writes & exec; `auto` allows worktree writes but denies exec; only `turbo` allows both). All subagent processes are stopped on completion or `kill()`.

## Electron

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The preload exposes only the minimal `window.codeAgent` IPC bridge (`getConfig`, `selectDirectory`, updater status/actions, uninstall).
- All privileged work happens in the daemon, not the renderer.

## Secrets

Provider config stores `apiKeyRef`, never the key. Resolution:

- `env:NAME` → `process.env.NAME`
- `secure-store:infospica` → `process.env.CODE_AGENT_SECRET_INFOSPICA`

Production should back this with the OS credential store (Keychain / Credential
Manager).

## Limitations

Working-directory restrictions are not a sandbox. Add OS-level sandboxing or
containers before running untrusted models/commands at scale.
