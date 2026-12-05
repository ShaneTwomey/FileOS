import { h, ic, bytes, fmtDate, fileIcon, base, entrySize, indexStatus, canOpenEntry, canBrowseChildren } from "./shared.js";
const pair = (label, value) =>
  '<div class="inspect-pair"><span>' +
  h(label) +
  "</span><b>" +
  h(value) +
  "</b></div>";
const action = (id, icon, label) =>
  '<button data-ia="' + id + '">' + ic(icon) + h(label) + "</button>";
function header(label = "Inspector") {
  return (
    '<header><span class="flex">' +
    ic("panel-right") +
    h(label) +
    '</span><button class="icon-only" title="Hide inspector" data-ia="hide">' +
    ic("panel-right-close") +
    "</button></header>"
  );
}
export function showDevice(box, ctx) {
  const ds = ctx.drives;
  const total = ds.reduce((n, d) => n + d.total, 0),
    free = ds.reduce((n, d) => n + d.free, 0),
    pct = total ? Math.round((100 * (total - free)) / total) : 0;
  box.innerHTML =
    header() +
    '<div class="inspect-body"><div class="device-card"><span class="emblem">' +
    ic("monitor") +
    "</span><div><h2>This computer</h2><p>" +
    h(ctx.device.name) +
    '</p></div></div><div class="inspect-section"><h3>Physical storage</h3><div class="capacity-ring" role="img" aria-label="' +
    pct +
    ' percent used" style="--pct:' +
    pct +
    '%"><div><strong>' +
    pct +
    "%</strong><span>used</span></div></div>" +
    pair("Used", bytes(total - free)) +
    pair("Available", bytes(free)) +
    pair("Capacity", bytes(total)) +
    '</div><div class="inspect-section"><h3>Device</h3>' +
    pair("Operating system", ctx.device.platform) +
    pair("Memory", bytes(ctx.device.ram)) +
    pair("Local drives", ds.length) +
    '</div><div class="inspect-section"><h3>Item details</h3><p class="inspector-help">Select a file or folder to see its metadata, tags and relationships.</p></div></div>';
  box.querySelector("[data-ia=hide]").onclick = ctx.hide;
}
export async function showEntry(box, path, ctx) {
  const item = await ctx.api("detail", { path });
  if (!ctx.current(path)) return;
  const canOpen = canOpenEntry(item);
  const countsKnown = item.enumerated === 1 && item.scan_state !== "partial";
  box.innerHTML =
    header() +
    '<div class="inspect-body"><div class="flex"><div class="file-hero">' +
    fileIcon(item) +
    '</div><span class="grow"></span><button data-ia="bookmark" aria-label="' +
    (item.bookmarked ? "Remove bookmark" : "Add bookmark") +
    '" title="' +
    (item.bookmarked ? "Remove bookmark" : "Add bookmark") +
    '" class="icon-only ' +
    (item.bookmarked ? "saved" : "") +
    '">' +
    ic("bookmark") +
    '</button></div><h2 class="inspect-name">' +
    h(item.name) +
    '</h2><p class="inspect-path">' +
    h(item.path) +
    "</p>" +
    (canOpen ? '<button data-ia="open" class="outline">' +
      ic("external-link") + (item.kind === "folder" ? "Open folder" : "Open file") + "</button>" : "") +
    '<div class="inspect-section"><h3>Properties</h3>' +
    pair(
      "Type",
      item.kind === "folder"
        ? "Folder"
        : item.ext
          ? item.ext.toUpperCase() + " file"
          : "File",
    ) +
    (indexStatus(item) ? pair("Indexing", indexStatus(item)) : "") +
    pair(item.kind === "folder" ? "Folder size" : "File size", bytes(entrySize(item))) +
    (item.size_known === 0 && item.total_size > 0
      ? pair("Indexed bytes", bytes(item.total_size))
      : "") +
    (item.kind === "folder"
      ? pair("Direct files", countsKnown ? item.child_files : "Unknown") +
        pair("Direct folders", countsKnown ? item.child_folders : "Unknown")
      : "") +
    pair("Created", fmtDate(item.created)) +
    pair("Modified", fmtDate(item.modified)) +
    pair("Parent", item.parent || "Drive root") +
    '</div><div class="inspect-section"><div class="card-head"><h3>Organization</h3><button class="icon-only" data-ia="edit" title="Edit tags, collections and notes">' +
    ic("pencil") +
    "</button></div><div>" +
    (item.tags.length
      ? item.tags
          .map((t) => '<span class="tag-pill">' + h(t) + "</span>")
          .join("")
      : '<span class="caption">No tags</span>') +
    "</div>" +
    pair("Collections", item.collections.join(", ") || "None") +
    (item.note
      ? '<p class="inspector-help note">' + h(item.note) + "</p>"
      : "") +
    '</div><div class="inspect-section"><div class="card-head"><h3>Relationships</h3><button class="icon-only" data-ia="relate" title="Link a related item">' +
    ic("plus") +
    '</button></div><div class="inspect-actions">' +
    (item.links.length
      ? item.links
          .map(
            (p) =>
              '<div class="flex"><button data-linked="' +
              h(p) +
              '" title="' +
              h(p) +
              '">' +
              ic("link-2") +
              h(base(p)) +
              '</button><button class="icon-only" data-unlink="' +
              h(p) +
              '" title="Remove relationship">' +
              ic("x") +
              "</button></div>",
          )
          .join("")
      : '<p class="caption">No linked items</p>') +
    '</div></div><div class="inspect-section inspect-actions">' +
    (item.kind === "file" && canOpen
      ? action("preview", "file-search", "Preview file")
      : "") +
    (canOpen ? action("containing", "folder-open", "Show in File Explorer") : "") +
    action("copy", "copy", "Copy path") +
    (canBrowseChildren(item)
      ? action("export", "download", "Export Markdown tree") +
        action("rescan", "refresh-cw", "Rescan folder")
      : "") +
    '</div><div id="preview-result"></div></div>';
  const refresh = () => ctx.refresh(path);
  const handlers = {
    hide: ctx.hide,
    open: () => ctx.open(path),
    containing: () => window.fileOS.open(path, true),
    copy: async () => {
      await window.fileOS.copy(path);
      ctx.toast("Path copied");
    },
    bookmark: async () => {
      await ctx.api("overlay", { path, bookmarked: !item.bookmarked });
      ctx.changed(path);
    },
    edit: () => editOverlay(item, ctx),
    relate: () => linkPicker(item, ctx),
    rescan: () => ctx.rescan(path),
    export: () => ctx.export("md", path),
    preview: async () => {
      const preview = await ctx.api("preview", { path });
      if (!ctx.current(path)) return;
      const result = box.querySelector("#preview-result");
      result.className = "inspect-section";
      result.innerHTML =
        "<h3>Preview</h3>" +
        (preview.type === "image"
          ? '<img class="preview-img" alt="File preview" src="' +
            h(preview.url) +
            '">'
          : preview.type === "text"
            ? '<pre class="preview-text">' + h(preview.text) + "</pre>"
            : '<p class="caption">' +
              h(preview.message || "Preview unavailable") +
              "</p>");
      result.scrollIntoView({ block: "nearest" });
    },
  };
  box
    .querySelectorAll("[data-ia]")
    .forEach(
      (b) => (b.onclick = () => ctx.run(() => handlers[b.dataset.ia]())),
    );
  box
    .querySelectorAll("[data-linked]")
    .forEach((b) => (b.onclick = () => ctx.select(b.dataset.linked)));
  box.querySelectorAll("[data-unlink]").forEach(
    (b) =>
      (b.onclick = () =>
        ctx.run(async () => {
          await ctx.api("link", {
            path,
            target: b.dataset.unlink,
            remove: true,
          });
          ctx.changed(path);
        })),
  );
}
function editOverlay(item, ctx) {
  ctx.run(async () => {
    const cols = await ctx.api("collections");
    const m = ctx.modal(
      "Edit organization",
      '<div class="form-grid"><label class="wide">Tags, separated by commas<input name="tags" value="' +
        h(item.tags.join(", ")) +
        '" placeholder="Research, Reference"></label><label class="wide">Collections, separated by commas<input name="collections" value="' +
        h(item.collections.join(", ")) +
        '" placeholder="Collection names"></label>' +
        (cols.length
          ? '<p class="wide">Available collections · ' +
            h(cols.join(", ")) +
            "</p>"
          : "") +
        '<label class="wide">Notes<textarea name="note" rows="5">' +
        h(item.note) +
        '</textarea></label></div><footer><button data-dismiss>Cancel</button><button class="primary" id="save-overlay">Save changes</button></footer>',
    );
    const split = (name) => [
      ...new Set(
        m
          .querySelector("[name=" + name + "]")
          .value.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    m.querySelector("#save-overlay").onclick = () =>
      ctx.run(async () => {
        await ctx.api("overlay", {
          path: item.path,
          tags: split("tags"),
          collections: split("collections"),
          note: m.querySelector("textarea").value,
        });
        m.close();
        ctx.toast("Organization saved");
        ctx.changed(item.path);
      });
  });
}
function linkPicker(item, ctx) {
  const m = ctx.modal(
    "Link a related item",
    '<label class="form-label">Search indexed paths<input id="link-search" autocomplete="off"></label><div class="lookup-results"></div>',
  );
  let serial = 0;
  const find = async () => {
    const id = ++serial;
    const { items } = await ctx.api("list", {
      query: m.querySelector("input").value,
      limit: 30,
    });
    if (id !== serial || !m.open) return;
    const r = m.querySelector(".lookup-results");
    r.innerHTML =
      items
        .filter((e) => e.path !== item.path && !item.links.includes(e.path))
        .map(
          (e) =>
            '<button data-target="' +
            h(e.path) +
            '">' +
            fileIcon(e) +
            h(e.path) +
            "</button>",
        )
        .join("") || "<p>No matching items</p>";
    r.querySelectorAll("button").forEach(
      (b) =>
        (b.onclick = () =>
          ctx.run(async () => {
            await ctx.api("link", {
              path: item.path,
              target: b.dataset.target,
            });
            m.close();
            ctx.toast("Relationship added");
            ctx.changed(item.path);
          })),
    );
  };
  m.querySelector("input").oninput = () => ctx.run(find);
  ctx.run(find);
}
