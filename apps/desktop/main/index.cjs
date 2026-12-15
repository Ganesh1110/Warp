const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const DEFAULT_PORT = Number(process.env.CODE_AGENT_PORT || 4319);

function findAvailablePort(preferredPort) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => {
      const fallback = net.createServer();
      fallback.once("error", () => resolve(preferredPort));
      fallback.listen(0, "127.0.0.1", () => {
        const addr = fallback.address();
        const port = typeof addr === "object" && addr ? addr.port : preferredPort;
        fallback.close(() => resolve(port));
      });
    });
    probe.listen(preferredPort, "127.0.0.1", () => {
      probe.close(() => resolve(preferredPort));
    });
  });
}
let daemonProcess = null;
let daemonConfig = {
  url: process.env.CODE_AGENT_DAEMON_URL || `ws://127.0.0.1:${DEFAULT_PORT}`,
  token: process.env.CODE_AGENT_TOKEN || "",
  managed: false,
  error: "",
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

async function startBundledDaemon() {
  if (process.env.CODE_AGENT_AUTO_DAEMON === "0") return;
  const paths = resolveDaemonPaths();
  if (!paths) return;

  const port = await findAvailablePort(DEFAULT_PORT);
  const token = process.env.CODE_AGENT_TOKEN || randomUUID();
  const dbPath = path.join(app.getPath("userData"), "code-agent.db");
  daemonConfig = {
    url: `ws://127.0.0.1:${port}`,
    token,
    managed: true,
    error: "",
  };

  return new Promise((resolve) => {
    let resolved = false;
    const done = () => {
      if (!resolved) {
        resolved = true;
        resolve();
      }
    };
    const timer = setTimeout(done, 4000);

    daemonProcess = spawn(
      process.execPath,
      [paths.entry, "--port", String(port), "--db", dbPath, "--token", token],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          NODE_NO_WARNINGS: "1",
          CODE_AGENT_SCHEMA_PATH: paths.schema,
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );

    daemonProcess.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      process.stdout.write(`[daemon] ${text}`);
      if (text.includes("listening on")) {
        daemonConfig.error = "";
        clearTimeout(timer);
        done();
      }
    });
    daemonProcess.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      process.stderr.write(`[daemon] ${text}`);
      if (!text.includes("ExperimentalWarning")) {
        daemonConfig.error = text.slice(0, 300);
      }
    });
    daemonProcess.on("error", (err) => {
      daemonConfig.error = err.message;
      clearTimeout(timer);
      done();
    });
    daemonProcess.on("exit", (code) => {
      if (code && code !== 0 && !daemonConfig.error) {
        daemonConfig.error = `Daemon exited with code ${code}`;
      }
      daemonProcess = null;
      clearTimeout(timer);
      done();
    });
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

async function performUninstall(keepData) {
  const dbPath = path.join(app.getPath("userData"), "code-agent.db");
  if (!keepData && fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
    console.log("[uninstall] deleted database at", dbPath);
  }
  // Also clear other user data caches if needed
  const cacheDir = path.join(app.getPath("cache"), "code-agent");
  if (fs.existsSync(cacheDir)) {
    fs.rmSync(cacheDir, { recursive: true });
    console.log("[uninstall] deleted cache at", cacheDir);
  }
  // Quit the app
  app.quit();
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

ipcMain.handle("uninstall:confirm", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showMessageBox(win || undefined, {
    type: "question",
    buttons: ["Keep Data", "Delete Data"],
    defaultId: 0,
    cancelId: 1,
    title: "Uninstall Code Agent",
    message: "Do you want to remove your application data (databases, settings, cache)?",
    detail: "Your projects and chat history will be preserved if you choose to keep data, but all application state will be reset.",
  });
  return result.response; // true = Delete Data, false = Keep Data
});

ipcMain.handle("uninstall:perform", async (event, keepData) => {
  await performUninstall(keepData);
  return { success: true };
});

ipcMain.handle("dialog:openDirectory", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win || undefined, {
    properties: ["openDirectory", "createDirectory"],
    title: "Open Workspace Folder",
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

app.whenReady().then(async () => {
  await startBundledDaemon();
  createWindow();
  if (app.isPackaged) {
    try {
      const { autoUpdater } = require("electron-updater");
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    } catch {
      // Auto-updater optional
    }
  }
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
