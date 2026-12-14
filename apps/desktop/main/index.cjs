const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_PORT = Number(process.env.CODE_AGENT_PORT || 4319);
let daemonProcess = null;
let daemonConfig = {
  url: process.env.CODE_AGENT_DAEMON_URL || `ws://127.0.0.1:${DEFAULT_PORT}`,
  token: process.env.CODE_AGENT_TOKEN || "",
};

function resolveDaemonPaths() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, "resources")
    : path.join(__dirname, "..", "resources");
  const entry = path.join(base, "daemon.mjs");
  const schema = path.join(base, "schema.sql");
  if (fs.existsSync(entry) && fs.existsSync(schema)) {
    return { entry, schema };
  }
  return null;
}

function startBundledDaemon() {
  if (process.env.CODE_AGENT_AUTO_DAEMON === "0") return;
  const paths = resolveDaemonPaths();
  if (!paths) return;

  const token = process.env.CODE_AGENT_TOKEN || randomUUID();
  const dbPath = path.join(app.getPath("userData"), "code-agent.db");
  daemonConfig = {
    url: `ws://127.0.0.1:${DEFAULT_PORT}`,
    token,
  };

  daemonProcess = spawn(
    process.execPath,
    [paths.entry, "--port", String(DEFAULT_PORT), "--db", dbPath, "--token", token],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        CODE_AGENT_SCHEMA_PATH: paths.schema,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );

  daemonProcess.stdout?.on("data", (chunk) => {
    process.stdout.write(`[daemon] ${chunk}`);
  });
  daemonProcess.stderr?.on("data", (chunk) => {
    process.stderr.write(`[daemon] ${chunk}`);
  });
  daemonProcess.on("exit", () => {
    daemonProcess = null;
  });
}

function stopBundledDaemon() {
  if (!daemonProcess) return;
  try {
    daemonProcess.kill("SIGTERM");
  } catch {
    // Ignore kill errors on shutdown
  }
  daemonProcess = null;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#0d0f14",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

ipcMain.handle("daemon:config", () => daemonConfig);

ipcMain.handle("dialog:openDirectory", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win || undefined, {
    properties: ["openDirectory", "createDirectory"],
    title: "Open Workspace Folder",
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

app.whenReady().then(() => {
  startBundledDaemon();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("will-quit", () => {
  stopBundledDaemon();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
