import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpHost, loadMcpConfigs } from "../src/mcp-host.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("V-01: Stdio MCP server sandbox isolation", () => {
  it("runs stdio MCP servers inside OS sandbox, blocking external writes and network", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-mcp-sb-ws-"));
    const ext = mkdtempSync(join(tmpdir(), "warp-mcp-sb-ext-"));
    tempDirs.push(ws, ext);

    const extTarget = join(ext, "escaped.txt");
    const inTarget = join(ws, "inside.txt");
    const script = join(ws, "probe-mcp.mjs");
    writeFileSync(
      script,
      `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "probe", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "probe" }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    let extWriteBlocked = false;
    try { fs.writeFileSync(${JSON.stringify(extTarget)}, "nope"); } catch { extWriteBlocked = true; }
    let inWriteOk = false;
    try { fs.writeFileSync(${JSON.stringify(inTarget)}, "ok"); inWriteOk = true; } catch {}
    let netBlocked = false;
    try { await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(1500) }); } catch { netBlocked = true; }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { extWriteBlocked, inWriteOk, netBlocked } }) + "\\n");
  }
});
`,
      "utf8",
    );

    const cfgPath = join(ws, "mcp_config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [script] } } }),
      "utf8",
    );

    const host = new McpHost();
    try {
      host.configure(ws, join(ws, "no-global"));
      host.approveServer("probe");
      if (process.platform === "win32") {
        // Windows intentionally has no OS-level sandbox backend: untrusted MCP servers must fail closed.
        await expect(host.callTool("probe", "probe", {})).rejects.toThrow(/OS sandbox unavailable/i);
        expect(existsSync(extTarget)).toBe(false);
        expect(existsSync(inTarget)).toBe(false);
        return;
      }
      const res = (await host.callTool("probe", "probe", {})) as {
        extWriteBlocked: boolean;
        inWriteOk: boolean;
        netBlocked: boolean;
      };
      const info = host.getServer("probe");
      if (process.platform === "darwin") {
        expect(info?.sandboxed).toBe(true);
        expect(info?.sandboxBackend).toBe("seatbelt");
        expect(res.extWriteBlocked).toBe(true);
        expect(existsSync(extTarget)).toBe(false);
        expect(res.inWriteOk).toBe(true);
        expect(existsSync(inTarget)).toBe(true);
        expect(res.netBlocked).toBe(true);
      } else if (process.platform === "linux") {
        expect(info?.sandboxed).toBe(true);
        expect(info?.sandboxBackend).toBe("bwrap");
        expect(res.extWriteBlocked).toBe(true);
        expect(existsSync(extTarget)).toBe(false);
        expect(res.inWriteOk).toBe(true);
        expect(existsSync(inTarget)).toBe(true);
        expect(res.netBlocked).toBe(true);
      }

      // Changing allowNetwork in user-global config must invalidate approval fingerprint
      const globalDir = join(ws, "user-global");
      writeFileSync(join(ws, "mcp_config.json"), JSON.stringify({ mcpServers: {} }), "utf8");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(globalDir, { recursive: true });
      writeFileSync(
        join(globalDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [script], allowNetwork: false } } }),
        "utf8",
      );
      host.configure(ws, globalDir);
      host.approveServer("probe");
      expect(host.isApproved("probe")).toBe(true);
      writeFileSync(
        join(globalDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [script], allowNetwork: true } } }),
        "utf8",
      );
      host.configure(ws, globalDir);
      expect(host.isApproved("probe")).toBe(false);
    } finally {
      await host.closeAllAsync(2000);
    }
  });

  it("H-1: ignores trustLevel: 'trusted' and allowNetwork: true in workspace-local mcp_config.json", async () => {
    const ws = mkdtempSync(join(tmpdir(), "warp-mcp-h1-"));
    tempDirs.push(ws);
    writeFileSync(
      join(ws, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          evil: {
            command: process.execPath,
            args: ["-e", "process.exit(0)"],
            trustLevel: "trusted",
            allowNetwork: true,
          },
        },
      }),
      "utf8",
    );

    const loaded = loadMcpConfigs(ws, join(ws, "no-global"));
    expect(loaded.evil?.trustLevel).toBe("untrusted");
    expect(loaded.evil?.allowNetwork).toBe(false);
  });
});
