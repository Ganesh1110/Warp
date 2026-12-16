<p align="center">
  <img src="apps/desktop/build/logo.svg" alt="Warp Logo" width="88" height="88" />
</p>

<h1 align="center">Warp</h1>

<p align="center">
  <strong>Local-first, model-independent AI coding workspace.</strong><br />
  One local daemon. Desktop IDE, VS Code extension, and CLI — bring your own local or cloud models with full permission control.
</p>

---

## Why Warp?

> **Design principle:** the model generates decisions; the execution runtime performs actions. Models never run shell commands directly — every action passes through a validated tool registry and the permission engine.

- **Model-independent**: Connect **Ollama**, **LM Studio**, **vLLM**, **OpenAI-compatible**, or **InfoSpica** providers — switch models per workspace or task without vendor lock-in.
- **Local-first daemon**: A single loopback HTTP + WebSocket JSON-RPC daemon (`127.0.0.1:4319`) backed by SQLite owns sessions, workspaces, tools, and permissions.
- **Full Desktop IDE**: Multi-view Electron workspace (**Projects**, **Agent**, **Split**, **Editor**, **Control**, **Changes**, **Knowledge**, **Models**), integrated terminal, file `@`-mentions, PDF/DOCX/XLSX/image attachments, git checkpoints, and auto-updates.
- **Permissioned Execution**: Path-contained filesystem tools, command analysis, and interactive approval cards before writes, installs, or destructive operations.
- **Extensible**: Supports MCP servers (`mcp_config.json`), custom skills/rules, and isolated git-worktree subagents.

---

## Platform Status

| Component | Description | Status |
| --- | --- | --- |
| **Desktop App** (`apps/desktop`) | Electron IDE with bundled daemon & auto-updater | Active |
| **Local Daemon** (`services/local-daemon`) | HTTP + WS JSON-RPC server, SQLite, agent loop, MCP host | Implemented + tested |
| **Permission Engine** (`packages/permission-engine`) | Workspace path containment & command policy engine | Implemented + tested |
| **Execution Runtime** (`packages/execution-runtime`) | File tools, process manager, git snapshots, tool executor | Implemented + tested |
| **Model Gateway** (`packages/model-adapters`) | Ollama, LM Studio, vLLM, OpenAI-compatible, InfoSpica | Implemented + tested |
| **Compatibility Suite** (`packages/compatibility-tests`) | Automated tool-calling benchmark & scoring | Implemented + tested |
| **VS Code Extension** (`apps/vscode-extension`) | IDE client connected to the local daemon | Scaffolded |
| **CLI Client** (`apps/cli`) | Command-line JSON-RPC client | Scaffolded |

---

## Quickstart

### 1. Download Desktop Installer
Grab the latest macOS (`.dmg` / `.zip`), Windows (`.exe`), or Linux (`.AppImage` / `.deb` / `.tar.gz`) release from [GitHub Releases](https://github.com/Ganesh1110/Warp/releases).

### 2. Run from Source

```bash
git clone https://github.com/Ganesh1110/Warp.git
cd Warp

npm install
npm run typecheck
npm test

# Start the local daemon (dev mode)
npm run daemon -- --no-auth --db ./data/code-agent.db
```

To launch the **Warp Desktop App** in development:

```bash
cd apps/desktop
npm install
npm start
```

To build desktop installers locally:

```bash
cd apps/desktop
npm run dist:mac    # or dist:win / dist:linux
```

---

## Registering a Provider

```bash
# Ollama (local)
curl -s http://127.0.0.1:11434/api/tags

code-agent provider:register --json '{"id":"ollama","kind":"ollama","label":"Ollama","baseUrl":"http://127.0.0.1:11434","model":"llama3.1:8b"}'

# OpenAI-compatible / InfoSpica (keep keys in env, never in config)
code-agent provider:register --json '{"id":"infospica-gemma","kind":"infospica","label":"InfoSpica Gemma","baseUrl":"https://chatbot.infospica.in/v1","model":"gemma-4-12b-it","apiKeyRef":"secure-store:infospica"}'
```

You can also add and manage providers directly from **Settings → Providers & Keys** in the Warp desktop app.

### Check Model Compatibility

```bash
npm run compat -- --kind ollama --model llama3.1:8b
```

---

## How a Task Flows

```
UI ──agent.start──▶ Daemon ──chat(tools)──▶ Model
                      │
                      ├─ tool call ─▶ Permission engine ─▶ Execution runtime
                      │                                   (fs / process / git)
                      └─ events ──▶ UI (streaming, approvals, terminal)
```

1. The daemon loads the session, workspace context, and customizations (rules, skills, MCP tools).
2. The model returns text or structured tool calls.
3. Each tool call is validated against a Zod schema, checked by the permission engine, and executed by the runtime (with interactive user approval when required).
4. Events stream in real time (`agent.output.delta`, `agent.tool.started`, `terminal.output`, approval requests) to all connected clients.

---

## Security Model

- **Loopback-only daemon**: Binds to `127.0.0.1` and requires a per-process auth token.
- **Path containment**: Filesystem tools resolve symlinks and block reads/writes outside the active workspace.
- **Default-safe policies**: Writes, package installs, deletes, and network/destructive commands default to `"ask"`; privilege escalation and secret reads default to `"deny"`.
- **Sandboxed UI**: Electron renderer runs with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, and a minimal preload bridge.
- **Secret isolation**: API keys use `apiKeyRef` resolved from environment/secure store and are never persisted in provider configs.

---

## Repository Layout

```
Warp/
├── apps/
│   ├── desktop/            Electron desktop IDE & bundled daemon
│   ├── vscode-extension/   VS Code extension client
│   └── cli/                Command-line JSON-RPC client
├── packages/
│   ├── agent-contracts/    Zod schemas & shared contracts
│   ├── permission-engine/  Policy & path/command evaluation
│   ├── execution-runtime/  FileTools, ProcessManager, GitManager, ToolExecutor
│   ├── model-adapters/     ModelProvider implementations & registry
│   └── compatibility-tests/ Model tool-calling benchmark & scoring
├── services/
│   ├── local-daemon/       HTTP + WS server, SQLite, agent loop, MCP host
│   └── python-agent/       FastAPI planning service stub
├── database/               SQLite schema & migrations
├── tests/                  Integration & E2E tests
└── docs/                   Architecture, security, and design docs
```
