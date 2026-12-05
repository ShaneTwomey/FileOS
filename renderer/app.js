import { h, ic, base, canOpenEntry, canBrowseChildren } from "./shared.js";
import { mountGraph, mountTree, mountStorage } from "./visuals.js";
import { mountLibrary } from "./library.js";
import { overview, allDrives, settingsPage } from "./dashboard.js";
import { showDevice, showEntry } from "./inspector.js";

const $ = (s) => document.querySelector(s),
  api = window.fileOS.api;
const pages = {
  overview: [
    "Overview",
    "layout-dashboard",
    "Workspace overview",
    "Your indexed files and local drive capacity.",
  ],
  drives: [
    "All drives",
    "hard-drive",
    "All drives",
    "Choose a local drive or index a folder within it.",
  ],
  explorer: [
    "File explorer",
    "folders",
    "File explorer",
    "Browse indexed locations, folders and files.",
  ],
  graph: [
    "Global graph",
    "network",
    "Global graph",
    "Explore the connections between drives, folders and files.",
  ],
  storage: [
    "Storage map",
    "chart-pie",
    "Storage map",
    "Explore how indexed files use space.",
  ],
  timeline: [
    "Timeline",
    "clock-3",
    "Timeline",
    "Browse indexed files by date.",
  ],
  duplicates: [
    "Duplicate files",
    "copy",
    "Duplicate files",
    "Verify files with matching sizes by comparing their content hashes.",
  ],
  bookmarks: [
    "Bookmarks",
    "bookmark",
    "Bookmarks",
    "Files and folders you have bookmarked.",
  ],
  collections: [
    "Custom collections",
    "layers",
    "Custom collections",
    "Organize related items across folders and drives.",
  ],
  settings: [
    "Settings",
    "settings-2",
    "Settings",
    "Manage indexing and local preferences.",
  ],
  tree: [
    "Folder tree",
    "folder-tree",
    "Folder tree",
    "Expand directories to explore their hierarchy.",
  ],
  search: [
    "Search",
    "search",
    "Search files",
    "Search paths and combine filters across indexed locations.",
  ],
};
let roots = [],
  drives = [],
  device = {},
  status = {},
  active = 0,
  nextId = 1,
  revision = 0,
  cleanup,
  selected = null,
  inspecting = 0,
  polling = false,
  expectScan = false,
  seenStatus = "",
  pendingRefresh = false;
const tabs = [
  { id: 0, page: "overview", folder: null, state: {}, history: [], future: [] },
];
const tab = () => tabs.find((t) => t.id === active),
  ws = $("#workspace");
function toast(message) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = String(message).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 5800);
}
function run(action) {
  return Promise.resolve()
    .then(action)
    .catch((e) => toast(e.message || e));
}
function modal(title, body) {
  const m = $("#modal");
  if (m.open) m.close();
  m.innerHTML =
    "<header><h2>" +
    h(title) +
    '</h2><button title="Close dialog" data-dismiss>' +
    ic("x") +
    "</button></header>" +
    body;
  m.querySelectorAll("[data-dismiss]").forEach(
    (b) => (b.onclick = () => m.close()),
  );
  m.showModal();
  return m;
}
function panelHidden(value) {
  $("#shell").classList.toggle("no-inspector", value);
  localStorage.setItem("hideInspector", String(value));
}
function toggleInspector() {
  panelHidden(!$("#shell").classList.contains("no-inspector"));
}
function exportMenu(folder) {
  const m = modal(
    "Export inventory",
    '<div class="export-formats">' +
      [
        [
          "csv",
          "CSV inventory",
          "All indexed entries in a spreadsheet-compatible format.",
        ],
        ["json", "JSON inventory", "All indexed entries with metadata."],
        ...(folder
          ? [
              [
                "md",
                "Markdown tree",
                "The hierarchy below this indexed folder.",
              ],
            ]
          : []),
      ]
        .map(
          ([id, label, desc]) =>
            '<button class="outline" data-format="' +
            id +
            '">' +
            ic(id === "md" ? "folder-tree" : "download") +
            "<span>" +
            label +
            "<small>" +
            desc +
            "</small></span></button>",
        )
        .join("") +
      "</div>",
  );
  m.querySelectorAll("[data-format]").forEach(
    (b) =>
      (b.onclick = () => {
        m.close();
        doExport(b.dataset.format, b.dataset.format === "md" ? folder : null);
      }),
  );
}
function doExport(format, path) {
  return run(async () => {
    const r = await window.fileOS.export(format, path);
    if (r)
      toast(
        "Exported " + r.count.toLocaleString() + " entries to " + r.destination,
      );
  });
}
function snap(t) {
  return { page: t.page, folder: t.folder, state: t.state, selected };
}
function view(page, folder = null) {
  if (!pages[page]) return;
  const t = tab();
  if (t.page !== page || t.folder !== folder) {
    t.history.push(snap(t));
    t.future = [];
    t.page = page;
    t.folder = folder;
    t.state = {};
    selected = null;
  }
  return render();
}
function moveHistory(direction) {
  const t = tab(),
    from = direction < 0 ? t.history : t.future,
    to = direction < 0 ? t.future : t.history;
  if (!from.length) return;
  to.push(snap(t));
  const n = from.pop();
  Object.assign(t, { page: n.page, folder: n.folder, state: n.state });
  selected = n.selected;
  render();
}
function addTab() {
  const id = nextId++;
  tabs.push({
    id,
    page: "overview",
    folder: null,
    state: {},
    history: [],
    future: [],
  });
  changeTab(id);
}
function changeTab(id) {
  tab().selected = selected;
  active = id;
  selected = tab().selected || null;
  render();
}
function closeTab(id) {
  if (tabs.length === 1) return;
  const idx = tabs.findIndex((t) => t.id === id);
  if (active === id) {
    const n = tabs[idx === 0 ? 1 : idx - 1];
    active = n.id;
    selected = n.selected || null;
  }
  tabs.splice(idx, 1);
  render();
}
function navigation() {
  const nav = (id) =>
    '<button data-page="' +
    id +
    '" class="nav-item ' +
    (tab().page === id || (id === "explorer" && tab().page === "tree")
      ? "active"
      : "") +
    '">' +
    ic(pages[id][1]) +
    "<span>" +
    pages[id][0] +
    "</span></button>";
  $("#nav-work").innerHTML = [
    "overview",
    "drives",
    "explorer",
    "graph",
    "storage",
    "timeline",
    "duplicates",
  ]
    .map(nav)
    .join("");
  $("#nav-lib").innerHTML = ["bookmarks", "collections"].map(nav).join("");
  $("#settings-nav").innerHTML = ic("settings-2") + "Settings";
  $("#settings-nav").dataset.page = "settings";
  $("#settings-nav").className =
    "nav-item " + (tab().page === "settings" ? "active" : "");
  document
    .querySelectorAll("#sidebar [data-page]")
    .forEach((b) => (b.onclick = () => view(b.dataset.page)));
  $("#roots-nav").innerHTML = roots.length
    ? roots
        .map(
          (r) =>
            '<button class="root-link" title="' +
            h(r.path) +
            '" data-root="' +
            h(r.path) +
            '">' +
            ic("folder") +
            "<span>" +
            h(base(r.path)) +
            "</span></button>",
        )
        .join("")
    : '<p class="side-empty">No folders indexed</p>';
  $("#roots-nav")
    .querySelectorAll("button")
    .forEach((b) => (b.onclick = () => navigate(b.dataset.root)));
  $("#tabs").innerHTML =
    tabs
      .map(
        (t) =>
          '<div class="tab ' +
          (t.id === active ? "active" : "") +
          '"><button data-t="' +
          t.id +
          '">' +
          ic(pages[t.page][1]) +
          h(
            t.folder && t.page === "explorer"
              ? base(t.folder)
              : pages[t.page][0],
          ) +
          "</button>" +
          (tabs.length > 1
            ? '<button data-close="' +
              t.id +
              '" class="tab-close" aria-label="Close tab">' +
              ic("x") +
              "</button>"
            : "") +
          "</div>",
      )
      .join("") +
    '<button class="tab-add" title="New tab (Ctrl+T)" aria-label="New tab">' +
    ic("plus") +
    "</button>";
  $("#tabs")
    .querySelectorAll("[data-t]")
    .forEach((b) => (b.onclick = () => changeTab(+b.dataset.t)));
  $("#tabs")
    .querySelectorAll("[data-close]")
    .forEach((b) => (b.onclick = () => closeTab(+b.dataset.close)));
  $(".tab-add").onclick = addTab;
  const t = tab(),
    parts = [];
  if (t.folder && t.page !== "drives") {
    const root = roots
      .filter(
        (r) =>
          t.folder.toLowerCase() === r.path.toLowerCase() ||
          t.folder
            .toLowerCase()
            .startsWith(r.path.replace(/\\$/, "").toLowerCase() + "\\"),
      )
      .sort((a, b) => a.path.length - b.path.length)[0];
    if (root) {
      parts.push([base(root.path), root.path]);
      let p = root.path;
      for (const bit of t.folder
        .slice(root.path.length)
        .split("\\")
        .filter(Boolean)) {
        p = p.replace(/\\$/, "") + "\\" + bit;
        parts.push([bit, p]);
      }
    }
  }
  $("#route").innerHTML =
    '<button title="Back" id="back" ' +
    (t.history.length ? "" : "disabled") +
    ">" +
    ic("chevron-left") +
    '</button><button title="Forward" id="forward" ' +
    (t.future.length ? "" : "disabled") +
    ">" +
    ic("chevron-right") +
    '</button><span class="route-divider"></span><button id="crumb-home">' +
    ic("monitor") +
    "Workspace</button>" +
    ic("chevron-right") +
    '<span class="crumb-current">' +
    pages[t.page][0] +
    "</span>" +
    parts
      .map(
        ([n, p]) =>
          ic("chevron-right") +
          '<button data-crumb="' +
          h(p) +
          '" title="' +
          h(p) +
          '">' +
          h(n) +
          "</button>",
      )
      .join("");
  $("#back").onclick = () => moveHistory(-1);
  $("#forward").onclick = () => moveHistory(1);
  $("#crumb-home").onclick = () => view("overview");
  $("#route")
    .querySelectorAll("[data-crumb]")
    .forEach((b) => (b.onclick = () => navigate(b.dataset.crumb)));
}
function navigate(path) {
  return view("explorer", path);
}
async function pick() {
  await run(async () => {
    const r = await window.fileOS.pick();
    if (r) {
      expectScan = true;
      toast("Indexing " + r.path);
      await poll();
    }
  });
}
async function rescan(path) {
  await run(async () => {
    const r = await api("start", { path });
    if (r) {
      expectScan = true;
      await poll();
    }
  });
}
const openFile = (path) => run(() => window.fileOS.open(path));
function showInspector() {
  const id = ++inspecting,
    ctx = {
      api,
      drives,
      device,
      toast,
      run,
      modal,
      hide: () => panelHidden(true),
      select,
      open: openFile,
      rescan,
      export: doExport,
      current: (p) => inspecting === id && selected === p,
      refresh: () => showInspector(),
      changed: () => {
        if (
          ["graph", "bookmarks", "collections", "search"].includes(tab().page)
        )
          render();
        else showInspector();
      },
    };
  const box = $("#inspector");
  if (!selected) {
    showDevice(box, ctx);
    return;
  }
  const p = selected;
  showEntry(box, p, ctx).catch((e) => {
    if (id === inspecting) {
      selected = null;
      showDevice(box, ctx);
      toast(e.message);
    }
  });
}
function select(path) {
  selected = path;
  tab().selected = path;
  panelHidden(false);
  showInspector();
  ws.querySelectorAll("[data-path]").forEach((el) =>
    el.classList.toggle("selected", el.dataset.path === path),
  );
}
function context() {
  const t = tab();
  return {
    api,
    roots,
    drives,
    device,
    status,
    page: t.page,
    state: t.state,
    folder: t.folder,
    selected,
    select,
    navigate,
    open: openFile,
    toast,
    view,
    index: pick,
    rescan,
    tree: () => view("tree", t.folder),
    graph: () => view("graph", t.folder),
    render,
    run,
    modal,
    export: doExport,
  };
}
async function render() {
  pendingRefresh = false;
  const id = ++revision;
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  const t = tab(),
    page = t.page;
  navigation();
  showInspector();
  const visual = ["graph", "tree", "storage"].includes(page);
  const explorerTools = ["explorer", "tree", "graph", "storage"].includes(page)
    ? '<button title="Switch workspace view" id="switch-view">' +
      ic("panels-top-left") +
      "Views</button>"
    : "";
  $("#page-header").innerHTML =
    '<div class="grow"><h1>' +
    h(t.folder && page === "explorer" ? base(t.folder) : pages[page][2]) +
    "</h1><p>" +
    h(t.folder && page === "explorer" ? t.folder : pages[page][3]) +
    '</p></div><div class="actions">' +
    explorerTools +
    (page === "overview"
      ? '<button class="outline" id="overview-graph">' +
        ic("network") +
        "Open graph</button>"
      : "") +
    (["overview", "explorer", "tree", "search"].includes(page)
      ? '<button id="export" class="outline">' +
        ic("download") +
        "Export</button>"
      : "") +
    "</div>";
  $("#overview-graph")?.addEventListener("click", () => view("graph"));
  $("#export")?.addEventListener("click", () => exportMenu(t.folder));
  $("#switch-view")?.addEventListener("click", (e) =>
    showMenu(
      e.currentTarget.getBoundingClientRect().left,
      e.currentTarget.getBoundingClientRect().bottom,
      [
        [
          "File list",
          "list",
          () => {
            view("explorer", t.folder);
            tab().state.mode = "list";
            render();
          },
        ],
        [
          "Grid",
          "layout-grid",
          () => {
            view("explorer", t.folder);
            tab().state.mode = "grid";
            render();
          },
        ],
        ["Folder tree", "folder-tree", () => view("tree", t.folder)],
        ["Graph", "network", () => view("graph", t.folder)],
        ["Storage map", "chart-pie", () => view("storage", t.folder)],
        ["Timeline", "clock-3", () => view("timeline", t.folder)],
      ],
    ),
  );
  ws.classList.toggle("visual-page", visual);
  ws.scrollTop = 0;
  const host = document.createElement("div");
  host.className = "view-host";
  ws.replaceChildren(host);
  const ctx = context();
  let release;
  try {
    if (page === "overview") await overview(host, ctx);
    else if (page === "drives") allDrives(host, ctx);
    else if (page === "settings") await settingsPage(host, ctx);
    else if (visual)
      release = await {
        graph: mountGraph,
        tree: mountTree,
        storage: mountStorage,
      }[page](host, ctx);
    else release = await mountLibrary(host, ctx);
    if (typeof release === "function") {
      if (id !== revision) release();
      else cleanup = release;
    }
  } catch (e) {
    if (id === revision) {
      host.innerHTML =
        '<div class="empty large"><h2>Unable to load this view</h2><p>' +
        h(e.message) +
        '</p><button class="outline">Try again</button></div>';
      host.querySelector("button").onclick = () => render();
    }
  }
}
function showMenu(x, y, items) {
  const menu = $("#contextmenu");
  menu.hidden = false;
  menu.replaceChildren();
  for (const [label, icon, fn] of items) {
    const b = document.createElement("button");
    b.innerHTML = ic(icon) + h(label);
    b.onclick = () => {
      menu.hidden = true;
      run(fn);
    };
    menu.append(b);
  }
  menu.style.left =
    Math.max(2, Math.min(x, innerWidth - menu.offsetWidth - 4)) + "px";
  menu.style.top =
    Math.max(2, Math.min(y, innerHeight - menu.offsetHeight - 4)) + "px";
  menu.querySelector("button").focus();
}
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#contextmenu")) $("#contextmenu").hidden = true;
});
document.addEventListener("contextmenu", (e) => {
  const row = e.target.closest("[data-path]");
  if (!row || !ws.contains(row)) return;
  e.preventDefault();
  const path = row.dataset.path;
  run(async () => {
    const info = await api("detail", { path });
    showMenu(e.clientX, e.clientY, [
      ["Inspect", "info", () => select(path)],
      ...(canBrowseChildren(info)
        ? [
            ["Browse", "folder-open", () => navigate(path)],
            ["Focus graph", "network", () => view("graph", path)],
            ["Export Markdown tree", "download", () => doExport("md", path)],
          ]
        : []),
      ...(canOpenEntry(info) ? [["Open in Windows", "external-link", () => openFile(path)]] : []),
      ["Copy path", "copy", () => window.fileOS.copy(path)],
      [
        info.bookmarked ? "Remove bookmark" : "Bookmark",
        "bookmark",
        async () => {
          await api("overlay", { path, bookmarked: !info.bookmarked });
          await render();
        },
      ],
    ]);
  });
});
function showStatus() {
  const busy = ["scanning", "paused"].includes(status.state),
    state =
      {
        idle: "Index ready",
        scanning: "Indexing",
        paused: "Index paused",
        complete: "Index up to date",
        cancelled: "Scan cancelled",
        error: "Scan error",
      }[status.state] || "Connecting";
  const omissions = status.errors
    ? " · " + status.errors + " skipped or inaccessible"
    : "";
  const scope = busy && status.path ? (status.deep ? "Full scan of " : "Folder update for ") + status.path : "";
  const queued = status.queued || [];
  $("#statusbar").innerHTML =
    '<i class="status-dot ' +
    (busy ? "busy" : "") +
    '"></i><span title="' +
    h([scope, status.message].filter(Boolean).join(" · ")) +
    '">' +
    state +
    "</span>" +
    (busy
      ? " · " +
        Number(status.count || 0).toLocaleString() +
        ' items <span class="status-path" title="' +
        h(status.current) +
        '">' +
        h(status.current || "") +
        '</span><button data-scan-op="' +
        (status.state === "paused" ? "resume" : "pause") +
        '">' +
        ic(status.state === "paused" ? "play" : "pause") +
        (status.state === "paused" ? "Resume" : "Pause") +
        '</button><button data-scan-op="cancel">' +
        ic("square") +
        "Cancel</button>"
      : "<span>" + h(omissions) + "</span>") +
    (status.watch_errors
      ? '<span title="A location could not be monitored"> · Watch errors ' +
        status.watch_errors +
        "</span>"
      : "") +
    (queued.length
      ? '<span class="status-path" title="' + h(queued.join("\n")) + '">Full scan queued for ' +
        h(queued[0]) + (queued.length > 1 ? " (+" + (queued.length - 1) + ")" : "") + "</span>"
      : "") +
    '<span class="status-end">' +
    ic("database") +
    "Local index<span>·</span>" +
    roots.length +
    " location" +
    (roots.length === 1 ? "" : "s") +
    "</span>";
  $("#statusbar")
    .querySelectorAll("[data-scan-op]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          run(async () => {
            status = await api(b.dataset.scanOp);
            showStatus();
          })),
    );
}
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const s = await api("status"),
      done = ["complete", "error", "cancelled"].includes(s.state),
      sig = JSON.stringify([
        s.state,
        s.path,
        s.count,
        s.message,
        s.finished,
        s.revision,
      ]);
    status = s;
    if (done && (expectScan || sig !== seenStatus)) {
      expectScan = false;
      roots = await api("roots");
      pendingRefresh = true;
      if (s.state === "error") toast(s.message);
    }
    seenStatus = sig;
    showStatus();
    const editing =
      document.activeElement?.matches("input, textarea, select") ||
      $("#modal").open ||
      !$("#contextmenu").hidden ||
      !!ws.querySelector(".vf-panel,.vf-node-menu,.lib-filters");
    if (pendingRefresh && !editing) {
      if (tab().page === "settings") {
        navigation();
        pendingRefresh = false;
      } else await render();
    }
  } catch (e) {
    if (!$("#statusbar .muted-error")) {
      const b = $("#statusbar");
      b.textContent = "Index service unavailable. " + e.message;
      b.className = "muted-error";
    }
  } finally {
    polling = false;
  }
}
function resizer(selector, variable, min, max, direction) {
  const b = $(selector),
    adjust = (v) => {
      const value = Math.max(min, Math.min(max, v));
      document.documentElement.style.setProperty(variable, value + "px");
      localStorage.setItem(variable, String(value));
    };
  const saved = Number(localStorage.getItem(variable));
  if (saved) adjust(saved);
  b.onpointerdown = (e) => {
    const start = e.clientX,
      orig = parseFloat(
        getComputedStyle($("#shell")).gridTemplateColumns.split(" ")[
          direction === 1 ? 0 : 4
        ],
      );
    b.setPointerCapture(e.pointerId);
    b.onpointermove = (evt) => adjust(orig + direction * (evt.clientX - start));
    b.onlostpointercapture = () => {
      b.onpointermove = null;
    };
  };
  b.onkeydown = (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      adjust(
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(variable),
        ) +
          (e.key === "ArrowRight" ? 10 : -10) * direction,
      );
    }
  };
}
function search() {
  view("search").then(() =>
    ws.querySelector("input[type=search],input")?.focus(),
  );
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("#contextmenu").hidden = true;
    return;
  }
  if ($("#modal").open) return;
  const key = e.key.toLowerCase();
  const action = e.ctrlKey
    ? {
        k: search,
        o: pick,
        t: addTab,
        w: () => closeTab(active),
        i: toggleInspector,
      }[key]
    : e.altKey
      ? { arrowleft: () => moveHistory(-1), arrowright: () => moveHistory(1) }[
          key
        ]
      : key === "f5"
        ? render
        : null;
  if (action) {
    e.preventDefault();
    run(action);
  }
});
async function init() {
  $("#index-folder").innerHTML = ic("folder-plus") + "Index folder";
  $("#index-folder").onclick = pick;
  $("#search-top").innerHTML = ic("search") + "Search files<kbd>Ctrl K</kbd>";
  $("#search-top").onclick = search;
  $("#toggle-inspector").innerHTML = ic("panel-right");
  $("#toggle-inspector").onclick = toggleInspector;
  resizer("#resize-left", "--left", 145, 330, 1);
  resizer("#resize-right", "--right", 185, 430, -1);
  panelHidden(localStorage.getItem("hideInspector") === "true");
  [roots, drives, device, status] = await Promise.all([
    api("roots"),
    api("drives"),
    window.fileOS.device(),
    api("status"),
  ]);
  showStatus();
  await render();
  setInterval(poll, 1100);
}
init().catch((e) => {
  ws.innerHTML =
    '<div class="empty large"><h2>FileOS could not connect to its index</h2><p>' +
    h(e.message) +
    "</p></div>";
});
