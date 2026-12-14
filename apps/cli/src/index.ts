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

class Client {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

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
          onEvent(payload.event);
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

function onEvent(event: { event: string; [k: string]: unknown }): void {
  switch (event.event) {
    case "agent.output.delta":
      process.stdout.write(String(event.text ?? ""));
      break;
    case "agent.tool.started":
      process.stdout.write(`\n[tool] ${event.tool} ${JSON.stringify(event.arguments).slice(0, 100)}\n`);
      break;
    case "agent.tool.finished":
      process.stdout.write(`[tool] ${event.tool} -> ${event.status} (${event.durationMs}ms)\n`);
      break;
    case "terminal.output":
      process.stdout.write(String(event.chunk ?? ""));
      break;
    case "agent.awaiting_approval":
      process.stdout.write(`\n[approval required] ${event.reason} (call ${event.callId})\n`);
      break;
    case "agent.completed":
      process.stdout.write(`\n[done] ${event.summary}\n`);
      break;
    case "agent.error":
      process.stdout.write(`\n[error] ${event.message}\n`);
      break;
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const client = new Client();
  await client.connect();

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
      case "task": {
        const message = process.argv[3];
        const workspacePath = arg("workspace") ?? process.cwd();
        const providerId = arg("provider") ?? "ollama";
        const model = arg("model") ?? "qwen2.5-coder";
        if (!message || message.startsWith("--")) throw new Error("Usage: code-agent task \"<message>\" --workspace <path>");
        const ws = (await client.request("workspace.open", { path: workspacePath })) as { id: string };
        await client.request("agent.start", {
          workspaceId: ws.id,
          providerId,
          model,
          message,
        });
        await new Promise<void>((resolvePromise) => {
          const timer = setInterval(() => {
            /* keep alive until closed */
          }, 1000);
          process.on("SIGINT", () => {
            clearInterval(timer);
            resolvePromise();
          });
          setTimeout(() => {
            clearInterval(timer);
            resolvePromise();
          }, 60_000);
        });
        break;
      }
      default:
        console.log("Usage: code-agent <ping|status|provider:register|provider:list|compat|task>");
    }
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
