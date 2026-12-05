const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fileOS", {
  api: (method, args = {}) => ipcRenderer.invoke("fileos:call", method, args),
  pick: () => ipcRenderer.invoke("fileos:pick"),
  open: (path, containing = false) =>
    ipcRenderer.invoke("fileos:open", path, containing),
  export: (format, path) => ipcRenderer.invoke("fileos:export", format, path),
  copy: (path) => ipcRenderer.invoke("fileos:copy", path),
  device: () => ipcRenderer.invoke("fileos:device"),
});
