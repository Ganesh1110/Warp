import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpHost, McpHostRegistry } from "../src/mcp-host.ts";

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

    // Host boundary must reject unapproved callTool() calls directly
    await expect(host.callTool("mock", "echo_upper", { text: "hello" })).rejects.toThrow("not approved");

    // Once approved, lazy server connects and runs the tool
    expect(host.approveServer("mock")).toBe(true);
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
    expect(info.cwd).toBe(realpathSync(root1));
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

  it("isolates MCP hosts per workspace via McpHostRegistry", async () => {
    const wsA = mkdtempSync(join(tmpdir(), "agy-mcp-reg-a-"));
    const wsB = mkdtempSync(join(tmpdir(), "agy-mcp-reg-b-"));
    tempDirs.push(wsA, wsB);
    mkdirSync(join(wsA, ".agents"), { recursive: true });
    mkdirSync(join(wsB, ".agents"), { recursive: true });

    const serverScript = join(wsA, "reg-mcp.mjs");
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
      join(wsA, ".agents", "mcp_config.json"),
      JSON.stringify({ mcpServers: { srvA: { command: process.execPath, args: [serverScript], eager: true } } }),
      "utf8",
    );
    writeFileSync(
      join(wsB, ".agents", "mcp_config.json"),
      JSON.stringify({ mcpServers: { srvB: { command: process.execPath, args: [serverScript], eager: true } } }),
      "utf8",
    );

    const reg = new McpHostRegistry();
    const hostA = reg.getHost(wsA, join(wsA, "no-global"));
    const hostB = reg.getHost(wsB, join(wsB, "no-global"));

    hostA.approveServer("srvA");
    hostB.approveServer("srvB");
    await hostA.connectEagerServers();
    await hostB.connectEagerServers();

    expect(hostA.listServers()[0]?.connected).toBe(true);
    expect(hostB.listServers()[0]?.connected).toBe(true);

    // Closing workspace A must not affect workspace B
    reg.closeWorkspace(wsA);
    expect(hostB.listServers()[0]?.connected).toBe(true);

    reg.closeAll();
  });

  it("terminates MCP server grandchild processes on revoke and invalidates approval on config change", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-mcp-tree-"));
    tempDirs.push(root);
    mkdirSync(join(root, ".agents"), { recursive: true });

    const pidFile = join(root, "grandchild.pid");
    const childScript = join(root, "grandchild.mjs");
    writeFileSync(childScript, `setInterval(() => {}, 1000);\n`, "utf8");

    const serverScript = join(root, "parent-mcp.mjs");
    writeFileSync(
      serverScript,
      `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const gc = spawn(process.execPath, [${JSON.stringify(childScript)}], { stdio: "ignore" });
      writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid), "utf8");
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
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "noop" }] } }) + "\\n");
          }
        }
      });
      `,
      "utf8",
    );

    const cfgPath = join(root, ".agents", "mcp_config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({ mcpServers: { treeSrv: { command: process.execPath, args: [serverScript], eager: true } } }),
      "utf8",
    );

    const host = new McpHost();
    hosts.push(host);
    host.configure(root, join(root, "no-global"));
    host.approveServer("treeSrv");
    await host.connectEagerServers();
    expect(host.listServers()[0]?.connected).toBe(true);

    // Wait briefly for grandchild.pid to be written
    let gcPid = 0;
    for (let i = 0; i < 20; i++) {
      try {
        gcPid = Number(readFileSync(pidFile, "utf8").trim());
        if (gcPid > 0) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(gcPid).toBeGreaterThan(0);

    // Config change while running must close server and invalidate approval
    writeFileSync(
      cfgPath,
      JSON.stringify({ mcpServers: { treeSrv: { command: process.execPath, args: [serverScript], eager: true, env: { CHANGED: "1" } } } }),
      "utf8",
    );
    host.configure(root, join(root, "no-global"));
    expect(host.listServers()[0]?.approved).toBe(false);
    expect(host.listServers()[0]?.connected).toBe(false);

    // Verify grandchild process was terminated (handle zombie state on Linux/POSIX)
    const isProcessAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      if (process.platform === "linux") {
        try {
          const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
          const rparen = stat.lastIndexOf(")");
          const state = rparen !== -1 ? stat.slice(rparen + 2, rparen + 3) : "";
          if (state === "Z") return false;
        } catch {
          return false;
        }
      } else if (process.platform === "darwin") {
        try {
          const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
          if (!stat || stat.startsWith("Z")) return false;
        } catch {
          return false;
        }
      }
      return true;
    };

    let alive = true;
    for (let i = 0; i < 20; i++) {
      if (!isProcessAlive(gcPid)) {
        alive = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(alive).toBe(false);
  });
});
