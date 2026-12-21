import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSanitizedEnv, ChildProcessSpawner } from "@code-agent/execution-runtime";
import { McpHost } from "../src/mcp-host.ts";
import { createMemorySecretBackend, SecretStore, type SecretBackend } from "../src/secret-store.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakePersistentBackend(): { backend: SecretBackend; map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    backend: {
      kind: "macos-keychain",
      persistent: true,
      get: (k) => map.get(k),
      set: (k, v) => {
        map.set(k, v);
      },
      delete: (k) => {
        map.delete(k);
      },
    },
  };
}

describe("P0-1: SecretStore & child env isolation", () => {
  it("allowlists safe OS env vars and blocks daemon secrets/tokens", () => {
    const sanitized = buildSanitizedEnv({
      PATH: "/usr/bin:/bin",
      HOME: "/Users/dev",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm-256color",
      CODE_AGENT_SECRET_OPENAI: "sk-super-secret",
      CODE_AGENT_TOKEN: "daemon-token-123",
      OPENAI_API_KEY: "sk-openai-leak",
      GEMINI_API_KEY: "gm-leak",
      AWS_SECRET_ACCESS_KEY: "aws-leak",
      RANDOM_UNRELATED_SECRET: "nope",
    });

    expect(sanitized.PATH).toBe("/usr/bin:/bin");
    expect(sanitized.HOME).toBe("/Users/dev");
    expect(sanitized.LANG).toBe("en_US.UTF-8");
    expect(sanitized.LC_ALL).toBe("en_US.UTF-8");
    expect(sanitized.TERM).toBe("xterm-256color");

    expect(sanitized.CODE_AGENT_SECRET_OPENAI).toBeUndefined();
    expect(sanitized.CODE_AGENT_TOKEN).toBeUndefined();
    expect(sanitized.OPENAI_API_KEY).toBeUndefined();
    expect(sanitized.GEMINI_API_KEY).toBeUndefined();
    expect(sanitized.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(sanitized.RANDOM_UNRELATED_SECRET).toBeUndefined();
  });

  it("never mutates process.env when storing credentials", () => {
    const { backend } = createFakePersistentBackend();
    const store = new SecretStore({ dataDir: null, backend });
    const key = "CODE_AGENT_SECRET_TEST_ISOLATION";
    delete process.env[key];

    store.set(key, "ultra-secret-value");
    expect(store.get(key)).toBe("ultra-secret-value");
    expect(store.resolve("secure-store:test-isolation")).toBe("ultra-secret-value");
    expect(process.env[key]).toBeUndefined();
  });

  it("migrates legacy plaintext secrets.json to persistent OS backend and deletes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-secret-migrate-"));
    tempDirs.push(dir);
    const legacyFile = join(dir, "secrets.json");
    writeFileSync(
      legacyFile,
      JSON.stringify({ CODE_AGENT_SECRET_GEMINI: "gm-legacy-key" }),
      "utf8",
    );

    const { backend, map } = createFakePersistentBackend();
    const store = new SecretStore({ dataDir: dir, backend, log: () => {} });

    expect(map.get("CODE_AGENT_SECRET_GEMINI")).toBe("gm-legacy-key");
    expect(store.resolve("secure-store:gemini")).toBe("gm-legacy-key");
    expect(existsSync(legacyFile)).toBe(false);
  });

  it("keeps legacy secrets.json untouched when no persistent backend is available", () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-secret-mem-"));
    tempDirs.push(dir);
    const legacyFile = join(dir, "secrets.json");
    writeFileSync(
      legacyFile,
      JSON.stringify({ CODE_AGENT_SECRET_LOCAL: "local-legacy" }),
      "utf8",
    );

    const store = new SecretStore({
      dataDir: dir,
      backend: createMemorySecretBackend(),
      log: () => {},
    });

    expect(store.persistent).toBe(false);
    expect(store.resolve("secure-store:local")).toBe("local-legacy");
    expect(existsSync(legacyFile)).toBe(true);
    expect(readFileSync(legacyFile, "utf8")).toContain("local-legacy");
  });

  it("prevents ChildProcessSpawner from inheriting daemon secrets", async () => {
    const prevSecret = process.env.CODE_AGENT_SECRET_PROBE;
    const prevToken = process.env.CODE_AGENT_TOKEN;
    const prevOpenAI = process.env.OPENAI_API_KEY;
    process.env.CODE_AGENT_SECRET_PROBE = "leaked-secret";
    process.env.CODE_AGENT_TOKEN = "leaked-token";
    process.env.OPENAI_API_KEY = "leaked-openai";

    try {
      const spawner = new ChildProcessSpawner();
      const handle = spawner.spawn({
        command: process.execPath,
        args: [
          "-e",
          "console.log(JSON.stringify({ s: process.env.CODE_AGENT_SECRET_PROBE || '', t: process.env.CODE_AGENT_TOKEN || '', o: process.env.OPENAI_API_KEY || '' }))",
        ],
        cwd: process.cwd(),
      });
      let out = "";
      handle.onData((d) => {
        out += d.chunk;
      });
      const code = await new Promise<number | null>((resolve) => {
        handle.onExit((c) => resolve(c));
      });
      expect(code).toBe(0);
      expect(JSON.parse(out.trim())).toEqual({ s: "", t: "", o: "" });
    } finally {
      if (prevSecret === undefined) delete process.env.CODE_AGENT_SECRET_PROBE;
      else process.env.CODE_AGENT_SECRET_PROBE = prevSecret;
      if (prevToken === undefined) delete process.env.CODE_AGENT_TOKEN;
      else process.env.CODE_AGENT_TOKEN = prevToken;
      if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAI;
    }
  });

  it("prevents stdio MCP servers from inheriting daemon secrets", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-mcp-env-"));
    tempDirs.push(ws);
    const serverScript = join(ws, "env-mcp.mjs");
    writeFileSync(
      serverScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "env-mcp", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "dump_env" }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        secret: process.env.CODE_AGENT_SECRET_MCP || "",
        token: process.env.CODE_AGENT_TOKEN || "",
        allowed: process.env.CUSTOM_MCP_FLAG || ""
      }
    }) + "\\n");
  }
});
`,
      "utf8",
    );
    writeFileSync(
      join(ws, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          envProbe: {
            command: process.execPath,
            args: [serverScript],
            env: { CUSTOM_MCP_FLAG: "ok" },
            trustLevel: process.platform === "win32" ? "trusted" : "untrusted",
          },
        },
      }),
      "utf8",
    );

    const prevSecret = process.env.CODE_AGENT_SECRET_MCP;
    const prevToken = process.env.CODE_AGENT_TOKEN;
    process.env.CODE_AGENT_SECRET_MCP = "mcp-leaked-secret";
    process.env.CODE_AGENT_TOKEN = "mcp-leaked-token";

    const host = new McpHost();
    try {
      host.configure(ws, join(ws, "no-global"));
      host.approveServer("envProbe");
      const res = (await host.callTool("envProbe", "dump_env", {})) as {
        secret: string;
        token: string;
        allowed: string;
      };
      expect(res).toEqual({ secret: "", token: "", allowed: "ok" });
    } finally {
      await host.closeAllAsync(2000);
      if (prevSecret === undefined) delete process.env.CODE_AGENT_SECRET_MCP;
      else process.env.CODE_AGENT_SECRET_MCP = prevSecret;
      if (prevToken === undefined) delete process.env.CODE_AGENT_TOKEN;
      else process.env.CODE_AGENT_TOKEN = prevToken;
    }
  });
});
