// FileOS visual workspaces. D3 is shipped locally and is used for layout only.
import { hash01 } from "./vendor/fildos.js";
import { entrySize, indexedSize, indexStatus, canOpenEntry, canBrowseChildren } from "./shared.js";
const SVG = "http://www.w3.org/2000/svg";
const paths = {
  branch:
    "M6 3v13a4 4 0 0 0 4 4h4M6 11h5a5 5 0 0 0 5-5M4 3h4M14 4h4v4h-4zM14 18h4v4h-4z",
  force:
    "M6 7l10 5-9 6M5 4a2.5 2.5 0 1 0 .01 0M18 9a2.5 2.5 0 1 0 .01 0M6 17a2.5 2.5 0 1 0 .01 0",
  sliders: "M3 6h9m4 0h5M3 12h3m4 0h11M3 18h12m4 0h2M12 3v6m-6 0v6m9 0v6",
  save: "M5 3h14v18l-7-4-7 4z",
  search: "M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  expand: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  fit: "M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5m4-4h10m-5-5v10",
  plus: "M4 12h16m-8-8v16",
  minus: "M4 12h16",
  down: "m7 10 5 5 5-5",
  right: "m9 6 6 6-6 6",
  folder: "M3 6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10H3z",
  file: "M5 3h9l5 5v13H5zM14 3v6h5",
  drive: "m5 5-3 11v4h20v-4L19 5zM2 16h20m-5 2h2",
  close: "m6 6 12 12M18 6 6 18",
  back: "m10 5-7 7 7 7m-7-7h18",
  focus: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6m12-3a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  layers: "m2 9 10-6 10 6-10 6zM2 13l10 6 10-6M2 17l10 6 10-6",
  map: "M3 4h18v16H3zM12 4v16m0-8h9",
  up: "m5 14 7-7 7 7",
  more: "M4 12h2m5 0h2m5 0h2",
  check: "m4 12 5 5L20 6",
  palette:
    "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-4c-1-2 1-3 3-3h2a3 3 0 0 0 3-3 9 9 0 0 0-10-8z",
};
function el(tag, cls, label) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (label != null) node.textContent = label;
  return node;
}
function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: 16,
    height: 16,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.6,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(key, value);
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", paths[name] || paths.file);
  svg.append(p);
  return svg;
}
function btn(label, action, glyph, compact = false) {
  const b = el("button", "vf-btn" + (compact ? " vf-icon" : ""));
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  if (glyph) b.append(icon(glyph));
  if (!compact) b.append(document.createTextNode(label));
  b.addEventListener("click", action);
  return b;
}
function input(type, value, label) {
  const i = el("input", "vf-input");
  i.type = type;
  i.value = value ?? "";
  i.setAttribute("aria-label", label);
  return i;
}
function select(options, value, label) {
  const s = el("select", "vf-input");
  s.setAttribute("aria-label", label);
  for (const [key, title] of options) {
    const o = el("option", "", title);
    o.value = key;
    s.append(o);
  }
  s.value = value;
  return s;
}
function field(label, control) {
  const l = el("label", "vf-field");
  l.append(el("span", "", label), control);
  return l;
}
function clean(p) {
  return String(p ?? "")
    .replaceAll("/", "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}
function basename(p) {
  return String(p).replace(/\\+$/, "").split("\\").pop() || p;
}
function driveOf(p) {
  return /^[a-z]:/i.test(p) ? p.slice(0, 2).toUpperCase() + "\\" : null;
}
function size(n) {
  n = Number(n) || 0;
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let t = 0;
  while (n >= 1024 && t < u.length - 1) {
    n /= 1024;
    t++;
  }
  return (
    (t === 0
      ? Math.round(n)
      : Number(n.toFixed(n < 10 ? 2 : 1))
    ).toLocaleString() +
    " " +
    u[t]
  );
}
const palette = {
  Drive: "#d7c5ff",
  Folder: "#aa9aef",
  Document: "#8daff4",
  Image: "#e8a6bc",
  Media: "#e4b17f",
  Code: "#79c3ab",
  Archive: "#c6ab79",
  Other: "#9babbf",
};
function kindOf(item) {
  if (
    item.drive ||
    (item.path && clean(item.path) === clean(driveOf(item.path)))
  )
    return "Drive";
  if (item.kind === "folder") return "Folder";
  const ext = (item.ext ?? "").toLowerCase();
  if (/^(docx?|xlsx?|pptx?|pdf|txt|md|csv|rtf|od[stp]|epub|tex)$/.test(ext))
    return "Document";
  if (/^(png|jpe?g|bmp|gif|webp|ico|svg|heic|avif|tiff?|psd|raw)$/.test(ext))
    return "Image";
  if (
    /^(mp[34]|m4[av]|wav|flac|aiff|aac|ogg|opus|mov|webm|mkv|avi|wmv)$/.test(
      ext,
    )
  )
    return "Media";
  if (
    /^(m?[jt]sx?|c[js]?s|c(pp)?|h(pp)?|pyw?|rs|go|rb|java|swift|sh|ps1|bat|kt|sql|html?|ya?ml|json|toml|ini|xml|vue)$/.test(
      ext,
    )
  )
    return "Code";
  if (/^(zip|rar|7z|tar|[gx]z|bz2|iso|cab|tgz)$/.test(ext)) return "Archive";
  return "Other";
}
function hash(s) {
  return Math.floor(hash01(s) * 0x100000000);
}
const tagColors = [
  "#bda4f5",
  "#e9a9bc",
  "#7ed1ad",
  "#86bce7",
  "#e3b27e",
  "#d5ca86",
  "#9eb4e0",
  "#d9a5da",
  "#85c8cb",
];
function makeShell(container, cls) {
  const pane = el("section", "vf-pane " + cls);
  container.replaceChildren(pane);
  const toolbar = el("div", "vf-bar"),
    area = el("div", "vf-area"),
    footer = el("div", "vf-foot");
  pane.append(toolbar, area, footer);
  return { pane, toolbar, area, footer };
}
function empty(area, title, description, action, callback) {
  const box = el("div", "vf-empty");
  box.append(icon("layers"), el("strong", "", title), el("p", "", description));
  if (action && callback) box.append(btn(action, callback, "plus"));
  area.append(box);
  return box;
}
function report(ctx, e) {
  ctx.toast?.(e instanceof Error ? e.message : String(e));
}
function utcDay(value, end = false) {
  if (!value) return null;
  const d = new Date(value + "T00:00:00");
  if (end) d.setDate(d.getDate() + 1);
  return d.getTime() / 1000 - (end ? 0.001 : 0);
}
function pathChain(p) {
  const drive = driveOf(p);
  if (!drive) return [p];
  const parts = p.slice(3).split("\\").filter(Boolean),
    chain = [drive];
  for (const part of parts)
    chain.push(chain.at(-1).replace(/\\$/, "") + "\\" + part);
  return chain;
}
function rootList(items) {
  return items
    .map((r) => (typeof r === "string" ? { path: r } : r))
    .filter((r) => r?.path);
}
const defaultGraph = {
  layout: "force",
  depth: 1,
  mode: "type",
  size: "uniform",
  nodes: 1,
  labels: 1,
  folders: true,
  files: true,
  ext: "",
  min: "",
  max: "",
  since: "",
  until: "",
  colors: {},
};
const CAP = 380,
  STEP = 18;

export function mountGraph(container, ctx) {
  const { pane, toolbar, area, footer } = makeShell(container, "vf-graph");
  const roots = rootList(ctx.roots || []),
    drives = rootList(ctx.drives || []),
    graph = el("canvas", "vf-canvas"),
    badge = el("div", "vf-map-badge"),
    lens = el("div", "vf-lens");
  graph.setAttribute(
    "aria-label",
    "File relationship graph. Use the node list to navigate with the keyboard.",
  );
  graph.tabIndex = 0;
  area.append(graph, badge, lens);
  const paint = graph.getContext("2d");
  let active = true,
    version = 0,
    frame = 0,
    focus = ctx.folder || null,
    chosen = ctx.selected,
    search = "",
    shown = [],
    edges = [],
    manual = [],
    panel = null,
    panelKind = "",
    menu = null,
    snapshot = null,
    dimensions = { w: 1, h: 1 },
    scale = { x: 0, y: 0, k: 1 },
    needFit = true,
    prefs = { ...defaultGraph, colors: {} },
    views = [],
    statusText = "";
  const expanded = new Set(),
    folded = new Set(),
    pages = new Map(),
    lookup = new Map(),
    stateCache = new Map();
  let dragging = null,
    moved = false,
    hover = null,
    legendVisible = true,
    lastSavedCamera = null;
  const layoutSwitcher = el("div", "vf-switch");
  const forceBtn = btn("Force", () => layout("force"), "force"),
    treeBtn = btn("Hierarchy", () => layout("tree"), "branch");
  layoutSwitcher.append(forceBtn, treeBtn);
  const finder = el("label", "vf-find");
  const query = input("search", "", "Find in graph");
  query.placeholder = "Find in graph";
  finder.append(icon("search"), query);
  const configure = btn("Controls", () => openPanel("controls"), "sliders"),
    saved = btn("Saved views", () => openPanel("saved"), "save", true);
  const idx = btn("Node list", () => openPanel("nodes"), "layers", true);
  const full = btn(
    "Full screen",
    async () => {
      try {
        if (document.fullscreenElement === pane)
          await document.exitFullscreen();
        else await pane.requestFullscreen();
      } catch (e) {
        report(ctx, e);
      }
    },
    "expand",
    true,
  );
  toolbar.append(layoutSwitcher, finder, configure, saved, idx, full);
  const zoomTools = el("div", "vf-zoom"),
    pct = el("span", "vf-percent", "100%");
  zoomTools.append(
    btn("Zoom out", () => zoomAt(0.8), "minus", true),
    pct,
    btn("Zoom in", () => zoomAt(1.25), "plus", true),
    btn("Fit graph", fit, "fit", true),
  );
  area.append(zoomTools);
  const graphCount = el("span", ""),
    graphHint = el("span", "vf-foot-right", "Drag to pan · Scroll to zoom");
  const legendButton = btn(
    "Legend",
    () => {
      legendVisible = !legendVisible;
      updateLegend();
    },
    "palette",
  );
  footer.append(graphCount, graphHint, legendButton);
  const d3 = globalThis.d3;
  if (!d3) {
    empty(
      area,
      "Graph library unavailable",
      "Reopen FileOS or reinstall the application.",
    );
    return () => pane.remove();
  }

  function colorKey(n) {
    if (prefs.mode !== "tag") return kindOf(n);
    return n.tags?.[0] || "Unclassified";
  }
  function color(n) {
    const key = colorKey(n);
    return (
      prefs.colors[prefs.mode + "/" + key] ||
      (prefs.mode === "tag"
        ? key === "Unclassified"
          ? "#9babbf"
          : tagColors[hash(key) % tagColors.length]
        : palette[key])
    );
  }
  function radius(n) {
    if (n.more) return 6 * prefs.nodes;
    const base = n.drive ? 12 : n.kind === "folder" ? 8 : 4.3;
    const bySize =
        Math.log2(1 + Math.max(0, n.total_size || n.size || 0)) / 5.5,
      byCount = Math.log2(1 + (n.child_files || 0) + (n.child_folders || 0));
    return (
      (base +
        (prefs.size === "bytes"
          ? Math.min(8, bySize)
          : prefs.size === "children"
            ? Math.min(8, byCount)
            : 0)) *
      prefs.nodes
    );
  }
  function isBranch(n) {
    return n.kind === "folder" && !n.more;
  }
  function driveState(n) {
    return !n.synthetic
      ? "Indexed drive"
      : roots.some((r) => clean(driveOf(r.path)) === n.key)
        ? "Partially indexed"
        : "Unindexed drive";
  }
  function expandable(n) {
    return isBranch(n) && canBrowseChildren(n) &&
      (!n.driveMeta || driveState(n) !== "Unindexed drive");
  }
  function driveInfo(n) {
    const d = n.driveMeta;
    return d && d.total > 0
      ? size(d.free) + " free of " + size(d.total)
      : "Capacity unavailable";
  }
  function matches(n) {
    return !!search && !n.more && n.path.toLowerCase().includes(search);
  }
  function isOpen(n) {
    return n?.opened === true;
  }
  function layout(value) {
    if (prefs.layout === value) return;
    prefs.layout = value;
    needFit = true;
    position();
    updateToolbar();
    if (panelKind === "controls") openPanel("controls", true);
  }
  function updateToolbar() {
    forceBtn.classList.toggle("on", prefs.layout === "force");
    treeBtn.classList.toggle("on", prefs.layout === "tree");
    forceBtn.setAttribute("aria-pressed", String(prefs.layout === "force"));
    treeBtn.setAttribute("aria-pressed", String(prefs.layout === "tree"));
  }
  function updateLegend() {
    lens.replaceChildren();
    lens.hidden = !legendVisible;
    const keys = new Map();
    for (const n of shown) if (!n.more) keys.set(colorKey(n), color(n));
    for (const [k, c] of [...keys].slice(0, 8)) {
      const item = el("span", "vf-key"),
        dot = el("i", "");
      dot.style.background = c;
      item.append(dot, document.createTextNode(k));
      lens.append(item);
    }
  }
  function updateBadges() {
    badge.replaceChildren();
    const b = el("span", "vf-badge");
    b.append(
      icon(focus ? "focus" : "force"),
      document.createTextNode(
        focus
          ? basename(focus)
          : drives.length
            ? "This PC"
            : "All indexed locations",
      ),
    );
    b.title = focus || (drives.length ? "This PC" : "All indexed locations");
    badge.append(b);
    if (focus)
      badge.append(btn("Clear focus", () => changeFocus(null), "close", true));
    else if (!roots.length && drives.length && ctx.index) {
      const add = btn("Choose folder…", () => ctx.index(), "folder");
      add.classList.add("vf-badge-action");
      badge.append(add);
    }
    const visible = shown.filter((n) => !n.more).length,
      rs = manual.length;
    const offline = shown.filter(
      (n) => n.driveMeta && driveState(n) === "Unindexed drive",
    ).length;
    let counts =
      visible.toLocaleString() +
      " nodes · " +
      edges.length.toLocaleString() +
      " hierarchy edges" +
      (rs ? " · " + rs + " manual link" + (rs === 1 ? "" : "s") : "");
    if (offline)
      counts +=
        " · " + offline + " unindexed " + (offline === 1 ? "drive" : "drives");
    if (!roots.length && drives.length && !focus)
      counts =
        drives.length +
        " available " +
        (drives.length === 1 ? "drive" : "drives") +
        " · No indexed locations";
    graphCount.textContent =
      statusText ||
      counts +
        (search ? " · " + shown.filter(matches).length + " matches" : "");
    updateLegend();
  }
  async function cached(method, args) {
    const key = method + "|" + JSON.stringify(args);
    if (!stateCache.has(key))
      stateCache.set(
        key,
        ctx.api(method, args).catch((e) => {
          stateCache.delete(key);
          throw e;
        }),
      );
    return stateCache.get(key);
  }
  function clearEmpty() {
    area.querySelector(".vf-empty")?.remove();
  }
  async function rebuild() {
    const token = ++version;
    clearEmpty();
    stopMenu();
    if (!roots.length && !focus && !drives.length) {
      shown = [];
      edges = [];
      manual = [];
      statusText = "No indexed locations";
      updateBadges();
      schedule();
      empty(
        area,
        "Your file graph starts here",
        "Choose a folder to see how its files and subfolders connect.",
        "Index a folder",
        ctx.index,
      );
      return;
    }
    statusText = "Loading branches…";
    updateBadges();
    try {
      const all = new Map(),
        treeEdges = [],
        queue = [];
      let hitCap = false,
        queued = new Set();
      function present(final) {
        const full = [...all.values()];
        shown = full.filter((n) => prefs.folders || !isBranch(n) || n.drive);
        lookup.clear();
        for (const n of shown) lookup.set(n.key, n);
        edges = treeEdges.filter(([a, b]) => lookup.has(a) && lookup.has(b));
        const pairs = new Set();
        manual = [];
        for (const n of shown)
          for (const other of n.links || []) {
            const b = clean(other),
              id = [n.key, b].sort().join("|");
            if (lookup.has(b) && n.key !== b && !pairs.has(id)) {
              pairs.add(id);
              manual.push([n.key, b]);
            }
          }
        // Retain hierarchy positions even when intermediate folders are hidden.
        snapshot = { full, treeEdges };
        statusText = final
          ? hitCap || all.size >= CAP
            ? "Showing up to " + CAP + " nodes · Focus a folder to see more"
            : ""
          : "Loading additional branches…";
        const refit = needFit;
        position();
        if (!final) needFit = refit;
        updateBadges();
      }
      function put(n, parent) {
        const key = clean(n.path);
        let cur = all.get(key);
        if (!cur) {
          if (all.size >= CAP) {
            hitCap = true;
            return null;
          }
          cur = { ...n, key, parentKey: parent || null };
          all.set(key, cur);
          if (parent) treeEdges.push([parent, key]);
        } else if (!n.synthetic) Object.assign(cur, n, { synthetic: false });
        return cur;
      }
      const addQueue = (node, depth) => {
        if (node && canBrowseChildren(node) && !queued.has(node.key)) {
          queued.add(node.key);
          queue.push({ node, depth });
        }
      };
      const locations = focus ? [{ path: focus }] : roots;
      if (!focus)
        for (const drive of drives)
          put(
            {
              path: drive.path,
              name: drive.path,
              kind: "folder",
              drive: true,
              driveMeta: drive,
              synthetic: true,
              opened: false,
            },
            null,
          );
      // Intermediate ancestors are real path segments. They expose only indexed descendants.
      const rootDetails = await Promise.all(
        locations.map((r) =>
          cached("detail", { path: r.path }).catch(() => null),
        ),
      );
      if (!active || token !== version) return;
      for (let i = 0; i < locations.length; i++) {
        const root = locations[i],
          chain = focus ? [root.path] : pathChain(root.path);
        let parent = null;
        for (let j = 0; j < chain.length; j++) {
          const p = chain[j],
            last = j === chain.length - 1,
            isDrive = clean(p) === clean(driveOf(p)),
            detail = last ? rootDetails[i] : null;
          const n = put(
            {
              path: p,
              name: isDrive ? p : basename(p),
              kind: "folder",
              synthetic: !detail,
              drive: isDrive,
              opened: false,
              ...(detail || {}),
            },
            parent,
          );
          if (!n) break;
          if (last) {
            addQueue(n, 0);
          } else n.opened = !folded.has(n.key);
          if (folded.has(n.key)) break;
          parent = n.key;
        }
      }
      for (let cursor = 0; cursor < queue.length && all.size < CAP; ) {
        const batch = queue.slice(cursor, cursor + 5);
        cursor += batch.length;
        const loaded = await Promise.all(
          batch.map(async ({ node, depth }) => {
            const shouldOpen =
              !folded.has(node.key) &&
              (expanded.has(node.key) || depth < Number(prefs.depth));
            node.opened = shouldOpen;
            if (!shouldOpen || node.synthetic) return null;
            // Shared per-branch budget favors folder navigation without starving leaves.
            const pageNumber = pages.get(node.key) || 0,
              filters = {};
            if (prefs.ext.trim()) filters.ext = prefs.ext.trim();
            if (prefs.min !== "")
              filters.minSize = Math.max(0, Number(prefs.min)) * 1048576;
            if (prefs.max !== "")
              filters.maxSize = Math.max(0, Number(prefs.max)) * 1048576;
            if (prefs.since) filters.modifiedAfter = utcDay(prefs.since);
            if (prefs.until) filters.modifiedBefore = utcDay(prefs.until, true);
            const query = (kind, offset = 0) =>
              cached("list", {
                parent: node.path,
                kind,
                limit: STEP,
                offset,
                sort: "name",
                ...(kind === "file" ? filters : {}),
              });
            const [firstFolders, firstFiles] = await Promise.all([
              query("folder"),
              prefs.files
                ? query("file")
                : Promise.resolve({ items: [], total: 0 }),
            ]);
            const nf = firstFolders.total,
              nt = firstFiles.total,
              total = nf + nt;
            const current = Math.min(
              pageNumber,
              Math.max(0, Math.ceil(total / STEP) - 1),
            );
            const folderOffset = (page) =>
              Math.min(
                nf,
                Math.max(Math.ceil(STEP / 2) * page, STEP * page - nt),
              );
            const start = folderOffset(current),
              fileStart = Math.min(nt, current * STEP - start),
              nFolders = folderOffset(current + 1) - start;
            const [folders, files] = await Promise.all([
              start && start < nf ? query("folder", start) : firstFolders,
              fileStart && fileStart < nt
                ? query("file", fileStart)
                : firstFiles,
            ]);
            const children = [
              ...(start < nf ? folders.items.slice(0, nFolders) : []),
              ...(fileStart < nt ? files.items.slice(0, STEP - nFolders) : []),
            ];
            return {
              node,
              depth,
              children,
              current,
              remaining: Math.max(0, total - (current + 1) * STEP),
            };
          }),
        );
        if (!active || token !== version) return;
        for (const group of loaded) {
          if (!group) continue;
          const { node, depth, children, current, remaining } = group;
          for (const item of children) {
            const n = put(
              { ...item, drive: false, synthetic: false },
              node.key,
            );
            if (n && isBranch(n)) addQueue(n, depth + 1);
          }
          function pager(direction, label, target) {
            if (all.size >= CAP) return;
            const key = "@" + direction + "|" + node.key;
            all.set(key, {
              key,
              more: true,
              kind: "group",
              name: label,
              path: node.path,
              parentKey: node.key,
              page: target,
            });
            treeEdges.push([node.key, key]);
          }
          if (current > 0) pager("prev", "Previous " + STEP, current - 1);
          if (remaining > 0)
            pager(
              "more",
              "Next " +
                Math.min(STEP, remaining) +
                " of " +
                remaining.toLocaleString(),
              current + 1,
            );
        }
        if (
          !snapshot &&
          cursor < queue.length &&
          Number(prefs.depth) > 1 &&
          all.size < CAP
        ) {
          present(false);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (!active || token !== version) return;
        }
      }
      if (!active || token !== version) return;
      present(true);
      if (panelKind === "nodes") openPanel("nodes", true);
      if (!shown.length)
        empty(
          area,
          "No matching nodes",
          "Adjust the graph controls to include files or folders.",
        );
    } catch (e) {
      if (active && token === version) {
        statusText = "Could not load graph";
        updateBadges();
        empty(
          area,
          "Graph could not load",
          String(e.message || e),
          "Retry",
          () => {
            stateCache.clear();
            rebuild();
          },
        );
      }
    }
  }
  function position() {
    if (!snapshot) return;
    const { full, treeEdges } = snapshot,
      by = new Map(full.map((n) => [n.key, n]));
    const children = new Map();
    for (const [a, b] of treeEdges) {
      if (!children.has(a)) children.set(a, []);
      children.get(a).push(by.get(b));
    }
    const root = { key: "@root" },
      forest = full.filter((n) => !n.parentKey);
    children.set(root.key, forest);
    const hierarchy = d3.hierarchy(root, (n) => children.get(n.key));
    if (prefs.layout === "tree") {
      d3.tree().nodeSize([42, 145])(hierarchy);
      for (const h of hierarchy.descendants().slice(1)) {
        h.data.x = h.y;
        h.data.y = h.x;
      }
    } else {
      d3
        .tree()
        .size([Math.PI * 2, 1])
        .separation(
          (a, b) => (a.parent === b.parent ? 1 : 1.5) / Math.max(1, a.depth),
        )(hierarchy);
      for (const h of hierarchy.descendants().slice(1)) {
        const ring = (h.depth - (forest.length === 1 ? 1 : 0)) * 85,
          theta = h.x - Math.PI / 2;
        Object.assign(h.data, {
          x: Math.cos(theta) * ring,
          y: Math.sin(theta) * ring,
          vx: 0,
          vy: 0,
        });
      }
      const sim = d3
        .forceSimulation(full)
        .stop()
        .force(
          "links",
          d3
            .forceLink(
              treeEdges.map(([source, target]) => ({ source, target })),
            )
            .id((n) => n.key)
            .distance((l) =>
              l.target.more ? 54 : l.target.kind === "folder" ? 91 : 65,
            )
            .strength(0.58),
        )
        .force(
          "charge",
          d3
            .forceManyBody()
            .strength((n) => (n.kind === "folder" ? -170 : -80))
            .distanceMax(400),
        )
        .force(
          "collide",
          d3.forceCollide((n) => radius(n) + 12),
        )
        .force("x", d3.forceX((n) => n.x).strength(0.065))
        .force("y", d3.forceY((n) => n.y).strength(0.065));
      sim.tick(full.length > 180 ? 55 : 80);
      sim.stop();
    }
    if (needFit) {
      fit();
      needFit = false;
    } else schedule();
  }
  function fit() {
    if (!shown.length) return;
    const { w, h } = dimensions;
    let loX = Infinity,
      hiX = -Infinity,
      loY = Infinity,
      hiY = -Infinity;
    for (const n of shown) {
      loX = Math.min(loX, n.x);
      hiX = Math.max(hiX, n.x);
      loY = Math.min(loY, n.y);
      hiY = Math.max(hiY, n.y);
    }
    const k = Math.min(
      1.7,
      Math.max(
        0.045,
        Math.min(
          (w - 90) / Math.max(100, hiX - loX + 85),
          (h - 110) / Math.max(100, hiY - loY + 35),
        ),
      ),
    );
    scale = {
      x: w / 2 - ((loX + hiX) * k) / 2,
      y: h / 2 - ((loY + hiY) * k) / 2,
      k,
    };
    if (lastSavedCamera) {
      scale = lastSavedCamera;
      lastSavedCamera = null;
    }
    schedule();
  }
  function zoomAt(factor, x = dimensions.w / 2, y = dimensions.h / 2) {
    const k = Math.max(0.035, Math.min(6, scale.k * factor)),
      ratio = k / scale.k;
    scale = { x: x - (x - scale.x) * ratio, y: y - (y - scale.y) * ratio, k };
    schedule();
  }
  function schedule() {
    if (!frame && active)
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
  }
  function draw() {
    const { w, h } = dimensions,
      k = scale.k,
      p = paint,
      dpr = graph.width / Math.max(1, w);
    p.setTransform(dpr, 0, 0, dpr, 0, 0);
    p.clearRect(0, 0, w, h);
    pct.textContent = Math.round(k * 100) + "%";
    p.save();
    p.translate(scale.x, scale.y);
    p.scale(k, k);
    const selected = clean(chosen);
    function line(a, b, manualLink) {
      const x = lookup.get(a),
        y = lookup.get(b);
      if (!x || !y) return;
      const bright =
        a === selected ||
        b === selected ||
        a === hover?.key ||
        b === hover?.key;
      p.strokeStyle = manualLink ? "#dda3be" : bright ? "#a89acb" : "#57546d";
      p.globalAlpha =
        search && !matches(x) && !matches(y) ? 0.18 : bright ? 0.95 : 0.58;
      p.lineWidth = (bright ? 1.55 : 1) / k;
      p.setLineDash(manualLink ? [5 / k, 4 / k] : []);
      p.beginPath();
      p.moveTo(x.x, x.y);
      if (prefs.layout === "tree" && !manualLink) {
        const mid = (x.x + y.x) / 2;
        p.bezierCurveTo(mid, x.y, mid, y.y, y.x, y.y);
      } else p.lineTo(y.x, y.y);
      p.stroke();
    }
    for (const [a, b] of edges) line(a, b, false);
    for (const [a, b] of manual) line(a, b, true);
    p.setLineDash([]);
    for (const n of shown) {
      const r = radius(n),
        highlighted = n.key === selected || n.key === hover?.key || matches(n),
        c = n.more ? "#9291aa" : color(n);
      const sx = n.x * k + scale.x,
        sy = n.y * k + scale.y;
      if (sx < -120 || sy < -35 || sx > w + 120 || sy > h + 35) continue;
      p.globalAlpha = search && !matches(n) && !highlighted ? 0.22 : 1;
      if (highlighted || n.drive) {
        p.strokeStyle = n.driveMeta ? "#665c7b" : c;
        p.lineWidth = 1.4 / k;
        p.beginPath();
        p.arc(n.x, n.y, r + (highlighted ? 4 : 3) / k, 0, Math.PI * 2);
        p.stroke();
      }
      if (n.driveMeta?.total > 0) {
        const fraction = Math.max(
          0,
          Math.min(1, 1 - n.driveMeta.free / n.driveMeta.total),
        );
        p.strokeStyle = c;
        p.lineWidth = 2.1 / k;
        p.beginPath();
        p.arc(
          n.x,
          n.y,
          r + (highlighted ? 4 : 3) / k,
          -Math.PI / 2,
          Math.PI * 2 * fraction - Math.PI / 2,
        );
        p.stroke();
      }
      p.fillStyle = c;
      p.beginPath();
      p.arc(n.x, n.y, r, 0, Math.PI * 2);
      p.fill();
      if (n.drive || isBranch(n) || n.more) {
        p.strokeStyle = "#252332";
        p.lineWidth = Math.max(1, r * 0.13);
        p.lineJoin = "round";
        p.beginPath();
        if (n.more) {
          p.moveTo(n.x - r * 0.48, n.y);
          p.lineTo(n.x + r * 0.48, n.y);
          p.moveTo(n.x, n.y - r * 0.48);
          p.lineTo(n.x, n.y + r * 0.48);
        } else if (n.drive) {
          p.rect(n.x - r * 0.53, n.y - r * 0.28, r * 1.06, r * 0.62);
          p.moveTo(n.x - r * 0.36, n.y + r * 0.09);
          p.lineTo(n.x + r * 0.36, n.y + r * 0.09);
        } else {
          p.moveTo(n.x - r * 0.55, n.y - r * 0.36);
          p.lineTo(n.x - r * 0.1, n.y - r * 0.36);
          p.lineTo(n.x + r * 0.04, n.y - r * 0.2);
          p.lineTo(n.x + r * 0.54, n.y - r * 0.2);
          p.lineTo(n.x + r * 0.54, n.y + r * 0.34);
          p.lineTo(n.x - r * 0.55, n.y + r * 0.34);
          p.closePath();
        }
        p.stroke();
      }
      if (
        highlighted ||
        (n.kind === "folder" || n.more ? k > 0.22 : k > 0.78) ||
        shown.length < 12
      ) {
        const fs =
          ((highlighted ? 12 : 11) * prefs.labels) /
          Math.max(0.78, Math.min(1.6, k));
        p.font =
          (highlighted || n.drive ? "600 " : "400 ") +
          fs +
          'px "Segoe UI", sans-serif';
        p.textAlign = "center";
        p.textBaseline = "top";
        p.lineJoin = "round";
        p.lineWidth = 3.4 / k;
        p.strokeStyle = "#191920";
        p.fillStyle = highlighted
          ? "#f4f1ff"
          : n.kind === "folder"
            ? "#dcd8eb"
            : "#c0bacf";
        const label = n.name.length > 29 ? n.name.slice(0, 27) + "…" : n.name,
          yy = n.y + r + 4 / k;
        p.strokeText(label, n.x, yy);
        p.fillText(label, n.x, yy);
        const status = n.driveMeta ? driveState(n) : indexStatus(n);
        if (status && (n.scan_state === "excluded" || shown.length <= 8 || highlighted)) {
          p.font = "400 " + fs * 0.83 + 'px "Segoe UI", sans-serif';
          p.fillStyle = "#b2abba";
          p.strokeText(status, n.x, yy + fs * 1.23);
          p.fillText(status, n.x, yy + fs * 1.23);
          if (n.driveMeta && !roots.length) {
            p.strokeText(driveInfo(n), n.x, yy + fs * 2.25);
            p.fillText(driveInfo(n), n.x, yy + fs * 2.25);
          }
        }
      }
    }
    p.restore();
    p.globalAlpha = 1;
  }
  function at(ev) {
    const b = graph.getBoundingClientRect(),
      x = ev.clientX - b.left,
      y = ev.clientY - b.top;
    return { x, y };
  }
  function hit(x, y) {
    let nearest = null,
      best = Infinity;
    for (const n of shown) {
      const d = Math.hypot(
        n.x * scale.k + scale.x - x,
        n.y * scale.k + scale.y - y,
      );
      if (d < Math.max(6, radius(n) * scale.k + 3) && d < best) {
        nearest = n;
        best = d;
      }
    }
    return nearest;
  }
  function stopMenu() {
    menu?.remove();
    menu = null;
  }
  function inspect(n) {
    if (n.more) {
      more(n);
      return;
    }
    chosen = n.path;
    if (!n.synthetic) ctx.select?.(n.path);
    schedule();
  }
  function toggle(n) {
    if (!expandable(n)) return;
    if (isOpen(n)) {
      expanded.delete(n.key);
      folded.add(n.key);
    } else {
      folded.delete(n.key);
      expanded.add(n.key);
    }
    rebuild();
  }
  function more(n) {
    pages.set(n.parentKey, n.page);
    rebuild();
  }
  function changeFocus(p) {
    if (p === focus) return;
    focus = p;
    folded.clear();
    expanded.clear();
    pages.clear();
    needFit = true;
    closePanel();
    rebuild();
  }
  function activate(n) {
    if (n.more) return more(n);
    if (!canOpenEntry(n) && !canBrowseChildren(n)) return inspect(n);
    if (n.driveMeta && !expandable(n))
      return showMenu(n, n.x * scale.k + scale.x, n.y * scale.k + scale.y);
    if (isBranch(n)) {
      if (n.synthetic) toggle(n);
      else changeFocus(n.path);
    } else if (!n.synthetic) ctx.open?.(n.path);
  }
  function showMenu(n, x, y) {
    stopMenu();
    if (!n || n.more) return;
    menu = el("div", "vf-node-menu");
    menu.append(el("strong", "vf-menu-title", n.name));
    if (indexStatus(n)) menu.append(el("small", "", indexStatus(n)));
    const add = (label, glyph, fn) =>
      menu.append(
        btn(
          label,
          () => {
            stopMenu();
            fn();
          },
          glyph,
        ),
      );
    if (n.driveMeta) {
      menu.append(
        el(
          "small",
          "",
          driveState(n) +
            " · " +
            (n.driveMeta.type === "removable"
              ? "Removable drive"
              : "Local drive"),
        ),
        el("small", "", driveInfo(n)),
      );
    }
    if (isBranch(n)) {
      if (expandable(n))
        add(isOpen(n) ? "Collapse branch" : "Expand branch", "branch", () =>
          toggle(n),
        );
      if (!n.synthetic && canBrowseChildren(n)) {
        add("Focus this folder", "focus", () => changeFocus(n.path));
        add("Browse folder", "folder", () => ctx.navigate?.(n.path));
      }
    } else if (canOpenEntry(n)) {
      add("Open file", "file", () => ctx.open?.(n.path));
    }
    if (!n.synthetic) add("Inspect", "sliders", () => inspect(n));
    if (n.driveMeta && n.synthetic) {
      if (ctx.rescan) add("Index drive…", "drive", () => ctx.rescan(n.path));
      if (ctx.index) add("Choose folder…", "folder", () => ctx.index());
    }
    if (n.synthetic && !n.driveMeta)
      menu.append(el("small", "", "Path to an indexed location"));
    area.append(menu);
    menu.style.left =
      Math.max(4, Math.min(x + 8, dimensions.w - menu.offsetWidth - 5)) + "px";
    menu.style.top =
      Math.max(4, Math.min(y + 8, dimensions.h - menu.offsetHeight - 5)) + "px";
  }
  graph.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { x, y } = at(e);
      zoomAt(Math.exp(-Math.max(-240, Math.min(240, e.deltaY)) * 0.0017), x, y);
    },
    { passive: false },
  );
  graph.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    stopMenu();
    closePanel();
    const { x, y } = at(e);
    dragging = { x, y, startX: scale.x, startY: scale.y, id: e.pointerId };
    moved = false;
    graph.setPointerCapture(e.pointerId);
    graph.classList.add("dragging");
  });
  graph.addEventListener("pointermove", (e) => {
    const { x, y } = at(e);
    if (dragging) {
      if (Math.hypot(x - dragging.x, y - dragging.y) > 3) moved = true;
      if (moved) {
        scale.x = dragging.startX + x - dragging.x;
        scale.y = dragging.startY + y - dragging.y;
        schedule();
      }
      return;
    }
    const next = hit(x, y);
    if (next !== hover) {
      hover = next;
      graph.title = next
        ? next.more
          ? next.name
          : next.path +
            (next.driveMeta
              ? "\n" + driveState(next) + " · " + driveInfo(next)
              : indexStatus(next)
                ? "\n" + indexStatus(next)
              : isBranch(next)
                ? "\nClick for branch actions · Double-click to focus"
                : "")
        : "";
      graph.style.cursor = next ? "pointer" : "grab";
      schedule();
    }
  });
  graph.addEventListener("pointerleave", () => {
    hover = null;
    schedule();
  });
  graph.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = null;
    graph.classList.remove("dragging");
    if (moved) return;
    const { x, y } = at(e),
      n = hit(x, y);
    if (n) {
      inspect(n);
      if (isBranch(n)) showMenu(n, x, y);
    }
  });
  graph.addEventListener("pointercancel", () => {
    dragging = null;
    graph.classList.remove("dragging");
  });
  graph.addEventListener("dblclick", (e) => {
    const { x, y } = at(e),
      n = hit(x, y);
    if (n) {
      stopMenu();
      activate(n);
    }
  });
  graph.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const { x, y } = at(e),
      n = hit(x, y);
    if (n) {
      inspect(n);
      showMenu(n, x, y);
    }
  });
  function reveal(n) {
    scale.x = dimensions.w / 2 - n.x * scale.k;
    scale.y = dimensions.h / 2 - n.y * scale.k;
    inspect(n);
  }
  query.addEventListener("input", () => {
    search = query.value.trim().toLowerCase();
    updateBadges();
    schedule();
  });
  query.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const matchesNow = shown.filter(matches),
        idx = matchesNow.findIndex((n) => clean(n.path) === clean(chosen));
      if (matchesNow.length) reveal(matchesNow[(idx + 1) % matchesNow.length]);
    }
  });
  graph.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") zoomAt(1.25);
    else if (e.key === "-") zoomAt(0.8);
    else if (e.key === "0") fit();
    else if (e.key.toLowerCase() === "f") {
      query.focus();
    } else if (e.key === "Enter") {
      const n = lookup.get(clean(chosen));
      if (n) activate(n);
    } else if (e.key === " ") {
      const n = lookup.get(clean(chosen));
      if (n) toggle(n);
    } else if (
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
    ) {
      const dx = e.key === "ArrowLeft" ? 36 : e.key === "ArrowRight" ? -36 : 0,
        dy = e.key === "ArrowUp" ? 36 : e.key === "ArrowDown" ? -36 : 0;
      scale.x += dx;
      scale.y += dy;
      schedule();
    } else return;
    e.preventDefault();
  });
  function closePanel() {
    panel?.remove();
    panel = null;
    panelKind = "";
  }
  function openPanel(kind, refresh = false) {
    if (panelKind === kind && !refresh) {
      closePanel();
      return;
    }
    closePanel();
    stopMenu();
    panelKind = kind;
    panel = el("section", "vf-panel");
    const head = el("div", "vf-panel-head");
    head.append(
      el(
        "strong",
        "",
        kind === "controls"
          ? "Graph controls"
          : kind === "saved"
            ? "Saved graph views"
            : "Visible nodes",
      ),
      btn("Close", closePanel, "close", true),
    );
    panel.append(head);
    area.append(panel);
    if (kind === "controls") controlPanel();
    else if (kind === "saved") savePanel();
    else nodePanel();
  }
  function controlPanel() {
    const form = el("form", "vf-form"),
      row = (...items) => {
        const r = el("div", "vf-field-row");
        r.append(...items);
        return r;
      };
    const depth = select(
      [0, 1, 2, 3, 4, 5].map((v) => [String(v), String(v)]),
      String(prefs.depth),
      "Automatic depth",
    );
    const mode = select(
      [
        ["type", "File type"],
        ["tag", "First tag"],
      ],
      prefs.mode,
      "Color by",
    );
    const sizeOpt = select(
      [
        ["uniform", "Uniform"],
        ["bytes", "Storage size"],
        ["children", "Child count"],
      ],
      prefs.size,
      "Size by",
    );
    const n = input("range", prefs.nodes, "Node size"),
      l = input("range", prefs.labels, "Label size");
    for (const f of [n, l]) {
      f.min = 0.65;
      f.max = 1.9;
      f.step = 0.05;
    }
    const folders = input("checkbox", "", "Show folders"),
      files = input("checkbox", "", "Show files");
    folders.checked = prefs.folders;
    files.checked = prefs.files;
    const ext = input("text", prefs.ext, "Extensions");
    ext.placeholder = "pdf, docx";
    const min = input("number", prefs.min, "Minimum size in MB"),
      max = input("number", prefs.max, "Maximum size in MB");
    for (const f of [min, max]) {
      f.min = "0";
      f.step = "any";
      f.placeholder = "Any";
    }
    const since = input("date", prefs.since, "Modified from"),
      until = input("date", prefs.until, "Modified through");
    form.append(
      row(field("Automatic depth", depth), field("Size by", sizeOpt)),
      row(field("Show folders", folders), field("Show files", files)),
      field("File extensions", ext),
      row(field("Min. size (MB)", min), field("Max. size (MB)", max)),
      row(field("Modified from", since), field("Modified through", until)),
      row(field("Node size", n), field("Label size", l)),
      field("Color by", mode),
    );
    const swatches = el("div", "vf-swatches"),
      draftColors = { ...prefs.colors };
    function colors() {
      swatches.replaceChildren();
      const modeKey = mode.value,
        keys =
          modeKey === "type"
            ? Object.keys(palette)
            : [
                ...new Set([
                  "Unclassified",
                  ...shown.flatMap((x) => x.tags || []),
                ]),
              ];
      for (const key of keys) {
        const k = modeKey + "/" + key,
          c = input(
            "color",
            draftColors[k] ||
              (modeKey === "type"
                ? palette[key]
                : key === "Unclassified"
                  ? "#9babbf"
                  : tagColors[hash(key) % tagColors.length]),
            key + " color",
          );
        c.addEventListener("input", () => (draftColors[k] = c.value));
        swatches.append(field(key, c));
      }
    }
    mode.addEventListener("change", colors);
    colors();
    form.append(swatches);
    const apply = btn("Apply controls", () => {}, "check");
    apply.type = "submit";
    apply.classList.add("vf-accent");
    form.append(apply);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!folders.checked && !files.checked) {
        ctx.toast?.("Select folders, files, or both.");
        return;
      }
      if (
        (min.value && max.value && +min.value > +max.value) ||
        (since.value && until.value && since.value > until.value)
      ) {
        ctx.toast?.("The upper bound must follow the lower bound.");
        return;
      }
      prefs = {
        ...prefs,
        depth: +depth.value,
        mode: mode.value,
        size: sizeOpt.value,
        folders: folders.checked,
        files: files.checked,
        ext: ext.value,
        min: min.value,
        max: max.value,
        since: since.value,
        until: until.value,
        nodes: +n.value,
        labels: +l.value,
        colors: draftColors,
      };
      needFit = true;
      closePanel();
      rebuild();
    });
    panel.append(form);
  }
  function savePanel() {
    const form = el("form", "vf-save-form"),
      name = input("text", "", "View name");
    name.placeholder = "Name this view";
    name.maxLength = 70;
    name.required = true;
    const save = btn("Save", () => {}, "save");
    save.type = "submit";
    form.append(name, save);
    async function store(next) {
      await ctx.api("settings", { key: "fileos.graph.views.v1", value: next });
      views = next;
      if (active && panelKind === "saved") openPanel("saved", true);
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = name.value.trim();
      if (!title) return;
      if (views.some((v) => v.title.toLowerCase() === title.toLowerCase())) {
        ctx.toast?.("A view already has that name.");
        return;
      }
      const s = {
        title,
        prefs: { ...prefs },
        focus,
        folded: [...folded],
        expanded: [...expanded],
        pages: [...pages],
        camera: { ...scale },
        search: query.value,
      };
      try {
        await store([...views, s]);
        ctx.toast?.("Graph view saved.");
      } catch (e) {
        report(ctx, e);
      }
    });
    panel.append(form);
    if (!views.length) {
      panel.append(
        el(
          "p",
          "vf-subtle",
          "Save the current focus, layout, filters and zoom.",
        ),
      );
      return;
    }
    for (const v of views) {
      const row = el("div", "vf-saved-row"),
        load = btn(
          v.title,
          () => {
            prefs = { ...defaultGraph, ...v.prefs };
            focus = v.focus || null;
            folded.clear();
            expanded.clear();
            pages.clear();
            for (const p of v.folded || []) folded.add(p);
            for (const p of v.expanded || []) expanded.add(p);
            for (const [p, n] of v.pages || []) pages.set(p, n);
            lastSavedCamera = v.camera;
            needFit = true;
            query.value = v.search || "";
            search = query.value.toLowerCase();
            updateToolbar();
            closePanel();
            rebuild();
          },
          "save",
        );
      row.append(
        load,
        btn(
          "Remove saved view " + v.title,
          async () => {
            try {
              await store(views.filter((x) => x !== v));
            } catch (e) {
              report(ctx, e);
            }
          },
          "close",
          true,
        ),
      );
      panel.append(row);
    }
  }
  function nodePanel() {
    const label = el(
      "p",
      "vf-subtle",
      "Select a node to inspect it. Folder arrows expand or collapse branches.",
    );
    panel.append(label);
    for (const n of shown.filter((x) => !search || matches(x))) {
      const row = el("div", "vf-node-row"),
        pick = btn(
          n.name,
          () => {
            if (n.more) more(n);
            else {
              reveal(n);
              if (n.synthetic) {
                closePanel();
                showMenu(n, dimensions.w / 2, dimensions.h / 2);
              }
            }
          },
          n.more ? "more" : n.drive ? "drive" : isBranch(n) ? "folder" : "file",
        );
      pick.title = n.path;
      row.append(pick);
      if (n.driveMeta || n.synthetic || indexStatus(n))
        row.append(
          el(
            "small",
            "vf-context-label",
            n.driveMeta ? driveState(n) : n.synthetic ? "Path ancestor" : indexStatus(n),
          ),
        );
      if (expandable(n))
        row.append(
          btn(
            isOpen(n) ? "Collapse " + n.name : "Expand " + n.name,
            () => toggle(n),
            isOpen(n) ? "down" : "right",
            true,
          ),
        );
      panel.append(row);
    }
  }
  const observer = new ResizeObserver(() => {
    const r = area.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const old = dimensions;
    dimensions = { w: r.width, h: r.height };
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    graph.width = Math.round(r.width * ratio);
    graph.height = Math.round(r.height * ratio);
    if (old.w <= 1) {
      if (snapshot) fit();
    } else {
      scale.x += (r.width - old.w) / 2;
      scale.y += (r.height - old.h) / 2;
    }
    schedule();
  });
  observer.observe(area);
  const escape = (e) => {
    if (e.key === "Escape") {
      stopMenu();
      closePanel();
    }
  };
  pane.addEventListener("keydown", escape);
  ctx
    .api("settings", { key: "fileos.graph.views.v1" })
    .then((v) => {
      if (Array.isArray(v)) {
        views = v;
        if (active && panelKind === "saved") openPanel("saved", true);
      }
    })
    .catch((e) => report(ctx, e));
  const previous = ctx.state?.graphWorkspace;
  if (previous) {
    prefs = { ...defaultGraph, ...previous.prefs };
    focus = previous.focus;
    lastSavedCamera = previous.camera;
    for (const p of previous.expanded) expanded.add(p);
    for (const p of previous.folded) folded.add(p);
    for (const [p, n] of previous.pages) pages.set(p, n);
    query.value = previous.search;
    search = query.value.trim().toLowerCase();
    legendVisible = previous.legend;
  }
  updateToolbar();
  rebuild();
  return () => {
    active = false;
    version++;
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
    if (document.fullscreenElement === pane)
      document.exitFullscreen().catch(() => {});
    if (ctx.state)
      ctx.state.graphWorkspace = {
        prefs,
        focus,
        camera: { ...scale },
        expanded: [...expanded],
        folded: [...folded],
        pages: [...pages],
        search: query.value,
        legend: legendVisible,
      };
    stateCache.clear();
    pane.remove();
  };
}

export function mountStorage(container, ctx) {
  const { pane, toolbar, area, footer } = makeShell(container, "vf-storage");
  let active = true,
    revision = 0,
    scope = ctx.folder || null,
    group = "folder",
    records = [],
    total = 0,
    bytes = 0,
    sizesKnown = true,
    other = 0,
    limit = 100,
    history = [],
    selected = null,
    loading = false,
    loadError = "";
  const back = btn(
    "Back one level",
    () => {
      if (history.length) {
        const s = history.pop();
        scope = s.scope;
        group = s.group;
        limit = s.limit;
        selected = null;
        load();
      }
    },
    "back",
    true,
  );
  const place = el("span", "vf-place"),
    by = select(
      [
        ["folder", "Folder contents"],
        ["type", "File type"],
        ["drive", "Indexed drive usage"],
      ],
      group,
      "Group storage by",
    );
  by.addEventListener("change", () => {
    history.push({ scope, group, limit });
    group = by.value;
    limit = 100;
    selected = null;
    load();
  });
  toolbar.append(back, place, by);
  const map = el("div", "vf-tiles");
  area.append(map);
  const summary = el("span", ""),
    detail = el("span", "vf-foot-right");
  footer.append(summary, detail);
  const d3 = globalThis.d3;
  if (!d3) {
    empty(
      area,
      "Storage layout unavailable",
      "Reopen FileOS or reinstall the application.",
    );
    return () => pane.remove();
  }
  function go(p) {
    history.push({ scope, group, limit });
    scope = p;
    group = "folder";
    limit = 100;
    selected = null;
    load();
  }
  function tileColor(n, idx) {
    if (n.remainder) return "#3d3c4c";
    const shades = [
      "#65578d",
      "#456c7b",
      "#4a6e66",
      "#806479",
      "#666d91",
      "#7d6c54",
      "#665e78",
      "#4d6971",
      "#705d66",
      "#535e7c",
      "#67715b",
      "#71638a",
    ];
    if (group === "type") return shades[hash(n.name) % shades.length];
    return shades[idx % shades.length];
  }
  function paint() {
    if (!active) return;
    map.replaceChildren();
    area.querySelector(".vf-empty")?.remove();
    back.disabled = !history.length;
    by.value = group;
    place.textContent =
      group === "drive"
        ? "All indexed drives"
        : scope || "All indexed locations";
    place.title = place.textContent;
    summary.textContent = loading
      ? "Loading storage…"
      : loadError
        ? "Could not load storage"
        : (sizesKnown || bytes > 0 ? size(bytes) + " indexed" : "Unknown size") +
          " · " +
          total.toLocaleString() +
          (group === "type"
            ? " file types"
            : group === "drive"
              ? " drives"
              : " items");
    if (loading) return;
    if (loadError) {
      empty(area, "Storage could not load", loadError, "Retry", load);
      return;
    }
    const totalItems = records.filter((r) => r.size > 0);
    if (other > 0)
      totalItems.push({
        name: "Remaining items",
        size: other,
        remainder: true,
      });
    if (!totalItems.length) {
      if (!ctx.roots?.length)
        empty(
          area,
          "Choose a location to map",
          "Index a folder to compare the space used by its contents.",
          "Index a folder",
          ctx.index,
        );
      else
        empty(
          area,
          "No indexed bytes here",
          !sizesKnown
            ? "Some items have an unknown size. Open File explorer to see their indexing status."
            : total
            ? "The entries in this location have zero recorded size."
            : "This location has no indexed files.",
        );
      return;
    }
    const w = map.clientWidth,
      h = map.clientHeight;
    if (!w || !h) return;
    const root = d3
      .hierarchy({ children: totalItems })
      .sum((x) => x.size || 0)
      .sort((a, b) => b.value - a.value);
    d3
      .treemap()
      .tile(d3.treemapSquarify.ratio(1.4))
      .size([w, h])
      .paddingInner(3)
      .round(true)(root);
    for (const [idx, leaf] of root.leaves().entries()) {
      const item = leaf.data,
        tw = leaf.x1 - leaf.x0,
        th = leaf.y1 - leaf.y0;
      if (tw <= 0 || th <= 0) continue;
      const tile = el("button", "vf-tile");
      tile.type = "button";
      tile.style.left = leaf.x0 + "px";
      tile.style.top = leaf.y0 + "px";
      tile.style.width = tw + "px";
      tile.style.height = th + "px";
      tile.style.setProperty("--tile-color", tileColor(item, idx));
      const part = bytes
        ? ((item.size / bytes) * 100).toLocaleString(undefined, {
            maximumFractionDigits: 1,
          }) + "%"
        : "0%";
      const amount = indexedSize(item);
      tile.title =
        (item.path || item.name) + "\n" + amount + " · " + part;
      tile.setAttribute(
        "aria-label",
        item.name + ", " + amount + ", " + part,
      );
      const roomy = tw > 115 && th > 64,
        snug = tw > 48 && th > 24;
      if (roomy) {
        tile.append(
          icon(
            item.remainder
              ? "more"
              : group === "drive"
                ? "drive"
                : group === "type"
                  ? "layers"
                  : item.kind === "folder"
                    ? "folder"
                    : "file",
          ),
        );
      }
      if (snug) {
        tile.append(el("strong", "", item.name));
        if (tw > 70 && th > 40)
          tile.append(
            el("span", "", amount + (tw > 135 ? " · " + part : "")),
          );
      }
      if (item === selected) tile.classList.add("chosen");
      function describe() {
        detail.textContent = item.name + " · " + amount + " · " + part;
      }
      tile.addEventListener("mouseenter", describe);
      tile.addEventListener("focus", describe);
      tile.addEventListener("click", () => {
        if (item.remainder) {
          loadNext();
          return;
        }
        if (group === "drive") {
          const drive = clean(item.path || item.name),
            roots = rootList(ctx.roots || []).filter(
              (r) => clean(driveOf(r.path)) === drive,
            );
          if (roots.length === 1) {
            go(roots[0].path);
            return;
          }
          if (roots.length > 1) {
            history.push({ scope, group, limit });
            scope = item.path || item.name;
            group = "folder";
            limit = 100;
            selected = null;
            load();
            return;
          }
        }
        if (group === "folder") {
          if (item.path) ctx.select?.(item.path);
          if (item.kind === "folder") {
            go(item.path);
            return;
          }
        }
        selected = item;
        for (const t of map.children) t.classList.remove("chosen");
        tile.classList.add("chosen");
        describe();
      });
      if (!item.remainder && group === "folder" && item.kind === "file" && canOpenEntry(item))
        tile.addEventListener("dblclick", () => ctx.open?.(item.path));
      map.append(tile);
    }
  }
  function loadNext() {
    if (limit < 500) {
      limit = Math.min(500, limit + 100);
      load();
    } else
      ctx.toast?.(
        "This map shows the 500 largest entries. Use File explorer to browse the remaining entries.",
      );
  }
  async function load() {
    const token = ++revision;
    loading = true;
    loadError = "";
    detail.textContent = "";
    paint();
    try {
      let result;
      const roots = rootList(ctx.roots || []);
      // A drive can contain several independently indexed roots even when its root was never scanned.
      if (
        group === "folder" &&
        scope &&
        clean(scope) === clean(driveOf(scope)) &&
        !roots.some((r) => clean(r.path) === clean(scope))
      ) {
        const all = await ctx.api("storage", { group: "folder", limit: 500 });
        let driveRoots = all.items.filter(
          (n) => clean(driveOf(n.path)) === clean(scope),
        );
        for (let off = 500; off < all.total; off += 500) {
          const next = await ctx.api("storage", {
            group: "folder",
            offset: off,
            limit: 500,
          });
          if (!active || token !== revision) return;
          driveRoots.push(
            ...next.items.filter(
              (n) => clean(driveOf(n.path)) === clean(scope),
            ),
          );
        }
        driveRoots.sort((a, b) => b.size - a.size);
        result = {
          items: driveRoots.slice(0, limit),
          total: driveRoots.length,
          sizeKnown: driveRoots.every((n) => n.size_known !== 0),
          otherBytes: driveRoots.slice(limit).reduce((s, n) => s + n.size, 0),
        };
      } else
        result = await ctx.api("storage", {
          group,
          ...(scope && group !== "drive" ? { path: scope } : {}),
          limit,
        });
      if (!active || token !== revision) return;
      records = result.items || [];
      sizesKnown = result.sizeKnown ?? records.every((n) => n.size_known !== 0);
      total = result.total ?? records.length;
      other = result.otherBytes || 0;
      bytes = records.reduce((s, r) => s + (Number(r.size) || 0), other);
      detail.textContent =
        group === "folder"
          ? "Select a folder to drill down"
          : group === "drive"
            ? "Select a drive to explore indexed locations"
            : "Select a region to inspect its share";
    } catch (e) {
      if (active && token === revision) loadError = e.message || String(e);
    } finally {
      if (active && token === revision) {
        loading = false;
        paint();
      }
    }
  }
  const observer = new ResizeObserver(paint);
  observer.observe(map);
  load();
  return () => {
    active = false;
    revision++;
    observer.disconnect();
    pane.remove();
  };
}

export function mountTree(container, ctx) {
  const { pane, toolbar, area, footer } = makeShell(container, "vf-tree"),
    tree = el("div", "vf-tree-scroll");
  let active = true,
    epoch = 0,
    picked = ctx.selected,
    tabPath = null;
  const branches = new Map(),
    open = new Set(),
    pageSize = 70,
    items = rootList(ctx.roots || []);
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Indexed file hierarchy");
  area.append(tree);
  const title = el("span", "vf-place", ctx.folder || "Indexed locations");
  title.title = title.textContent;
  const collapse = btn(
    "Collapse all",
    () => {
      open.clear();
      render();
    },
    "branch",
  );
  toolbar.append(icon("branch"), title, collapse);
  const count = el("span", ""),
    hint = el("span", "vf-foot-right", "Arrow keys navigate · Enter opens");
  footer.append(count, hint);
  let roots = ctx.folder
    ? [{ path: ctx.folder, name: basename(ctx.folder), kind: "folder" }]
    : items.map((r) => ({ ...r, name: basename(r.path), kind: "folder" }));
  function pick(n) {
    picked = n.path;
    ctx.select?.(n.path);
    for (const r of tree.querySelectorAll("[role=treeitem]"))
      r.setAttribute(
        "aria-selected",
        String(clean(r.dataset.path) === clean(picked)),
      );
  }
  function activate(n) {
    if (n.kind === "folder") ctx.navigate?.(n.path);
    else if (!canOpenEntry(n)) pick(n);
    else ctx.open?.(n.path);
  }
  async function request(n, append = false) {
    const key = clean(n.path),
      previous = branches.get(key);
    if (previous?.busy || (!append && previous && !previous.error)) return;
    const slot = previous || { items: [], total: 0, busy: false, error: "" };
    slot.busy = true;
    slot.error = "";
    branches.set(key, slot);
    const token = epoch;
    try {
      const data = await ctx.api("list", {
        parent: n.path,
        offset: append ? slot.items.length : 0,
        limit: pageSize,
        sort: "name",
      });
      if (!active || token !== epoch) return;
      if (data.folderState) n.scan_state = data.folderState;
      slot.items = append ? [...slot.items, ...data.items] : data.items;
      slot.total = data.total;
    } catch (e) {
      slot.error = e.message || String(e);
    } finally {
      slot.busy = false;
      if (active && token === epoch) render();
    }
  }
  function toggle(n, focus = false) {
    const k = clean(n.path);
    tabPath = n.path;
    if (open.has(k)) open.delete(k);
    else {
      open.add(k);
      request(n);
    }
    render();
    if (focus) focusRow(n.path);
  }
  function focusRow(path) {
    const r = [...tree.querySelectorAll("[role=treeitem]")].find(
      (x) => clean(x.dataset.path) === clean(path),
    );
    if (r) {
      r.focus();
      r.scrollIntoView({ block: "nearest" });
    }
  }
  function render() {
    if (!active) return;
    const activeRow =
      document.activeElement?.closest?.(".vf-tree-row")?.dataset.path;
    tree.replaceChildren();
    area.querySelector(".vf-empty")?.remove();
    if (!roots.length) {
      count.textContent = "0 locations";
      empty(
        area,
        "No folders indexed",
        "Choose a folder to browse its hierarchy.",
        "Index a folder",
        ctx.index,
      );
      return;
    }
    let visible = 0;
    function append(n, level) {
      const key = clean(n.path),
        row = el("div", "vf-tree-row"),
        folder = n.kind === "folder",
        expandable = canBrowseChildren(n),
        opened = expandable && open.has(key);
      row.setAttribute("role", "treeitem");
      row.dataset.path = n.path;
      row.tabIndex = tabPath
        ? clean(tabPath) === key
          ? 0
          : -1
        : visible === 0
          ? 0
          : -1;
      row.style.setProperty("--level", Math.min(level, 22));
      row.setAttribute("aria-level", String(level + 1));
      row.setAttribute("aria-selected", String(clean(picked) === key));
      if (expandable) row.setAttribute("aria-expanded", String(opened));
      const twist = expandable
        ? btn(
            (opened ? "Collapse " : "Expand ") + n.name,
            (e) => {
              e.stopPropagation();
              toggle(n, true);
            },
            opened ? "down" : "right",
            true,
          )
        : el("span", "vf-twist-space");
      if (expandable) twist.tabIndex = -1;
      const sym = el("span", "vf-tree-icon");
      sym.style.color = palette[kindOf(n)];
      sym.append(icon(folder ? "folder" : "file"));
      const name = el("span", "vf-tree-name", [n.name, indexStatus(n)].filter(Boolean).join(" · ")),
        meta = el(
          "span",
          "vf-tree-size",
          n.size_known === 0 || n.scan_state === "excluded" || n.scan_state === "unreadable"
            ? "Unknown"
            : entrySize(n) != null ? size(entrySize(n)) : "",
        );
      row.title = n.path;
      row.append(twist, sym, name, meta);
      tree.append(row);
      visible++;
      row.addEventListener("click", () => {
        tabPath = n.path;
        for (const other of tree.querySelectorAll(".vf-tree-row"))
          other.tabIndex = other === row ? 0 : -1;
        row.focus();
        pick(n);
      });
      row.addEventListener("dblclick", () => activate(n));
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        pick(n);
      });
      row.addEventListener("keydown", (e) => {
        if (e.target !== row) return;
        const all = [...tree.querySelectorAll("[role=treeitem]")],
          index = all.indexOf(row);
        let next = null;
        if (e.key === "ArrowDown") next = all[index + 1];
        else if (e.key === "ArrowUp") next = all[index - 1];
        else if (e.key === "Home") next = all[0];
        else if (e.key === "End") next = all.at(-1);
        else if (e.key === "ArrowRight") {
          if (expandable && !opened) toggle(n, true);
          else if (
            folder &&
            all[index + 1]?.getAttribute("aria-level") == String(level + 2)
          )
            next = all[index + 1];
        } else if (e.key === "ArrowLeft") {
          if (folder && opened) toggle(n, true);
          else
            next = all
              .slice(0, index)
              .reverse()
              .find((r) => Number(r.getAttribute("aria-level")) < level + 1);
        } else if (e.key === "Enter") activate(n);
        else if (e.key === " ") {
          pick(n);
        } else return;
        e.preventDefault();
        if (next) {
          tabPath = next.dataset.path;
          row.tabIndex = -1;
          next.tabIndex = 0;
          next.focus();
        }
      });
      if (!folder || !opened) return;
      const slot = branches.get(key);
      if (slot) for (const child of slot.items) append(child, level + 1);
      if (
        !slot ||
        slot.busy ||
        slot.error ||
        slot.items.length < slot.total ||
        !slot.items.length
      ) {
        const tail = el("div", "vf-tree-tail");
        tail.style.setProperty("--level", Math.min(level + 1, 22));
        if (!slot || slot.busy) tail.textContent = "Loading…";
        else if (slot.error) {
          tail.append(
            el("span", "", slot.error),
            btn("Retry", () => request(n), "right"),
          );
        } else if (slot.items.length < slot.total)
          tail.append(
            btn(
              "Show more (" +
                (slot.total - slot.items.length).toLocaleString() +
                ")",
              () => {
                request(n, true);
                render();
              },
              "more",
            ),
          );
        else if (n.scan_state === "unreadable") tail.textContent = "Folder contents are unreadable";
        else if (n.scan_state === "partial") tail.textContent = "Folder contents are partially indexed";
        else tail.textContent = "No indexed children";
        tree.append(tail);
      }
    }
    for (const n of roots) append(n, 0);
    count.textContent =
      visible.toLocaleString() +
      " visible " +
      (visible === 1 ? "entry" : "entries");
    if (activeRow && tree.querySelector(":focus") == null) focusRow(activeRow);
  }
  if (roots.length === 1) {
    open.add(clean(roots[0].path));
    request(roots[0]);
  }
  render();
  return () => {
    active = false;
    epoch++;
    branches.clear();
    pane.remove();
  };
}
