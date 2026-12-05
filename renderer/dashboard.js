import { h, ic, bytes, fmtDate, base, indexStatus, indexedSize } from "./shared.js";
const colors = [
  "#ab9ad7",
  "#84b7cd",
  "#89bfac",
  "#d2b486",
  "#a5acd6",
  "#b991a8",
];
const count = (n) => new Intl.NumberFormat().format(n);
const metric = (label, value, icon) =>
  '<div class="metric"><div class="metric-title">' +
  ic(icon) +
  label +
  "</div><strong>" +
  h(value) +
  "</strong></div>";
const statRow = (e, text) =>
  '<button class="audit-item" data-path="' +
  h(e.path) +
  '" title="' +
  h(e.path) +
  '"><span>' +
  h([e.name, indexStatus(e)].filter(Boolean).join(" · ")) +
  "</span><span>" +
  h(text) +
  "</span></button>";
function section(title, rows, empty) {
  return (
    '<section class="card audit-card"><h2>' +
    h(title) +
    "</h2>" +
    (rows || '<p class="empty">' + h(empty) + "</p>") +
    "</section>"
  );
}
export async function overview(box, ctx) {
  const d = await ctx.api("dashboard"),
    ds = ctx.drives,
    total = ds.reduce((n, r) => n + r.total, 0);
  const items = (rows, format) =>
    rows
      .slice(0, 5)
      .map((e) => statRow(e, format(e)))
      .join("");
  const bar = ds
    .map(
      (r, i) =>
        '<div style="width:' +
        (100 * r.total) / (total || 1) +
        "%;background:" +
        colors[i % colors.length] +
        '" title="' +
        h(r.name) +
        " · " +
        bytes(r.total) +
        '"></div>',
    )
    .join("");
  const drives = ds
    .map(
      (r, i) =>
        '<button class="drive-row" data-drive="' +
        h(r.path) +
        '"><strong class="flex"><i style="background:' +
        colors[i % colors.length] +
        '"></i>Drive ' +
        h(r.name) +
        "</strong><span>" +
        bytes(r.total - r.free) +
        " used</span><span>" +
        bytes(r.total) +
        " total</span></button>",
    )
    .join("");
  const welcome =
    '<section class="card welcome"><div class="emblem">' +
    ic("folder-tree") +
    '</div><div><h3>Choose your first location</h3><p>Index a folder to explore its files, graph and storage map.</p></div><button class="outline" id="overview-add">Choose folder ' +
    ic("arrow-right") +
    "</button></section>";
  const dist = d.byType
    .slice(0, 7)
    .map(
      (t, i) =>
        '<div class="type-row"><span><i class="dot" style="background:' +
        colors[i % colors.length] +
        '"></i> ' +
        h(t.name || "No extension") +
        "</span><span>" +
        count(t.count) +
        "</span><span>" +
        indexedSize(t) +
        "</span></div>",
    )
    .join("");
  box.innerHTML =
    '<div class="card kpis">' +
    metric("Indexed files", count(d.files), "files") +
    metric("Indexed folders", count(d.folders), "folders") +
    metric("Indexed storage", bytes(d.bytes), "database") +
    '</div><section class="card card-pad capacity"><div class="card-head"><div><h2>Drive capacity</h2><p class="caption">' +
    ds.length +
    " local drive" +
    (ds.length === 1 ? "" : "s") +
    " · " +
    bytes(total) +
    ' combined</p></div><button id="all-drives">All drives ' +
    ic("arrow-up-right") +
    '</button></div><div class="drivebar" aria-label="Capacity by drive">' +
    bar +
    "</div>" +
    drives +
    "</section>" +
    (!ctx.roots.length ? welcome : "") +
    '<div class="audit-grid">' +
    section(
      "File types",
      dist,
      "File counts and sizes appear after indexing.",
    ) +
    section(
      "Largest directories by indexed size",
      items(d.largestFolders, (e) => bytes(e.total_size)),
      "Index a location to compare folder sizes.",
    ) +
    section(
      "Largest files",
      items(d.largestFiles, (e) => bytes(e.size)),
      "No indexed files yet.",
    ) +
    section(
      "Recently modified",
      items(d.recent, (e) => fmtDate(e.modified).split(",")[0]),
      "No indexed files yet.",
    ) +
    section(
      "Empty folders (" + count(d.emptyCount) + ")",
      items(d.empty, () => ""),
      "No empty indexed folders.",
    ) +
    section(
      "Potential duplicates",
      '<div class="audit-detail"><b>' +
        count(d.potentialFiles) +
        "</b><span> files in " +
        count(d.potentialGroups) +
        ' equal-size groups</span></div><button id="check-dupes">Review duplicates ' +
        ic("arrow-right") +
        "</button>",
      "",
    ) +
    section(
      "Recently created",
      items(d.recentCreated, (e) =>
        new Date(e.created * 1000).toLocaleDateString(),
      ),
      "No indexed files yet.",
    ) +
    section(
      "Indexed storage by drive",
      d.byDrive
        .map(
          (e) =>
            '<div class="type-row"><span>' +
            h(e.name) +
            "</span><span>" +
            count(e.count) +
            " files</span><span>" +
            indexedSize(e) +
            "</span></div>",
        )
        .join(""),
      "No indexed locations yet.",
    ) +
    "</div>";
  if (!ctx.roots.length) box.querySelector(".audit-grid")?.remove();
  box.querySelector("#all-drives").onclick = () => ctx.view("drives");
  box
    .querySelector("#check-dupes")
    ?.addEventListener("click", () => ctx.view("duplicates"));
  box.querySelector("#overview-add")?.addEventListener("click", ctx.index);
  box
    .querySelectorAll("[data-drive]")
    .forEach((b) => (b.onclick = () => ctx.view("drives", b.dataset.drive)));
  box
    .querySelectorAll("[data-path]")
    .forEach((b) => (b.onclick = () => ctx.select(b.dataset.path)));
}
export function allDrives(box, ctx) {
  box.innerHTML =
    '<div class="section-stack">' +
    ctx.drives
      .map(
        (d, i) =>
          '<section class="card card-pad big-drive" data-drive="' +
          h(d.path) +
          '">' +
          ic("hard-drive") +
          "<div><h2>" +
          h(d.path) +
          '</h2><p class="caption">' +
          (d.type === "fixed" ? "Fixed drive" : "Removable drive") +
          '</p><div class="meter"><span style="width:' +
          (d.total ? (100 * (d.total - d.free)) / d.total : 0) +
          "%;background:" +
          colors[i % colors.length] +
          '"></span></div><small>' +
          bytes(d.free) +
          " free of " +
          bytes(d.total) +
          '</small></div><button class="outline" data-scan="' +
          h(d.path) +
          '">' +
          ic("scan-line") +
          "Index drive</button></section>",
      )
      .join("") +
    '</div><section class="card card-pad locations"><h2>Indexed locations</h2>' +
    (!ctx.roots.length
      ? '<p class="empty">Select a folder to index part of a drive.</p>'
      : ctx.roots
          .map(
            (r) =>
              '<button data-path="' +
              h(r.path) +
              '" class="audit-item">' +
              ic("folder") +
              '<span class="grow">' +
              h(r.path) +
              "</span>" +
              ic("chevron-right") +
              "</button>",
          )
          .join("")) +
    '<button class="outline" id="drive-add">' +
    ic("folder-plus") +
    "Choose folder</button></section>";
  box
    .querySelectorAll("[data-scan]")
    .forEach((b) => (b.onclick = () => ctx.rescan(b.dataset.scan)));
  box
    .querySelectorAll("[data-path]")
    .forEach((b) => (b.onclick = () => ctx.navigate(b.dataset.path)));
  box.querySelector("#drive-add").onclick = ctx.index;
  if (ctx.folder) {
    const focus = [...box.querySelectorAll("[data-drive]")].find(
      (r) => r.dataset.drive === ctx.folder,
    );
    focus?.classList.add("drive-focused");
  }
}
export async function settingsPage(box, ctx) {
  const exclusions = await ctx.api("exclusions");
  box.innerHTML =
    '<div class="section-stack"><section class="card card-pad"><h2>Indexing</h2><div class="setting-row"><div><h3>Indexed locations</h3><p>Select another local folder or drive.</p></div><button id="settings-add" class="outline">' +
    ic("folder-plus") +
    "Choose folder</button></div>" +
    ctx.roots
      .map(
        (r) =>
          '<div class="setting-row"><div class="mono">' +
          h(r.path) +
          '</div><button data-rescan="' +
          h(r.path) +
          '">' +
          ic("refresh-cw") +
          "Rescan</button></div>",
      )
      .join("") +
    '</section><section class="card card-pad"><h2>Excluded files and folders</h2><p class="caption">FileOS skips sensitive system locations, credential stores, browser profiles and its own profile by default. To exclude other files or folder trees, enter one full local path per line.</p><textarea aria-label="Excluded files and folders" id="exclude-input" rows="4">' +
    h(exclusions.join("\n")) +
    '</textarea><button class="outline" id="save-excludes">' +
    ic("save") +
    'Save exclusions</button></section><section class="card card-pad"><h2>Local database</h2><p class="inspect-path">' +
    h(ctx.device.profile) +
    '\\inventory.sqlite3</p><p class="caption">FileOS stores metadata, collections, notes and graph settings here. Folder changes are monitored while FileOS is running.</p></section><section class="card card-pad"><h2>Keyboard shortcuts</h2>' +
    [
      ["Search files", "Ctrl + K"],
      ["Index folder", "Ctrl + O"],
      ["New tab", "Ctrl + T"],
      ["Close tab", "Ctrl + W"],
      ["Back / forward", "Alt + ← / →"],
      ["Toggle inspector", "Ctrl + I"],
      ["Refresh view", "F5"],
    ]
      .map(
        ([k, v]) =>
          '<div class="inspect-pair"><span>' +
          k +
          "</span><kbd>" +
          v +
          "</kbd></div>",
      )
      .join("") +
    "</section></div>";
  box.querySelector("#settings-add").onclick = ctx.index;
  box
    .querySelectorAll("[data-rescan]")
    .forEach((b) => (b.onclick = () => ctx.rescan(b.dataset.rescan)));
  box.querySelector("#save-excludes").onclick = () =>
    ctx.run(async () => {
      const values = box
        .querySelector("textarea")
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      await ctx.api("exclusions", { values });
      ctx.toast("Exclusions saved");
    });
}
