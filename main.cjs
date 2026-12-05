const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  clipboard,
  Menu,
  session,
} = require("electron");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

app.setName("FileOS");
const profile =
  process.env.FILEOS_PROFILE || path.join(app.getPath("appData"), "FileOS");
app.setPath("userData", profile);
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
const page = pathToFileURL(path.join(__dirname, "renderer", "index.html")).href;
let win,
  worker,
  failure = "",
  seq = 0;
const pending = new Map();
const publicMethods = new Set(
  "roots drives status pause resume cancel exclusions list detail dashboard storage overlay link collections settings duplicates duplicatePaths preview".split(
    " ",
  ),
);
function offline(reason) {
  failure = reason;
  for (const job of pending.values()) job.reject(new Error(reason));
  pending.clear();
}
function startWorker() {
  const base = app.isPackaged ? process.resourcesPath : __dirname;
  const python = path.join(base, "runtime", "python.exe");
  fs.mkdirSync(profile, { recursive: true });
  worker = spawn(
    python,
    [
      "-B",
      "-X",
      "utf8",
      "-u",
      path.join(base, "backend", "service.py"),
      "--db",
      path.join(profile, "inventory.sqlite3"),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const lines = readline.createInterface({
    input: worker.stdout,
    crlfDelay: Infinity,
  });
  lines.on("line", (line) => {
    try {
      const msg = JSON.parse(line),
        job = pending.get(msg.id);
      if (!job) return;
      pending.delete(msg.id);
      msg.error
        ? job.reject(new Error(String(msg.error)))
        : job.resolve(msg.result);
    } catch {
      offline(
        "The index service returned an unreadable response. Restart FileOS.",
      );
    }
  });
  worker.stderr.on("data", (b) => {
    if (!app.isPackaged) process.stderr.write(b);
  });
  worker.on("error", (e) =>
    offline("Could not start the index service: " + e.message),
  );
  worker.stdin.on("error", () =>
    offline("Connection to the index service closed."),
  );
  worker.on("exit", () =>
    offline("The index service stopped. Reopen FileOS to reconnect."),
  );
}
function rpc(method, args = {}) {
  if (failure) return Promise.reject(new Error(failure));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.stdin.write(JSON.stringify({ id, method, args }) + "\n");
  });
}
function handle(name, fn) {
  ipcMain.handle("fileos:" + name, (event, ...args) => {
    if (
      !win ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== page
    )
      throw Error("Unrecognized window");
    return fn(...args);
  });
}
async function start(pathname) {
  if (!path.isAbsolute(pathname))
    throw Error("Choose an absolute Windows folder.");
  if (path.resolve(pathname) === path.parse(path.resolve(pathname)).root) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["Cancel", "Index this drive"],
      defaultId: 0,
      cancelId: 0,
      message: "Index " + pathname + "?",
      detail:
        "FileOS indexes readable file and folder metadata. It skips protected locations and the exclusions in Settings. You can pause or cancel the scan.",
    });
    if (response !== 1) return null;
  }
  return rpc("start", { path: pathname });
}
handle("call", async (method, args = {}) => {
  if (method === "start") {
    const [roots, drives] = await Promise.all([rpc("roots"), rpc("drives")]);
    const p = String(args.path || "");
    if (
      ![...roots, ...drives].some(
        (r) => r.path.toLowerCase() === p.toLowerCase(),
      )
    )
      await rpc("detail", { path: p });
    return start(p);
  }
  if (!publicMethods.has(method)) throw Error("Unknown operation");
  return rpc(method, args);
});
handle("pick", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "Select a folder to index",
    properties: ["openDirectory", "dontAddToRecent"],
  });
  if (r.canceled) return null;
  const path = r.filePaths[0];
  const result = await start(path);
  return result === null ? null : { path };
});
handle("export", async (format, folder) => {
  const types = {
    csv: "CSV inventory",
    json: "JSON inventory",
    md: "Markdown folder tree",
  };
  if (!Object.hasOwn(types, format)) throw Error("Unsupported export format");
  const filename =
    (format === "md" ? "FileOS-tree" : "FileOS-inventory") +
    "-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "." +
    format;
  const r = await dialog.showSaveDialog(win, {
    title: "Export " + types[format],
    defaultPath: filename,
    filters: [{ name: types[format], extensions: [format] }],
    properties: ["dontAddToRecent"],
  });
  if (r.canceled) return null;
  return rpc("export", {
    format,
    path: folder || null,
    destination: r.filePath,
  });
});
handle("open", async (p, containing) => {
  const obj = await rpc("canOpen", { path: p });
  if (containing) {
    shell.showItemInFolder(obj.path);
    return;
  }
  if (
    obj.kind === "file" &&
    /\.(exe|msi|msp|scr|com|cmd|bat|ps1|vbs|js|jse|reg|hta|wsf|lnk|url|website|appref-ms|pif|cpl)$/i.test(
      p,
    )
  ) {
    const result = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Cancel", "Open file"],
      cancelId: 0,
      defaultId: 0,
      message: "Open this file with Windows?",
      detail: obj.path + "\nWindows may run code or follow a shortcut.",
    });
    if (result.response !== 1) return;
  }
  const err = await shell.openPath(obj.path);
  if (err) throw Error(err);
});
handle("copy", (p) => {
  clipboard.writeText(String(p));
  return true;
});
handle("device", () => ({
  name: os.hostname(),
  platform: os.version(),
  cpu: os.cpus()[0]?.model.trim(),
  ram: os.totalmem(),
  profile,
  version: app.getVersion(),
}));
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (worker && !worker.killed) {
    worker.stdin.end();
  }
});
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    startWorker();
    const allowGraphFullscreen = (contents, permission) =>
      permission === "fullscreen" &&
      contents === win?.webContents &&
      contents.getURL() === page;
    session.defaultSession.setPermissionCheckHandler(allowGraphFullscreen);
    session.defaultSession.setPermissionRequestHandler((contents, permission, reply) =>
      reply(allowGraphFullscreen(contents, permission)),
    );
    session.defaultSession.webRequest.onBeforeRequest(
      {
        urls: [
          "http://*/*",
          "https://*/*",
          "ws://*/*",
          "wss://*/*",
          "ftp://*/*",
        ],
      },
      (_d, cb) => cb({ cancel: true }),
    );
    Menu.setApplicationMenu(null);
    const area = require("electron").screen.getPrimaryDisplay().workAreaSize;
    win = new BrowserWindow({
      width: Math.min(1510, area.width),
      height: Math.min(930, area.height),
      icon: path.join(__dirname, "renderer", "mark.png"),
      minWidth: 930,
      minHeight: 620,
      backgroundColor: "#14161d",
      show: false,
      title: "FileOS",
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#181a22", symbolColor: "#c5c8d2", height: 40 },
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      if (url !== page) event.preventDefault();
    });
    win.once("ready-to-show", () => win.show());
    win.loadURL(page);
  });
}
