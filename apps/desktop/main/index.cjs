const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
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
let mainWindow = null;
let updateState = {
  status: "idle",
  version: "",
  currentVersion: app.getVersion(),
  message: "",
};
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
      [paths.entry, "--port", String(port), "--db", dbPath],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          NODE_NO_WARNINGS: "1",
          CODE_AGENT_SCHEMA_PATH: paths.schema,
          CODE_AGENT_TOKEN: token,
          CODE_AGENT_MASK_TOKEN_LOG: "1",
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
  const proc = daemonProcess;
  daemonProcess = null;
  try {
    proc.kill("SIGTERM");
    const forceTimer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Already exited
        }
      }
    }, 2000);
    forceTimer.unref?.();
  } catch {
    // Ignore kill errors on shutdown
  }
}

function stopBundledDaemonAsync(timeoutMs = 3000) {
  if (!daemonProcess) return Promise.resolve();
  const proc = daemonProcess;
  daemonProcess = null;
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      clearTimeout(maxTimer);
      resolve();
    };
    proc.once("exit", finish);
    try {
      proc.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    const forceTimer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          finish();
        }
      }
    }, Math.min(2000, Math.floor(timeoutMs * 0.7)));
    forceTimer.unref?.();
    const maxTimer = setTimeout(finish, timeoutMs);
    maxTimer.unref?.();
  });
}

async function performUninstall(keepData) {
  await stopBundledDaemonAsync(3000);
  const shouldKeepData = Boolean(keepData);
  const dbPath = path.join(app.getPath("userData"), "code-agent.db");
  if (!shouldKeepData) {
    for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }
    console.log("[uninstall] deleted database at", dbPath);
    const cacheDir = path.join(app.getPath("cache"), "code-agent");
    if (fs.existsSync(cacheDir)) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      console.log("[uninstall] deleted cache at", cacheDir);
    }
  }
  app.quit();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#0d0f14",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

function setUpdateState(patch) {
  updateState = { ...updateState, currentVersion: app.getVersion(), ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("app:update-state", updateState);
  }
}

const RELEASES_URL = "https://github.com/Ganesh1110/Warp/releases/latest";

function isMacAppSigned() {
  if (process.platform !== "darwin") return true;
  if (!app.isPackaged) return false;
  try {
    const appBundlePath = path.resolve(process.resourcesPath, "..", "..");
    const res = spawnSync("codesign", ["-dvv", appBundlePath], { encoding: "utf8" });
    const output = `${res.stdout || ""}\n${res.stderr || ""}`;
    return /^Authority=(?!\(unavailable\)).+/m.test(output);
  } catch {
    return false;
  }
}

function getAutoUpdater() {
  if (!app.isPackaged) return null;
  try {
    return require("electron-updater").autoUpdater;
  } catch {
    return null;
  }
}

function setupAutoUpdater() {
  const autoUpdater = getAutoUpdater();
  if (!autoUpdater) return;

  const macSigned = isMacAppSigned();
  if (process.platform === "darwin" && !macSigned) {
    // Squirrel.Mac cannot self-update unsigned macOS bundles; surface a manual download instead.
    autoUpdater.autoDownload = false;
  }

  autoUpdater.on("checking-for-update", () => {
    setUpdateState({ status: "checking", message: "Checking for updates..." });
  });
  autoUpdater.on("update-available", (info) => {
    const version = info?.version || "latest";
    if (process.platform === "darwin" && !macSigned) {
      setUpdateState({
        status: "manual-update",
        version: info?.version || "",
        message: `v${version} is available. Download the new installer from GitHub Releases.`,
      });
      return;
    }
    setUpdateState({ status: "available", version: info?.version || "", message: `Downloading v${version}...` });
  });
  autoUpdater.on("update-not-available", () => {
    setUpdateState({ status: "not-available", message: "You are on the latest version." });
  });
  autoUpdater.on("error", (err) => {
    setUpdateState({ status: "error", message: err?.message || "Update check failed." });
  });
  autoUpdater.on("update-downloaded", async (info) => {
    const version = info?.version || "latest";
    setUpdateState({ status: "downloaded", version, message: `v${version} downloaded and ready to install.` });
    const res = await dialog.showMessageBox(mainWindow || undefined, {
      type: "info",
      buttons: ["Restart & Update", "Later"],
      defaultId: 0,
      cancelId: 1,
      title: "Update Ready",
      message: `Warp v${version} is ready to install.`,
      detail: "Restart the application now to apply the update.",
    });
    if (res.response === 0) {
      stopBundledDaemon();
      autoUpdater.quitAndInstall(false, true);
    }
  });

  autoUpdater.checkForUpdatesAndNotify().catch(() => {});
}

ipcMain.handle("app:updateStatus", () => updateState);

ipcMain.handle("app:checkForUpdates", async () => {
  if (!app.isPackaged) {
    setUpdateState({ status: "not-available", message: "Auto-update is only active in packaged builds." });
    return updateState;
  }
  const autoUpdater = getAutoUpdater();
  if (!autoUpdater) {
    setUpdateState({ status: "error", message: "Updater not available." });
    return updateState;
  }
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    setUpdateState({ status: "error", message: err?.message || "Update check failed." });
  }
  return updateState;
});

ipcMain.handle("app:restartAndUpdate", async () => {
  if (updateState.status === "manual-update") {
    await shell.openExternal(RELEASES_URL);
    return { ok: true, manual: true };
  }
  const autoUpdater = getAutoUpdater();
  if (autoUpdater && updateState.status === "downloaded") {
    stopBundledDaemon();
    autoUpdater.quitAndInstall(false, true);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("daemon:config", () => daemonConfig);

ipcMain.handle("uninstall:confirm", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showMessageBox(win || undefined, {
    type: "question",
    buttons: ["Keep Data", "Delete Data", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    title: "Uninstall Warp",
    message: "Do you want to remove your application data (databases, settings, cache)?",
    detail: "Your projects and chat history will be preserved if you choose to keep data.",
  });
  if (result.response === 0) return { action: "keep", keepData: true };
  if (result.response === 1) return { action: "delete", keepData: false };
  return { action: "cancel", keepData: true };
});

ipcMain.handle("uninstall:perform", async (_event, keepData) => {
  await performUninstall(keepData);
  return { success: true, keepData: Boolean(keepData) };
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
  setupAutoUpdater();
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
