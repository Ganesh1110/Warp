import WebSocket from "ws";

const url = process.env.CODE_AGENT_DAEMON_URL ?? "ws://127.0.0.1:4319";
const token = process.env.CODE_AGENT_TOKEN ?? "";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

interface AgentEvent {
  event: string;
  sessionId?: string;
  callId?: string;
  reason?: string;
  text?: string;
  summary?: string;
  message?: string;
  tool?: string;
  status?: string;
  chunk?: string;
  arguments?: unknown;
  durationMs?: number;
  steps?: { title: string; status: string }[];
}

function printUsage(): void {
  console.log(
    [
      "Usage: code-agent <command> [options]",
      "",
      "Commands:",
      "  ping                                   Check daemon connectivity",
      "  status                                 Show daemon status",
      "  provider:register --json '<cfg>'       Register a model provider",
      "  provider:list                          List registered providers",
      "  compat --provider <id> --model <m>     Run model compatibility suite",
      '  task "<msg>" [--workspace <p>] [--provider <id>] [--model <m>] [--yes]',
      "  approve --session <id> --call <cid> [--deny]",
      "  sessions                               List recent agent sessions",
      "  plan --session <id>                    Show persisted execution plan",
      "  refs --symbol <name> [--workspace <p>] Find symbol declarations/references",
      "  deps [--workspace <p>]                 Show dependency graph & cycles",
      "  revert --file <path> [--workspace <p>] Revert a single file via git",
      "  undo [--workspace <p>]                 Undo last snapshot",
      "  redo [--workspace <p>]                 Redo last undone snapshot",
    ].join("\n"),
  );
}

function printEvent(event: AgentEvent): void {
  switch (event.event) {
    case "agent.output.delta":
      process.stdout.write(String(event.text ?? ""));
      break;
    case "agent.steps":
      if (Array.isArray(event.steps) && event.steps.length > 0) {
        process.stdout.write("\n[plan]\n");
        for (const s of event.steps) {
          process.stdout.write(`  [${s.status}] ${s.title}\n`);
        }
      }
      break;
    case "agent.tool.started":
      process.stdout.write(`\n[tool] ${event.tool} ${JSON.stringify(event.arguments).slice(0, 140)}\n`);
      break;
    case "agent.tool.finished":
      process.stdout.write(`[tool] ${event.tool} -> ${event.status} (${event.durationMs}ms)\n`);
      break;
    case "terminal.output":
      process.stdout.write(String(event.chunk ?? ""));
      break;
    case "agent.awaiting_approval":
      process.stdout.write(`\n[approval required] ${event.reason}\n`);
      break;
    case "agent.completed":
      process.stdout.write(`\n[done] ${event.summary}\n`);
      break;
    case "agent.error":
      process.stdout.write(`\n[error] ${event.message}\n`);
      break;
  }
}

class Client {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  onEvent: (event: AgentEvent) => void = printEvent;

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const target = token ? `${url}?token=${encodeURIComponent(token)}` : url;
      this.ws = new WebSocket(target);
      this.ws.on("open", () => resolve());
      this.ws.on("error", (e) => reject(e instanceof Error ? e : new Error(String(e))));
      this.ws.on("close", () => this.pending.clear());
      this.ws.on("message", (data) => {
        const payload = JSON.parse(data.toString());
        if (payload.kind === "event") {
          this.onEvent(payload.event as AgentEvent);
          return;
        }
        if (typeof payload.id === "number" && this.pending.has(payload.id)) {
          const p = this.pending.get(payload.id)!;
          this.pending.delete(payload.id);
          if (payload.error) p.reject(new Error(payload.error.message));
          else p.resolve(payload.result);
        }
      });
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function runTask(client: Client, message: string): Promise<void> {
  const workspacePath = arg("workspace") ?? process.cwd();
  const providerId = arg("provider") ?? "ollama";
  const model = arg("model") ?? "qwen2.5-coder";
  const autoApprove = process.argv.includes("--yes") || process.argv.includes("-y");

  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  client.onEvent = (event) => {
    printEvent(event);
    if (event.event === "agent.awaiting_approval" && event.sessionId && event.callId) {
      if (autoApprove) {
        void client
          .request("agent.approve", { sessionId: event.sessionId, callId: event.callId, approved: true })
          .then(() => process.stdout.write("[auto-approved]\n"))
          .catch((e) => process.stdout.write(`[approve failed] ${e.message}\n`));
      } else {
        process.stdout.write(
          `\nApprove: code-agent approve --session ${event.sessionId} --call ${event.callId}\n` +
            `Deny:    code-agent approve --session ${event.sessionId} --call ${event.callId} --deny\n`,
        );
      }
    }
    if (event.event === "agent.completed" || event.event === "agent.error") resolveDone();
  };

  const ws = (await client.request("workspace.open", { path: workspacePath })) as { id: string };
  await client.request("agent.start", { workspaceId: ws.id, providerId, model, message });

  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 15 * 60 * 1000));
  await Promise.race([done, timeout]);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (!command || command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return;
  }
  const client = new Client();
  await client.connect();

  const openProject = async (): Promise<{ id: string }> => {
    const workspacePath = arg("workspace") ?? process.cwd();
    const res = (await client.request("project.open", { path: workspacePath })) as { project: { id: string } };
    return res.project;
  };

  try {
    switch (command) {
      case "ping":
        console.log(await client.request("ping"));
        break;
      case "status":
        console.log(JSON.stringify(await client.request("status"), null, 2));
        break;
      case "provider:register": {
        const json = arg("json");
        if (!json) throw new Error("--json '<provider config>' is required");
        console.log(await client.request("provider.register", { config: JSON.parse(json) }));
        break;
      }
      case "provider:list":
        console.log(JSON.stringify(await client.request("provider.list"), null, 2));
        break;
      case "compat": {
        const providerId = arg("provider");
        const model = arg("model");
        if (!providerId || !model) throw new Error("--provider and --model are required");
        const report = await client.request("compat.run", { providerId, model });
        console.log(JSON.stringify(report, null, 2));
        break;
      }
      case "approve": {
        const sessionId = arg("session");
        const callId = arg("call");
        if (!sessionId || !callId) throw new Error("--session and --call are required");
        const approved = !process.argv.includes("--deny");
        console.log(await client.request("agent.approve", { sessionId, callId, approved }));
        break;
      }
      case "task": {
        const message = process.argv[3];
        if (!message || message.startsWith("--")) {
          throw new Error('Usage: code-agent task "<message>" --workspace <path> [--provider ollama --model X] [--yes]');
        }
        await runTask(client, message);
        break;
      }
      case "sessions":
        console.log(JSON.stringify(await client.request("session.list"), null, 2));
        break;
      case "plan": {
        const sessionId = arg("session");
        if (!sessionId) throw new Error("--session <id> is required");
        const res = (await client.request("session.get", { sessionId })) as { plan?: unknown };
        console.log(JSON.stringify(res.plan ?? null, null, 2));
        break;
      }
      case "refs": {
        const symbol = arg("symbol");
        if (!symbol) throw new Error("--symbol <name> is required");
        const project = await openProject();
        console.log(JSON.stringify(await client.request("project.findReferences", { projectId: project.id, symbol }), null, 2));
        break;
      }
      case "deps": {
        const project = await openProject();
        console.log(JSON.stringify(await client.request("project.dependencies", { projectId: project.id }), null, 2));
        break;
      }
      case "revert": {
        const filePath = arg("file");
        if (!filePath) throw new Error("--file <path> is required");
        const project = await openProject();
        console.log(JSON.stringify(await client.request("project.revertFile", { projectId: project.id, path: filePath }), null, 2));
        break;
      }
      case "undo": {
        const project = await openProject();
        console.log(JSON.stringify(await client.request("project.undo", { projectId: project.id }), null, 2));
        break;
      }
      case "redo": {
        const project = await openProject();
        console.log(JSON.stringify(await client.request("project.redo", { projectId: project.id }), null, 2));
        break;
      }
      default:
        printUsage();
        process.exitCode = 1;
    }
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
