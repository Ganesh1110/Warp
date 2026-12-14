import * as vscode from "vscode";
import { DaemonClient } from "./daemon-client";

let client: DaemonClient | undefined;
let sessionId: string | undefined;
let workspaceId: string | undefined;
let output: vscode.OutputChannel;

function config() {
  const cfg = vscode.workspace.getConfiguration("codeAgent");
  return {
    url: cfg.get<string>("daemonUrl", "ws://127.0.0.1:4319"),
    token: cfg.get<string>("token", ""),
    providerId: cfg.get<string>("providerId", "ollama"),
    model: cfg.get<string>("model", "qwen2.5-coder"),
  };
}

async function ensureClient(): Promise<DaemonClient> {
  if (client) return client;
  const { url, token } = config();
  client = new DaemonClient(url, token);
  client.onEvent((event) => {
    const e = event as { event: string; text?: string; summary?: string; message?: string; tool?: string; status?: string; chunk?: string };
    switch (e.event) {
      case "agent.output.delta":
        output.append(e.text ?? "");
        break;
      case "agent.tool.started":
        output.appendLine(`\n[tool] ${e.tool}`);
        break;
      case "agent.tool.finished":
        output.appendLine(`[tool] ${e.tool} -> ${e.status}`);
        break;
      case "terminal.output":
        output.append(e.chunk ?? "");
        break;
      case "agent.completed":
        output.appendLine(`\n[done] ${e.summary ?? ""}`);
        break;
      case "agent.error":
        output.appendLine(`\n[error] ${e.message ?? ""}`);
        break;
    }
  });
  await client.connect();
  output.appendLine(`Connected to ${url}`);
  return client;
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Code Agent");
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.connect", async () => {
      try {
        await ensureClient();
        vscode.window.showInformationMessage("Code Agent connected.");
      } catch (error) {
        vscode.window.showErrorMessage(`Code Agent connection failed: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.openWorkspace", async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        vscode.window.showWarningMessage("Open a folder first.");
        return;
      }
      try {
        const daemon = await ensureClient();
        const ws = (await daemon.request("workspace.open", { path: folder.uri.fsPath })) as { id: string; name: string };
        workspaceId = ws.id;
        output.appendLine(`Workspace opened: ${ws.name} (${ws.id})`);
        vscode.window.showInformationMessage(`Code Agent workspace: ${ws.name}`);
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to open workspace: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.runTask", async () => {
      if (!workspaceId) {
        vscode.window.showWarningMessage("Run 'Code Agent: Open Current Workspace' first.");
        return;
      }
      const task = await vscode.window.showInputBox({ prompt: "Describe the coding task" });
      if (!task) return;
      try {
        const daemon = await ensureClient();
        const { providerId, model } = config();
        const result = (await daemon.request("agent.start", {
          workspaceId,
          providerId,
          model,
          message: task,
        })) as { sessionId: string };
        sessionId = result.sessionId;
        output.show(true);
        output.appendLine(`\n> ${task}`);
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to start task: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.cancel", async () => {
      if (!client || !sessionId) return;
      await client.request("agent.cancel", { sessionId });
      vscode.window.showInformationMessage("Code Agent task cancelled.");
    }),
  );
}

export function deactivate(): void {
  client?.close();
  client = undefined;
}
