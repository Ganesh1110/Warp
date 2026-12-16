import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpHost } from "../src/mcp-host.ts";

const tempDirs: string[] = [];
const hosts: McpHost[] = [];

afterEach(() => {
  while (hosts.length > 0) {
    hosts.pop()?.closeAll();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("McpHost stdio client & mcp_config.json discovery", () => {
  it("loads mcp_config.json and calls a lazy stdio MCP server tool on demand", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-mcp-"));
    tempDirs.push(root);
    mkdirSync(join(root, ".agents"), { recursive: true });

    const serverScript = join(root, "mock-mcp.mjs");
    writeFileSync(
      serverScript,
      `
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n");
          } else if (msg.method === "tools/list") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo_upper", description: "Upper-case text" }] } }) + "\\n");
          } else if (msg.method === "tools/call") {
            const text = String(msg.params?.arguments?.text ?? "").toUpperCase();
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }] } }) + "\\n");
          }
        }
      });
      `,
      "utf8",
    );

    writeFileSync(
      join(root, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          mock: { command: process.execPath, args: [serverScript], eager: false },
        },
      }),
      "utf8",
    );

    const host = new McpHost();
    hosts.push(host);
    host.configure(root, join(root, "no-global"));

    expect(host.listServers()).toHaveLength(1);
    expect(host.listServers()[0]?.connected).toBe(false);

    const out = (await host.callTool("mock", "echo_upper", { text: "hello" })) as {
      content: { text: string }[];
    };
    expect(out.content[0]?.text).toBe("HELLO");
    expect(host.listServers()[0]?.connected).toBe(true);
    expect(host.listServers()[0]?.tools[0]?.name).toBe("echo_upper");
  });

  it("does not spawn eager MCP servers until approved and stops them on revoke or workspace switch", async () => {
    const root1 = mkdtempSync(join(tmpdir(), "agy-mcp-eager-1-"));
    const root2 = mkdtempSync(join(tmpdir(), "agy-mcp-eager-2-"));
    tempDirs.push(root1, root2);
    mkdirSync(join(root1, ".agents"), { recursive: true });

    const serverScript = join(root1, "eager-mcp.mjs");
    writeFileSync(
      serverScript,
      `
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n");
          } else if (msg.method === "tools/list") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping" }] } }) + "\\n");
          }
        }
      });
      `,
      "utf8",
    );

    writeFileSync(
      join(root1, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          eagerSrv: { command: process.execPath, args: [serverScript], eager: true, env: { DEMO_KEY: "1" } },
        },
      }),
      "utf8",
    );

    const host = new McpHost();
    hosts.push(host);
    host.configure(root1, join(root1, "no-global"));

    // Untrusted by default: connectEagerServers must NOT spawn it
    await host.connectEagerServers();
    let info = host.listServers()[0]!;
    expect(info.approved).toBe(false);
    expect(info.connected).toBe(false);
    expect(info.command).toBe(process.execPath);
    expect(info.cwd).toBe(root1);
    expect(info.envKeys).toEqual(["DEMO_KEY"]);

    // Once approved, connectEagerServers connects it
    expect(host.approveServer("eagerSrv")).toBe(true);
    await host.connectEagerServers();
    info = host.listServers()[0]!;
    expect(info.approved).toBe(true);
    expect(info.connected).toBe(true);

    // Revoking stops and untrusts it
    expect(host.revokeServer("eagerSrv")).toBe(true);
    info = host.listServers()[0]!;
    expect(info.approved).toBe(false);
    expect(info.connected).toBe(false);

    // Switching workspaces clears previous workspace servers and approvals
    host.approveServer("eagerSrv");
    host.configure(root2, join(root2, "no-global"));
    expect(host.listServers()).toHaveLength(0);
  });
});
