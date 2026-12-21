const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("codeAgent", {
  getConfig: () => ipcRenderer.invoke("daemon:config"),
  selectDirectory: () => ipcRenderer.invoke("dialog:openDirectory"),
  getUpdateState: () => ipcRenderer.invoke("app:updateStatus"),
  checkForUpdates: () => ipcRenderer.invoke("app:checkForUpdates"),
  restartAndUpdate: () => ipcRenderer.invoke("app:restartAndUpdate"),
  onUpdateState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("app:update-state", listener);
    return () => ipcRenderer.removeListener("app:update-state", listener);
  },
  confirmUninstall: () => ipcRenderer.invoke("uninstall:confirm"),
  performUninstall: (keepData) => ipcRenderer.invoke("uninstall:perform", Boolean(keepData)),
  platform: process.platform,
});
