const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("codeAgent", {
  getConfig: () => ipcRenderer.invoke("daemon:config"),
  selectDirectory: () => ipcRenderer.invoke("dialog:openDirectory"),
  platform: process.platform,
});
