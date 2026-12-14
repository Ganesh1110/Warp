# Code Agent — Start Prompt

Copy everything below the line into an AI coding agent (or follow it manually) to
start this platform from a clean checkout. Replace `<WORKSPACE_PATH>` with the
project you want the agent to work on.

---

## Your task

You are starting the **Code Agent** platform: a local-first, model-independent AI
coding assistant. One daemon serves both a desktop app and a VS Code extension and
owns the model gateway, execution runtime, permissions, and sessions.

Do not let the model execute shell commands directly. All actions must flow
through the tool registry and permission engine in the daemon.

Execute the phases in order. Verify each check before moving on. Report the
actual command output, not assumptions.

## Phase 0 — Preconditions

- Node.js 22.5+ (24 recommended) — required for the built-in `node:sqlite`.
- `npm` and `git` on PATH.
- Optional: Ollama running at `http://127.0.0.1:11434`, or an OpenAI-compatible
  endpoint (LM Studio / vLLM / InfoSpica) with a base URL.

Confirm:

```bash
node -v && npm -v && git --version
```

## Phase 1 — Install and verify the core

```bash
npm install
npm run typecheck
npm test
```

Expected: typecheck passes and **21 tests pass**. If tests fail, stop and fix
before continuing.

## Phase 2 — Start the daemon

Leave this running in its own terminal:

```bash
npm run daemon -- --no-auth --db ./data/code-agent.db
```

Notes:
- The `--` is required so flags reach the daemon, not npm.
- `--no-auth` is for local development. Without it, the daemon prints an auth
  token; clients must set `CODE_AGENT_TOKEN` and connect with `?token=`.
- The SQLite "experimental" warning is harmless.

Verify:

```bash
curl -s http://127.0.0.1:4319/health   # {"ok":true,...}
curl -s http://127.0.0.1:4319/status   # workspaces + providers
```

## Phase 3 — Register a model provider

In a second terminal, install the CLI once:

```bash
cd apps/cli && npm install
```

Register exactly one provider:

```bash
# Ollama (local)
npm start -- provider:register --json '{"id":"ollama","kind":"ollama","label":"Ollama","baseUrl":"http://127.0.0.1:11434","model":"qwen2.5-coder"}'

# InfoSpica Gemma (hosted, OpenAI-compatible). Put the key in the environment:
#   export CODE_AGENT_SECRET_INFOSPICA=...
npm start -- provider:register --json '{"id":"infospica-gemma","kind":"infospica","label":"InfoSpica Gemma","baseUrl":"https://chatbot.infospica.in/v1","model":"gemma-4-12b-it","apiKeyRef":"secure-store:infospica"}'

# LM Studio / vLLM (OpenAI-compatible)
npm start -- provider:register --json '{"id":"lmstudio","kind":"lmstudio","label":"LM Studio","baseUrl":"http://127.0.0.1:1234/v1","model":"local-model"}'
```

Confirm and check health:

```bash
npm start -- provider:list
```

## Phase 4 — Gate the model on agent compatibility

Agent Mode is only allowed for models that pass. Run:

```bash
npm start -- compat --provider <PROVIDER_ID> --model <MODEL_ID>
```

Or from the repo root:

```bash
npm run compat -- --kind ollama --model qwen2.5-coder
```

Only proceed if the report level is `tool_compatible` or `agent_compatible`.
If the endpoint cannot call tools natively, do not interpret free text as
commands — mark it unsupported for autonomous mode.

## Phase 5 — Run a real task

```bash
npm start -- task "Inspect the project, add a test script if missing, run the tests, and report the actual result" --workspace <WORKSPACE_PATH> --provider <PROVIDER_ID> --model <MODEL_ID>
```

Watch for streamed tool activity and approval prompts. Approvals are requested
for writes, installs, deletes, and network access.

## Phase 6 — Start the interfaces (optional)

Desktop (Electron):

```bash
cd apps/desktop && npm install && npm start
# set CODE_AGENT_DAEMON_URL / CODE_AGENT_TOKEN first if not using --no-auth
```

VS Code extension:

```bash
cd apps/vscode-extension && npm install && npm run compile
# then run the extension host (F5) or package it
```

Both are thin clients of the same daemon.

## Acceptance checks

- `/health` returns ok and `/status` lists the registered provider.
- `tools.list` returns 14 tools.
- `compat.run` returns a report with a capability level.
- A task creates/modifies files in `<WORKSPACE_PATH>` and a `run_tests`/`run_build`
  call returns a real exit code.
- A dangerous command (e.g. `sudo`, recursive delete) is denied or asks first.
- Cancelling a task stops running processes.

## Guardrails

- Bind loopback only; keep token auth on outside local dev.
- Never persist API keys — use `apiKeyRef` and environment/credential store.
- Workspace-bound filesystem access only; symlinks are resolved and checked.
- Do not treat a successful chat response as proof of tool compatibility.

## If you plan to continue development

Work in this order (highest leverage first):

1. Swap the `child_process` terminal for a `node-pty` spawner.
2. Git checkpoints/rollback wired into the UI.
3. Session resume with full tool-call history reconstruction.
4. Exercise provider adapters against live Gemma/Qwen endpoints and record scores.
5. MCP management, multi-agent/worktrees, packaged installers.
