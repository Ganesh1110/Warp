# code-agent

A local-first, model-independent AI coding assistant. One agent platform, two
interfaces: a desktop app and a VS Code extension. Both talk to the same local
daemon, which owns the model gateway, the execution runtime, permissions, and
sessions.

> **Design principle:** the model generates decisions; the execution runtime
> performs actions. Models never run shell commands directly — every action goes
> through a validated tool registry and the permission engine.

## Status

This repository is the runnable foundation of the platform. The core systems are
implemented and tested:

| Area                                                                  | Status               |
| --------------------------------------------------------------------- | -------------------- |
| Shared contracts (tools, events, provider types)                      | Implemented          |
| Permission engine (path containment, command analysis)                | Implemented + tested |
| Execution runtime (files, process manager, git, tool executor)        | Implemented + tested |
| Model gateway (Ollama, LM Studio, vLLM, OpenAI-compatible, InfoSpica) | Implemented          |
| Compatibility test suite + scoring                                    | Implemented + tested |
| Local daemon (HTTP + WebSocket JSON-RPC, SQLite, agent loop)          | Implemented + tested |
| Desktop app (Electron main/preload/renderer)                          | Scaffolded           |
| VS Code extension                                                     | Scaffolded           |
| CLI client                                                            | Scaffolded           |
| Python planning service (FastAPI)                                     | Stub                 |

## Quickstart

```bash
npm install
npm run typecheck
npm test

# Start the daemon (writes a token; pass --no-auth for local dev)
npm run daemon -- --no-auth --db ./data/code-agent.db
# or: npm run daemon -- --port 4319 --db ./data/code-agent.db
```

The daemon listens on `127.0.0.1:4319` by default. It exposes:

- `GET /health` — liveness.
- `GET /status` — workspaces and providers (token required unless `--no-auth`).
- `WS /?token=<token>` — JSON-RPC requests and `{ kind: "event" }` notifications.

### Register a provider

```bash
# Ollama (local)
curl -s http://127.0.0.1:11434/api/tags   # ensure Ollama is running

# Via CLI once the CLI is installed (apps/cli):
code-agent provider:register --json '{"id":"ollama","kind":"ollama","label":"Ollama","baseUrl":"http://127.0.0.1:11434","model":"llama3.1:8b"}'

# InfoSpica (hosted, OpenAI-compatible). Keep the key out of config:
#   set CODE_AGENT_SECRET_INFOSPICA and use "apiKeyRef":"secure-store:infospica"
code-agent provider:register --json '{"id":"infospica-gemma","kind":"infospica","label":"InfoSpica Gemma","baseUrl":"https://chatbot.infospica.in/v1","model":"gemma-4-12b-it","apiKeyRef":"secure-store:infospica"}'
```

### Run a task

```bash
code-agent task "Add an npm test script and verify it runs" --workspace . --provider ollama --model llama3.1:8b
```

### Check a model's agent compatibility

```bash
code-agent compat --provider ollama --model llama3.1:8b
# or from the monorepo:
npm run compat -- --kind ollama --model llama3.1:8b
```

## Repository layout

```
code-agent/
├── apps/
│   ├── desktop/            Electron + vanilla-JS renderer (thin WS client)
│   ├── vscode-extension/   Thin WS client for the IDE
│   └── cli/                Command-line JSON-RPC client
├── packages/
│   ├── agent-contracts/    Zod schemas + shared types
│   ├── permission-engine/  Policy + path/command evaluation
│   ├── execution-runtime/  FileTools, ProcessManager, GitManager, ToolExecutor
│   ├── model-adapters/     ModelProvider implementations + registry
│   └── compatibility-tests/ Runner + scoring
├── services/
│   ├── local-daemon/       HTTP+WS server, SQLite, agent loop
│   └── python-agent/       FastAPI planning stub
├── database/               schema.sql + migrations
├── tests/                  Integration tests
└── docs/                   Architecture, security, model compatibility
```

The desktop app, VS Code extension, and CLI are **not** part of the root npm
workspace so the core install stays light. Install them individually:

```bash
cd apps/desktop && npm install            # pulls Electron
cd apps/vscode-extension && npm install && npm run compile
cd apps/cli && npm install
```

## How a task flows

```
UI ──agent.start──▶ Daemon ──chat(tools)──▶ Model
                      │
                      ├─ tool call ─▶ Permission engine ─▶ Execution runtime
                      │                                   (fs / process / git)
                      └─ events ──▶ UI (streaming, approvals, terminal)
```

1. The daemon loads the session and builds a system prompt with the workspace.
2. The model returns either text or tool calls.
3. Each tool call is validated against a zod schema, evaluated by the permission
   engine, executed by the runtime, and the structured result is fed back.
4. The loop continues until the model stops calling tools or the step limit.
5. Events (tool start/finish, output deltas, terminal output, approval requests)
   stream to every connected client.

## Security model

- Daemon binds to loopback only and requires a per-process token.
- Filesystem tools refuse paths outside the workspace (symlinks resolved).
- Writes, installs, deletes, network access, and destructive commands default to
  "ask"; privilege escalation and secret reads default to "deny".
- Electron renderer runs with `contextIsolation`, `sandbox`, no Node integration,
  and a minimal preload bridge.
- API keys are referenced (`apiKeyRef`) and resolved from the environment /
  credential store — never persisted in provider config.

See `docs/security/README.md` for the full policy table.

## Roadmap (next slices)

- Replace the `child_process` terminal with a `node-pty` spawner for full TTYs.
- Git checkpoints/rollback wired into the UI.
- Session resume with full tool-call history reconstruction.
- MCP tool management and multi-agent/worktree support.
- Packaged installers and OS-level sandboxing.
