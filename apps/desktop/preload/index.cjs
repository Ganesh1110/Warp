const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("codeAgent", {
  getConfig: () => ipcRenderer.invoke("daemon:config"),
  platform: process.platform,
});
