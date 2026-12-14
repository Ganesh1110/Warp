# Architecture

One agent platform, two interfaces. The desktop app and VS Code extension are
thin clients of a shared local daemon. This prevents two divergent agent
implementations.

## Components

| Layer | Code | Responsibility |
| --- | --- | --- |
| Contracts | `packages/agent-contracts` | Tool schemas, event types, provider/message types |
| Permissions | `packages/permission-engine` | Policy evaluation, path containment, command analysis |
| Execution runtime | `packages/execution-runtime` | File tools, process manager, git, tool executor |
| Model gateway | `packages/model-adapters` | Provider adapters + registry |
| Compatibility | `packages/compatibility-tests` | Test runner, scoring, capability levels |
| Daemon | `services/local-daemon` | HTTP+WS JSON-RPC, SQLite, agent loop |
| Desktop | `apps/desktop` | Electron shell, WS client UI |
| VS Code | `apps/vscode-extension` | Commands, WS client |
| CLI | `apps/cli` | JSON-RPC client |
| Python service | `services/python-agent` | Planning stub (delegates execution to daemon) |

## The core loop

The daemon — not a prompt — owns the loop:

```
request → plan context → model decides → validate tool call →
permission check → execute → feed result back → repeat → verify → report
```

`AgentLoop` (`services/local-daemon/src/agent-loop.ts`) drives this. It:

1. Builds a system prompt describing the workspace and rules.
2. Calls `provider.chat(messages, { tools })`.
3. Emits `agent.output.delta` for text.
4. For each tool call: emits `agent.tool.started`, runs `ToolExecutor.execute`,
   emits `agent.tool.finished`, and appends the structured result as a `tool`
   message.
5. Stops on no tool calls, on cancellation, or at the step limit.

## Why a Node.js daemon

Electron and the VS Code extension host are both JavaScript runtimes. A shared
Node daemon can own terminal lifecycle, filesystem access, git, model
connections, and permission enforcement in one place. The Python planning
service, where reused, must request actions through the daemon rather than
executing them itself.

## Communication

- WebSocket JSON-RPC for requests and streaming.
- Request: `{ "id": 1, "method": "agent.start", "params": { ... } }`.
- Response: `{ "id": 1, "result": { ... } }` or `{ "id": 1, "error": { "message": ... } }`.
- Events: unsolicited `{ "kind": "event", "event": { "event": "agent.tool.started", ... } }`.

### Methods

`ping`, `status`, `tools.list`, `workspace.open`, `workspace.list`,
`provider.register`, `provider.list`, `provider.health`, `model.list`,
`compat.run`, `agent.start`, `agent.approve`, `agent.cancel`,
`session.list`, `session.get`.

### Events

`agent.started`, `agent.output.delta`, `agent.tool.started`,
`agent.tool.finished`, `agent.awaiting_approval`, `terminal.output`,
`agent.completed`, `agent.error`.

## Data model

SQLite (`database/schema.sql`): `projects`, `workspaces`, `sessions`,
`messages`, `tasks`, `todos`, `tool_calls`, `processes`, `providers`, `models`,
`compatibility_runs`, `approvals`, `checkpoints`, `project_memory`. Large
terminal output should be stored separately with a reference.

## Replacing the agent engine

`AgentLoop` is deliberately small and adapter-friendly. To reuse an external
engine, treat it as a provider of decisions and route every action back through
`ToolExecutor`. A benchmark harness can run identical tasks and tool policies
against this runtime and an external engine.
