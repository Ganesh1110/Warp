import { DaemonServer } from "./server.ts";

function flag(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const server = new DaemonServer({
    port: flag("port") ? Number(flag("port")) : undefined,
    host: flag("host"),
    dbPath: flag("db"),
    token: flag("token"),
    authDisabled: process.argv.includes("--no-auth"),
  });

  const info = await server.start();
  if (!process.argv.includes("--no-auth")) {
    console.log(`[daemon] connect with: ws://${info.host}:${info.port}?token=${info.token}`);
  }

  const shutdown = async (): Promise<void> => {
    console.log("[daemon] shutting down");
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

export { DaemonServer } from "./server.ts";
export { Database } from "./db.ts";
export { WorkspaceManager } from "./workspace-manager.ts";
export { AgentLoop } from "./agent-loop.ts";
