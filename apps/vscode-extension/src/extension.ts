import * as vscode from "vscode";
import { DaemonClient } from "./daemon-client";

let client: DaemonClient | undefined;
let sessionId: string | undefined;
let workspaceId: string | undefined;
let projectId: string | undefined;
let output: vscode.OutputChannel;
let statusBar: vscode.StatusBarItem;

interface DaemonEventPayload {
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
  steps?: { title: string; status: string }[];
}

function setStatus(label: string, tooltip?: string): void {
  statusBar.text = `$(sparkle) Warp: ${label}`;
  statusBar.tooltip = tooltip ?? "Click to show Warp output";
  statusBar.show();
}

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
    const e = event as DaemonEventPayload;
    switch (e.event) {
      case "agent.started":
        setStatus("Running");
        break;
      case "agent.output.delta":
        output.append(e.text ?? "");
        break;
      case "agent.thought":
        if (e.text) output.appendLine(`\n[thought] ${e.text}`);
        break;
      case "agent.steps":
        if (Array.isArray(e.steps) && e.steps.length > 0) {
          output.appendLine("\n[plan]");
          for (const s of e.steps) {
            output.appendLine(`  [${s.status}] ${s.title}`);
          }
        }
        break;
      case "agent.tool.started":
        output.appendLine(`\n[tool] ${e.tool}`);
        break;
      case "agent.tool.finished":
        output.appendLine(`[tool] ${e.tool} -> ${e.status}`);
        break;
      case "agent.awaiting_approval": {
        setStatus("Approval Needed", e.reason);
        output.appendLine(`\n[approval required] ${e.reason ?? e.tool ?? "action"}`);
        if (e.sessionId && e.callId && client) {
          const sid = e.sessionId;
          const cid = e.callId;
          const activeClient = client;
          void vscode.window
            .showWarningMessage(
              `Warp requests approval: ${e.reason ?? e.tool ?? "execute tool"}`,
              { modal: true },
              "Approve",
              "Deny",
            )
            .then(async (choice) => {
              const approved = choice === "Approve";
              try {
                await activeClient.request("agent.approve", { sessionId: sid, callId: cid, approved });
                output.appendLine(`[approval] ${approved ? "approved" : "denied"}`);
                setStatus("Running");
              } catch (err) {
                output.appendLine(`[approval error] ${(err as Error).message}`);
              }
            });
        }
        break;
      }
      case "terminal.output":
        output.append(e.chunk ?? "");
        break;
      case "agent.completed":
        output.appendLine(`\n[done] ${e.summary ?? ""}`);
        setStatus("Ready");
        break;
      case "agent.error":
        output.appendLine(`\n[error] ${e.message ?? ""}`);
        setStatus("Error", e.message);
        break;
    }
  });
  await client.connect();
  setStatus("Connected", url);
  output.appendLine(`Connected to ${url}`);
  return client;
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Warp");
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "workbench.action.output.toggleOutput";
  setStatus("Idle");
  context.subscriptions.push(output, statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.connect", async () => {
      try {
        await ensureClient();
        vscode.window.showInformationMessage("Warp connected.");
      } catch (error) {
        vscode.window.showErrorMessage(`Warp connection failed: ${(error as Error).message}`);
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
        const opened = (await daemon.request("project.open", { path: folder.uri.fsPath })) as {
          project: { id: string; name: string };
          workspace: { id: string; name: string };
        };
        projectId = opened.project.id;
        workspaceId = opened.workspace.id;
        output.appendLine(`Workspace opened: ${opened.workspace.name} (${opened.workspace.id})`);
        vscode.window.showInformationMessage(`Warp workspace: ${opened.workspace.name}`);
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to open workspace: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.runTask", async () => {
      if (!workspaceId) {
        vscode.window.showWarningMessage("Run 'Warp: Open Current Workspace' first.");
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
        setStatus("Running");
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
      setStatus("Cancelled");
      vscode.window.showInformationMessage("Warp task cancelled.");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.undo", async () => {
      if (!projectId) {
        vscode.window.showWarningMessage("Run 'Warp: Open Current Workspace' first.");
        return;
      }
      try {
        const daemon = await ensureClient();
        await daemon.request("project.undo", { projectId });
        vscode.window.showInformationMessage("Warp: Undid last snapshot.");
      } catch (error) {
        vscode.window.showErrorMessage(`Undo failed: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.revertFile", async () => {
      if (!projectId) {
        vscode.window.showWarningMessage("Run 'Warp: Open Current Workspace' first.");
        return;
      }
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage("Open a file in the editor to revert.");
        return;
      }
      const relPath = vscode.workspace.asRelativePath(editor.document.uri, false);
      const confirm = await vscode.window.showWarningMessage(
        `Revert all uncommitted changes to ${relPath}?`,
        { modal: true },
        "Revert",
      );
      if (confirm !== "Revert") return;
      try {
        const daemon = await ensureClient();
        await daemon.request("project.revertFile", { projectId, path: relPath });
        vscode.window.showInformationMessage(`Warp: Reverted ${relPath}.`);
      } catch (error) {
        vscode.window.showErrorMessage(`Revert failed: ${(error as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codeAgent.findReferences", async () => {
      if (!projectId) {
        vscode.window.showWarningMessage("Run 'Warp: Open Current Workspace' first.");
        return;
      }
      const editor = vscode.window.activeTextEditor;
      const wordRange = editor ? editor.document.getWordRangeAtPosition(editor.selection.active) : undefined;
      const defaultSymbol = editor && wordRange ? editor.document.getText(wordRange) : "";
      const symbol = await vscode.window.showInputBox({
        prompt: "Symbol name to find references for",
        value: defaultSymbol,
      });
      if (!symbol) return;
      try {
        const daemon = await ensureClient();
        const res = (await daemon.request("project.findReferences", { projectId, symbol })) as {
          references: { path: string; line: number; column: number; kind: string; preview: string }[];
        };
        output.show(true);
        output.appendLine(`\n[references: ${symbol}] (${res.references.length} found)`);
        for (const r of res.references) {
          output.appendLine(`  ${r.path}:${r.line}:${r.column} [${r.kind}] ${r.preview}`);
        }
      } catch (error) {
        vscode.window.showErrorMessage(`Reference lookup failed: ${(error as Error).message}`);
      }
    }),
  );
}

export function deactivate(): void {
  client?.close();
  client = undefined;
}
