# Reliability & Test Foundation — Design Spec

Date: 2026-12-21
Status: Approved (pending spec review)
Sub-project: **A** of the six-part roadmap toward medium-edition parity with
Codex / Antigravity (A: Reliability & Test Foundation; B: Tool Ecosystem;
C: Editor Intelligence; D: Multi-agent & Browser Automation; E: First-class
Clients; F: Polish & Production UX)

## 1. Summary

The repo already has substantial coverage (~35 test files, ~5,200 lines) and a
working 3-OS CI matrix, so the primary gap is not "missing tests". The gap is
**infrastructure and confidence**: there is no linting, no coverage
measurement or gate, no separation between unit/integration/E2E layers, no
structured logging or error taxonomy in the daemon, and CI installs are
uncached/duplicated.

This sub-project establishes that foundation:

- a new shared `@code-agent/observability` package (leveled JSON logger with
  secret redaction + rotating local log file, and a typed error taxonomy),
- root Biome lint/format tooling,
- Vitest projects splitting unit / integration / E2E with a blocking coverage
  gate,
- a headless daemon E2E harness with a deterministic fake model provider,
- a dedicated, hardened `ci.yml` workflow.

## 2. Goals

- Introduce a single source of truth for diagnostic logging and error codes,
  reusable by the daemon today and the CLI / VS Code extension later.
- Measure coverage with a moderate, blocking gate: global floor plus a higher
  floor on security-critical packages.
- Split tests into `unit`, `integration`, and `e2e` projects with distinct npm
  scripts; `npm test` runs all of them.
- Add a real-process headless E2E layer that exercises the daemon over loopback
  HTTP+WS without needing Electron or an external model provider.
- Produce green, cached, artifact-producing CI on Ubuntu, macOS, and Windows.
- Raise coverage on the riskiest, currently-thin modules (`agent-loop.ts`,
  `server.ts`, `db.ts`, `workspace-manager.ts`) enough to satisfy the gate.

## 3. Non-goals

- No new product features or editor/agent capabilities (those are sub-projects
  B–F).
- No external telemetry, remote log shipping, or third-party observability SaaS
  — the project is local-first and loopback-only. All logging stays local.
- No Playwright/Electron UI E2E in CI (desktop-smoke stays headless).
- No changes to the public RPC surface that break existing clients: adding a
  structured `code` is additive; the existing `error` message remains.
- No linting of `dist/`, generated `.d.ts`, or vendored dependencies.

## 4. Design principles

1. **Local-first, no exfiltration.** Logs go to stdout and a local rotating
   file only. Nothing leaves the machine.
2. **Additive compatibility.** New error `code`/`retryable` fields supplement
   existing string `error` fields so current clients and tests keep working.
3. **Pure core, thin edges.** The observability package is pure/dependency-light
   and side-effect-free until a sink is attached, so it is trivially testable.
4. **Foundation before gate.** Coverage thresholds are enabled in CI only after
   tests are expanded to meet them locally.
5. **No unnecessary ceremony.** One package for logger + errors, one root
   config each for Vitest and Biome.

## 5. Architecture & components

### 5.1 New package: `packages/observability` (`@code-agent/observability`)

Automatically included via the root workspace glob `packages/*`.

- `src/logger.ts`
  - `createLogger({ level, component, sinks? })` returning a logger with
    `debug/info/warn/error(message, fields?)` and `child({ component, ...fields })`.
  - Emits one `LogRecord` per call.
  - Built-in sinks: `stdoutSink` and `rotatingFileSink(dir, options)`.
  - Configurable level (from `WARP_LOG_LEVEL`, default `info`).
  - Recursive redaction and safe serialization of cyclic values.
- `src/errors.ts`
  - `ErrorCode` string-union (see 5.4).
  - `AgentError` class: `code`, `message`, `cause?`, `context?`, `retryable`,
    `toJSON()`.
  - Helpers: `isRetryable(error)`, `toErrorJSON(unknown)`.
- `src/index.ts` re-exports the public surface.
- `test/logger.test.ts`, `test/errors.test.ts` cover the package.
- Dependencies: Node built-ins only (`node:fs`, `node:path`, `node:util`); no
  dependency on other workspace packages (prevents cycles).

### 5.2 Root tooling

- `vitest.config.ts` rewritten using **Vitest projects**:
  | Project | Include glob | Script |
  |---|---|---|
  | `unit` | `packages/**/test/**/*.test.ts`, `services/**/test/**/*.test.ts` | `test:unit` |
  | `integration` | `tests/integration/**/*.test.ts` | `test:integration` |
  | `e2e` | `tests/e2e/**/*.test.ts` | `test:e2e` |
  - Coverage via `@vitest/coverage-v8` (`test:coverage`), reporters:
    `text-summary`, `lcov`, `json-summary`, and JUnit for artifacts.
- `biome.json` at root for lint + format.
- Root `package.json` scripts added: `lint`, `lint:fix`, `format`, `check`,
  `test:unit`, `test:integration`, `test:e2e`, `test:coverage`. `npm test`
  invokes all three projects.
- No test file is deleted or renamed; only regrouped by project globs.

### 5.3 Daemon integration

- `services/local-daemon/src/index.ts` constructs the logger once (level from
  `WARP_LOG_LEVEL`, log directory from `--log-dir` or the daemon data
  directory) and passes it into the server/agent context.
- `AgentDeps` gains an optional `logger`; `agent-loop.ts`, `server.ts`,
  `mcp-host.ts`, and tool execution emit structured records and replace
  ad-hoc `console.*` calls.
- Error handling in `server.ts` RPC catch blocks and `agent-loop.ts` tool
  results is converted to `AgentError` subclasses / `toErrorJSON`, so payloads
  carry `code` + `retryable` alongside the existing message.
- `isRetryableModelError` in `agent-loop.ts` is replaced by `isRetryable()`.
- Pure libraries (`execution-runtime`, `permission-engine`, `model-adapters`)
  keep returning typed errors and do **not** depend on the logger.

### 5.4 Error taxonomy

`ErrorCode` values:

- `WORKSPACE_NOT_FOUND`
- `SESSION_CONFLICT`
- `PROVIDER_NOT_FOUND`
- `PROVIDER_REQUEST_FAILED`
- `TOOL_DENIED`
- `TOOL_INVALID_ARGS`
- `SANDBOX_UNAVAILABLE`
- `MCP_SERVER_FAILED`
- `TIMEOUT`
- `CANCELLED`
- `INTERNAL`

`AgentError` has `retryable: boolean`; provider 429/5xx/timeout map to
`retryable: true`; auth/validation/permission failures map to `false`.
`toJSON()` strips internal `cause` and preserves `code`, `message`, `retryable`.

## 6. Contracts & data flow

### 6.1 Log record shape

```ts
interface LogRecord {
  ts: string;            // ISO-8601
  level: "debug" | "info" | "warn" | "error";
  component: string;     // e.g. "daemon.server", "agent.loop"
  msg: string;
  fields?: Record<string, unknown>;
  err?: { code: string; message: string; stack?: string; retryable?: boolean };
}
```

- One `JSON.stringify` line per record (grep/`jq`-friendly).
- Redaction: recursive walk replacing values of keys matching
  `/api[-_]?key|token|authorization|cookie|secret|password|passwd|private[-_]?key/i`
  with `"[REDACTED]"`; strings truncated above 8 KB; circular references
  handled safely.
- Rotation: `rotatingFileSink(dir, { maxBytes: 5_000_000, maxFiles: 5 })` —
  appends to `daemon.log`, shifts `.1`..`.N` on threshold, serialized append
  queue, no external dependency.
- `debug` level includes (redacted) tool arguments and durations.

### 6.2 Data flow

```
tool/RPC handler ──▶ throw AgentError ──▶ catch ──▶ logger.error(record) ──▶ stdout + rotating file
                                              └────▶ RPC/event payload { error, code, retryable }
```

- Logger is instantiated once at daemon startup and threaded through context.
- Secrets never cross the wire: `AgentError.toJSON()` and redaction keep
  messages/codes only.

## 7. Testing strategy & CI

### 7.1 Test layers

- **Unit** (existing 30+ files, expanded): packages and daemon modules with a
  fake `ModelProvider`.
- **Integration**: `tests/integration/**` (agent-loop, desktop-smoke,
  e2e-flow).
- **E2E** (`tests/e2e/**`, new): spawns a real daemon process.

### 7.2 Coverage gate (moderate floor, blocking)

- Provider: v8 (`@vitest/coverage-v8`).
- **Global:** lines/statements ≥ 60%, functions ≥ 55%, branches ≥ 50%.
- **Critical package floor** (lines ≥ 75%): `permission-engine`,
  `execution-runtime`, `model-adapters`, `observability`.
- Exclusions: `**/dist/**`, `apps/desktop/**`, `services/local-daemon/src/index.ts`
  (process entrypoint, exercised by E2E rather than line-measured), generated
  `*.d.ts`, and `packages/compatibility-tests/src/cli.ts`.
- Enforced in CI via `vitest --coverage` thresholds; the job fails below floor.

### 7.3 Coverage expansion (to reach the gate)

1. `agent-loop.ts` — turn lifecycle, retries/fallbacks, cancellation, timeouts,
   malformed tool args, plan vs build mode, approval flow (expand
   `tests/integration/agent-loop.test.ts` + fake-provider unit tests).
2. `server.ts` RPC error paths — unknown method, invalid params, auth failure,
   lookup misses; assert `code`.
3. `observability` package — levels, redaction of each sensitive key, rotation,
   `AgentError.toJSON()`, `isRetryable()`.
4. `db.ts` / `workspace-manager.ts` happy + error paths.

### 7.4 Headless daemon E2E harness

- `tests/e2e/helpers/spawn-daemon.ts`: starts the daemon on an ephemeral port
  with a temp DB and temp workspace and waits for readiness. By default it runs
  with auth **enabled** and a generated test token; callers may pass `--no-auth`
  for scenarios that are not about authentication. Returns
  `{ baseUrl, wsUrl, token, stop() }`.
- Deterministic **fake model provider** implemented against the existing
  `ModelProvider` contract (no Ollama/network).
- Scenarios: (a) full agent turn — tool call → approval → file write → event
  stream (auth on, correct token); (b) auth rejection — request with a missing
  or wrong token is refused without touching the workspace; (c) malformed RPC;
  (d) cancel mid-turn.
- Teardown kills the daemon and removes temp dirs; desktop-smoke stays headless.

### 7.5 CI workflow `.github/workflows/ci.yml`

- Triggers: `pull_request` and `push` to `main`; `concurrency` cancel-in-progress.
- Matrix: `[ubuntu-latest, macos-latest, windows-latest]`, Node 22, `cache: npm`.
- Steps: `npm ci` → `npm run lint` → `npm run typecheck` → `npm run test:unit`
  → `npm run test:integration` → `npm run test:e2e` → `npm run test:coverage`
  (gate) → compile VS Code extension.
- Artifacts per OS: `coverage/` (`lcov`, `json-summary`) and JUnit XML.
- `release.yml` is trimmed to reuse the check job, then build/release on tags.
- App packages with lockfiles use `npm ci` and cached installs.

## 8. Rollout plan

1. **Foundations** — `@code-agent/observability` + its tests; root `biome.json`;
   Vitest projects + coverage config; new scripts. Gate: package tests green,
   new code lint-clean.
2. **Daemon integration** — logger construction + injection; replace `console.*`;
   introduce `AgentError` codes; add `code` to RPC/tool payloads; redaction +
   rotation.
3. **Coverage expansion** — expand critical-path tests until the thresholds pass
   locally.
4. **Headless E2E** — `spawn-daemon` helper, fake provider, four scenarios.
5. **CI** — add `ci.yml`; trim `release.yml`; switch app installs to `npm ci`.
   Verify green on all three OSes.

## 9. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Biome baseline yields a large diff / fails existing code | Run auto-fix + format as a formatting-only commit; tune rules; exclude `dist/`, generated `.d.ts`. |
| Coverage gate fails before expansion lands | Enable the CI gate only in Phase 5, after Phase 3 passes locally. |
| Fake provider drifts from the real interface | Implement against the existing `ModelProvider` type from `agent-contracts`; compile-time checked. |
| Windows path / rotation / spawn differences | `path.join`, ephemeral ports, CI matrix catches early. |
| Concurrent log rotation corruption | Single serialized append queue in the sink. |

## 10. Definition of done

- `npm run lint`, `npm run typecheck`, and `npm test` pass locally and in
  `ci.yml` on Ubuntu, macOS, and Windows.
- Coverage gate active (global 60/55/50; critical packages 75% lines) and green.
- Daemon emits redacted JSON logs to stdout + a rotating local file; RPC and
  event payloads include `code` and `retryable`.
- Headless E2E covers the four scenarios and tears down cleanly.
- Coverage and JUnit artifacts are uploaded per OS.
