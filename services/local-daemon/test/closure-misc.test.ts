import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpHostRegistry } from "../src/mcp-host.ts";
import { SecretStore, type SecretBackend } from "../src/secret-store.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("V-06, V-08, V-09, V-10: Security closure regressions", () => {
  it("V-06: performUninstall awaits stopBundledDaemonAsync before deleting database files", () => {
    const mainSrc = readFileSync(resolve("apps/desktop/main/index.cjs"), "utf8");
    expect(mainSrc).toContain("await stopBundledDaemonAsync(3000);");
    const stopIdx = mainSrc.indexOf("await stopBundledDaemonAsync(3000);");
    const unlinkIdx = mainSrc.indexOf("fs.unlinkSync(candidate);", stopIdx);
    expect(stopIdx).toBeGreaterThan(-1);
    expect(unlinkIdx).toBeGreaterThan(stopIdx);
  });

  it("V-08: FileTools.searchWithRipgrep passes buildSanitizedEnv to rg", () => {
    const src = readFileSync(resolve("packages/execution-runtime/src/file-tools.ts"), "utf8");
    expect(src).toContain('spawn("rg", args');
    expect(src).toContain("env: buildSanitizedEnv(process.env)");
  });

  it("V-09: rolls back partially migrated keys when legacy secrets.json migration fails mid-way", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-v09-rollback-"));
    tempDirs.push(dir);
    const legacyFile = join(dir, "secrets.json");
    writeFileSync(
      legacyFile,
      JSON.stringify({
        CODE_AGENT_SECRET_FIRST: "first-ok",
        CODE_AGENT_SECRET_SECOND: "second-boom",
      }),
      "utf8",
    );

    const map = new Map<string, string>();
    const flakyBackend: SecretBackend = {
      kind: "macos-keychain",
      persistent: true,
      get: (k) => map.get(k),
      set: (k, v) => {
        if (k === "CODE_AGENT_SECRET_SECOND") {
          throw new Error("Simulated keychain failure");
        }
        map.set(k, v);
      },
      delete: (k) => {
        map.delete(k);
      },
    };

    const store = new SecretStore({ dataDir: dir, backend: flakyBackend, log: () => {} });
    // Partially migrated key must be rolled back and legacy file preserved
    expect(map.has("CODE_AGENT_SECRET_FIRST")).toBe(false);
    expect(store.get("CODE_AGENT_SECRET_FIRST")).toBeUndefined();
    expect(existsSync(legacyFile)).toBe(true);
  });

  it("V-10: McpHostRegistry.closeAllAsync awaits child MCP server exit", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-v10-mcp-close-"));
    tempDirs.push(ws);
    const script = join(ws, "mcp-close.mjs");
    writeFileSync(
      script,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "close", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ok" }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\\n");
  }
});
`,
      "utf8",
    );
    writeFileSync(
      join(ws, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          c: {
            command: process.execPath,
            args: [script],
            trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
          },
        },
      }),
      "utf8",
    );

    const registry = new McpHostRegistry();
    const host = registry.getHost(ws, join(ws, "no-global"));
    host.approveServer("c");
    const res = (await host.callTool("c", "ok", {})) as { ok: boolean };
    expect(res.ok).toBe(true);

    const errors = await registry.closeAllAsync(2000);
    expect(errors).toEqual([]);
  });
});
