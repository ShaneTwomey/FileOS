import { h, ic, bytes, fmtDate, base, fileIcon, entrySize, indexStatus, canOpenEntry } from "./shared.js";

const pageSize = 75;
const asPath = (entry) => (typeof entry === "string" ? entry : entry.path);
const number = (value) => Number(value || 0).toLocaleString();
const attr = (value) => h(String(value ?? ""));
function displayType(entry) {
  const type = entry.kind === "folder" ? "Folder" : (entry.ext || "").toUpperCase() || "File";
  return [type, indexStatus(entry)].filter(Boolean).join(" · ");
}

function action(name, label, icon, cls = "outline", compact = false) {
  return (
    '<button type="button" class="' +
    cls +
    '" data-act="' +
    name +
    '" title="' +
    attr(label) +
    '" aria-label="' +
    attr(label) +
    '">' +
    (icon ? ic(icon) : "") +
    (compact ? "" : h(label)) +
    "</button>"
  );
}
function option(value, label, selected) {
  return (
    '<option value="' +
    attr(value) +
    '"' +
    (value === selected ? " selected" : "") +
    ">" +
    h(label) +
    "</option>"
  );
}
function empty(title, detail, icon, extra = "") {
  return (
    '<div class="empty large card lib-empty">' +
    ic(icon) +
    "<h2>" +
    h(title) +
    "</h2><p>" +
    h(detail) +
    "</p>" +
    extra +
    "</div>"
  );
}
function pager(offset, total, limit = pageSize) {
  if (!total) return "";
  return (
    '<div class="pager"><span>' +
    number(offset + 1) +
    "–" +
    number(Math.min(total, offset + limit)) +
    " of " +
    number(total) +
    '</span><button data-act="prev" ' +
    (offset === 0 ? "disabled" : "") +
    ' aria-label="Previous page">' +
    ic("chevron-left") +
    'Previous</button><button data-act="next" ' +
    (offset + limit >= total ? "disabled" : "") +
    ' aria-label="Next page">Next' +
    ic("chevron-right") +
    "</button></div>"
  );
}
function fileData(entry) {
  return (
    ' data-path="' +
    attr(entry.path) +
    '" data-kind="' +
    attr(entry.kind) +
    '" data-can-open="' +
    canOpenEntry(entry) +
    '" data-file-entry tabindex="0"'
  );
}
function entryName(entry, pathDetails) {
  return (
    '<div class="row-name">' +
    fileIcon(entry) +
    '<span class="lib-entry-label"><span class="lib-name">' +
    h(entry.name || entry.path) +
    "</span>" +
    (pathDetails
      ? '<span class="path-detail" title="' +
        attr(entry.parent) +
        '">' +
        h(entry.parent || "") +
        "</span>"
      : "") +
    "</span></div>"
  );
}
function entryTable(items, details, selected, timeField = "modified") {
  return (
    '<div class="card lib-table-wrap"><table class="table lib-table"><thead><tr><th scope="col">Name</th>' +
    '<th scope="col">Type</th><th scope="col">Size</th><th scope="col">' +
    (timeField === "created" ? "Created" : "Modified") +
    "</th></tr></thead><tbody>" +
    items
      .map(
        (e) =>
          "<tr" +
          fileData(e) +
          (e.path === selected ? ' class="selected"' : "") +
          '><td title="' +
          attr(e.path) +
          '">' +
          entryName(e, details) +
          "</td><td>" +
          h(displayType(e)) +
          "</td><td>" +
          bytes(entrySize(e)) +
          "</td><td>" +
          h(fmtDate(e[timeField])) +
          "</td></tr>",
      )
      .join("") +
    "</tbody></table></div>"
  );
}
function entryGrid(items, selected) {
  return (
    '<div class="tiles">' +
    items
      .map(
        (e) =>
          '<button type="button"' +
          fileData(e) +
          ' class="tile' +
          (e.path === selected ? " selected" : "") +
          '" title="' +
          attr(e.path) +
          '">' +
          fileIcon(e) +
          "<strong>" +
          h(e.name || e.path) +
          "</strong><small>" +
          h(displayType(e)) +
          " · " +
          bytes(entrySize(e)) +
          "</small></button>",
      )
      .join("") +
    "</div>"
  );
}
function timeline(items, selected, timeField) {
  const buckets = new Map();
  for (const e of items) {
    const key = new Date(e[timeField] * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
    });
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(e);
  }
  return [...buckets]
    .map(
      ([day, group]) =>
        '<section class="lib-time-section"><h2 class="day">' +
        h(day) +
        " <small>" +
        number(group.length) +
        "</small></h2>" +
        entryTable(group, true, selected, timeField) +
        "</section>",
    )
    .join("");
}
const filterFields = [
  ["ext", "Extensions", "text", "pdf, docx"],
  ["tag", "Tag", "text", "Tag name"],
  ["directory", "Within directory", "text", "Full folder path"],
  ["drive", "Drive", "text", "C:\\"],
  ["minSize", "Minimum size in bytes", "number", "0"],
  ["maxSize", "Maximum size in bytes", "number", "Any size"],
  ["createdAfter", "Created on or after", "date", ""],
  ["createdBefore", "Created on or before", "date", ""],
  ["modifiedAfter", "Modified on or after", "date", ""],
  ["modifiedBefore", "Modified on or before", "date", ""],
];
function filtersForm(filters, explorer, fixedKind) {
  const fields = filterFields
    .map(
      ([key, label, type, placeholder]) =>
        "<label>" +
        h(label) +
        '<input name="' +
        key +
        '" type="' +
        type +
        '" value="' +
        attr(filters[key]) +
        '" placeholder="' +
        attr(placeholder) +
        '"' +
        (type === "number" ? ' min="0" step="1"' : "") +
        "></label>",
    )
    .join("");
  return (
    '<form class="card card-pad lib-filters"><div class="filter-grid">' +
    fields +
    (fixedKind
      ? ""
      : '<label>Item type<select name="kind">' +
        [
          ["", "Files and folders"],
          ["file", "Files"],
          ["folder", "Folders"],
        ]
          .map(([v, l]) => option(v, l, filters.kind || ""))
          .join("") +
        "</select></label>") +
    (explorer
      ? '<label class="lib-check"><input type="checkbox" name="recursive" ' +
        (filters.recursive ? "checked" : "") +
        ">Include subfolders</label>"
      : "") +
    '</div><div class="lib-filter-actions">' +
    action("clear", "Clear filters", "x", "subtle") +
    '<button class="primary" type="submit">Apply filters</button></div></form>'
  );
}

export async function mountLibrary(container, ctx) {
  const state = ctx.state;
  const page = ctx.page;
  const pane = document.createElement("section");
  pane.className = "lib-pane";
  container.replaceChildren(pane);
  let live = true,
    revision = 0,
    timer,
    poll,
    selected = ctx.selected;
  let names = [],
    rootPaths = (ctx.roots || []).map(asPath);
  state.filters ??= {};
  state.query ??= "";
  state.offset ??= 0;
  state.sort ??= page === "timeline" ? "modified" : "name";
  state.desc ??= page === "timeline";
  state.mode ??= "list";
  const guard = () => live && pane.isConnected;
  function error(err) {
    if (guard()) ctx.toast(err?.message || String(err));
  }
  function select(path) {
    selected = path;
    pane
      .querySelectorAll("[data-file-entry]")
      .forEach((el) =>
        el.classList.toggle("selected", el.dataset.path === path),
      );
    Promise.resolve(ctx.select(path)).catch(error);
  }
  function openEntry(el) {
    if (el.dataset.kind === "folder") ctx.navigate(el.dataset.path);
    else if (el.dataset.canOpen === "false") select(el.dataset.path);
    else Promise.resolve(ctx.open(el.dataset.path)).catch(error);
  }
  function locs() {
    if (!rootPaths.length)
      return empty(
        "Choose a folder to explore",
        "Index a location to browse its files and folders here.",
        "folder",
        action("index", "Index a folder", "plus", "primary"),
      );
    return (
      '<div class="section-stack">' +
      rootPaths
        .map(
          (p) =>
            '<button class="card card-pad lib-root" data-loc="' +
            attr(p) +
            '">' +
            ic("folder") +
            '<span class="grow"><strong>' +
            h(base(p)) +
            "</strong><small>" +
            h(p) +
            "</small></span>" +
            ic("chevron-right") +
            "</button>",
        )
        .join("") +
      "</div>"
    );
  }
  function toolbar() {
    const numberFilters = Object.values(state.filters).filter(Boolean).length;
    const viewSegment =
      page === "timeline"
        ? ""
        : '<div class="segment" aria-label="File view">' +
          action(
            "list",
            "List view",
            "list",
            state.mode === "list" ? "active" : "",
            true,
          ) +
          action(
            "grid",
            "Grid view",
            "layout-grid",
            state.mode === "grid" ? "active" : "",
            true,
          ) +
          (page === "explorer"
            ? action("tree", "Tree view", "network", "", true) +
              action("graph", "Graph view", "share-2", "", true)
            : "") +
          "</div>";
    const sortFields =
      page === "timeline"
        ? [
            ["modified", "Modified"],
            ["created", "Created"],
          ]
        : [
            ["name", "Name"],
            ["size", "Size"],
            ["modified", "Modified"],
            ["created", "Created"],
            ["ext", "Extension"],
            ["path", "Path"],
          ];
    return (
      '<div class="toolbar lib-toolbar"><label class="search-field lib-search">' +
      ic("search") +
      '<input type="search" data-search id="library-search" aria-label="Search indexed filenames and paths" placeholder="' +
      (page === "explorer" ? "Find in this folder" : "Search names and paths") +
      '" value="' +
      attr(state.query) +
      '"></label>' +
      action(
        "filters",
        "Filters" + (numberFilters ? " (" + numberFilters + ")" : ""),
        "sliders-horizontal",
        state.filterOpen ? "outline active" : "outline",
      ) +
      '<select data-sort aria-label="Sort by">' +
      sortFields.map(([v, l]) => option(v, l, state.sort)).join("") +
      "</select>" +
      action(
        "direction",
        state.desc ? "Descending order" : "Ascending order",
        state.desc ? "arrow-down" : "arrow-up",
        "outline",
        true,
      ) +
      viewSegment +
      "</div>"
    );
  }
  function collectionTools() {
    const options = names
      .map(
        (n) =>
          '<button class="outline ' +
          (state.collection === n ? "active" : "") +
          '" data-collection="' +
          attr(n) +
          '">' +
          ic("layers") +
          h(n) +
          "</button>",
      )
      .join("");
    return (
      '<div class="lib-collections"><form class="lib-new"><label class="visually-hidden" for="new-collection">Collection name</label>' +
      '<input id="new-collection" name="name" maxlength="256" placeholder="Collection name" required><button type="submit" class="outline">' +
      ic("plus") +
      "Create collection</button></form>" +
      (options ? '<div class="collection-chips">' + options + "</div>" : "") +
      "</div>"
    );
  }
  function paint() {
    if (!guard()) return;
    if (page === "explorer" && !ctx.folder) {
      pane.innerHTML = locs();
      return;
    }
    pane.innerHTML =
      (page === "collections" ? collectionTools() : "") +
      toolbar() +
      (state.filterOpen
        ? filtersForm(state.filters, page === "explorer", page === "timeline")
        : "") +
      '<div class="lib-output" aria-live="polite" aria-busy="true"></div>';
    load().catch(error);
  }
  async function load() {
    const token = ++revision;
    const out = pane.querySelector(".lib-output");
    if (!out) return;
    if (page === "collections" && !state.collection) {
      out.innerHTML = empty(
        "Create a collection",
        "Group files from different locations. Add files using Collections in the inspector.",
        "layers",
      );
      out.setAttribute("aria-busy", "false");
      return;
    }
    const args = {
      ...state.filters,
      query: state.query,
      sort: state.sort,
      desc: state.desc,
      limit: pageSize,
      offset: state.offset,
    };
    if (page === "explorer") {
      if (args.recursive) args.directory = args.directory || ctx.folder;
      else args.parent = ctx.folder;
    }
    delete args.recursive;
    if (page === "bookmarks") args.bookmarked = true;
    if (page === "collections") args.collection = state.collection;
    if (page === "timeline") {
      args.kind = "file";
      if (ctx.folder && !args.directory) args.directory = ctx.folder;
    }
    out.setAttribute("aria-busy", "true");
    const result = await ctx.api("list", args);
    if (!guard() || token !== revision) return;
    if (result.total && state.offset >= result.total) {
      state.offset = Math.floor((result.total - 1) / pageSize) * pageSize;
      return load();
    }
    if (!result.items.length) {
      const filtered =
        state.query || Object.values(state.filters).some(Boolean);
      const skipped = {
        excluded: ["Excluded folder", "This folder or its target is in your exclusion list.", "folder"],
        link: ["Metadata-only link", "FileOS records the link without indexing its target.", "folder"],
        offline: ["Offline folder", "FileOS records this folder without downloading its contents.", "folder"],
        cycle: ["Circular link", "This link leads back to a folder already on this path.", "folder"],
        unreadable: ["Unreadable folder", "Windows did not allow FileOS to read this folder’s contents during the scan.", "folder"],
        partial: ["Folder partially indexed", "FileOS skipped or could not read some entries in this folder.", "folder"],
      };
      const [title, help, icon] = (page === "explorer" && skipped[result.folderState]) || (filtered
        ? [
            "No matching items",
            "Adjust your search or filters to see more files.",
            "search",
          ]
        : page === "bookmarks"
          ? [
              "No bookmarks yet",
              "Select a file or folder and bookmark it in the inspector.",
              "bookmark",
            ]
          : page === "collections"
            ? [
                "This collection is empty",
                "Select an item in File explorer and add it to this collection in the inspector.",
                "layers",
              ]
            : page === "explorer"
              ? [
                  "This folder has no indexed children",
                  "Rescan the folder to refresh its contents.",
                  "folder",
                ]
              : [
                  "No indexed files",
                  "Choose a folder to populate this view.",
                  "folder",
                ]);
      out.innerHTML = empty(
        title,
        help,
        icon,
        !filtered && !rootPaths.length
          ? action("index", "Index a folder", "plus", "primary")
          : "",
      );
    } else {
      const notice = page !== "explorer" ? "" : {
        partial: "FileOS skipped or could not read some entries in this folder.",
        unreadable: "FileOS could not read this folder. These entries come from an earlier scan.",
      }[result.folderState];
      out.innerHTML =
        (notice ? '<p class="caption">' + h(notice) + "</p>" : "") +
        (page === "timeline"
          ? timeline(result.items, selected, state.sort)
          : state.mode === "grid"
            ? entryGrid(result.items, selected)
            : entryTable(
                result.items,
                page !== "explorer" || state.filters.recursive,
                selected,
              )) + pager(state.offset, result.total);
    }
    out.setAttribute("aria-busy", "false");
  }
  function scheduleDuplicates(delay) {
    clearTimeout(poll);
    if (guard()) poll = setTimeout(() => duplicateView().catch(error), delay);
  }
  async function duplicateView() {
    const token = ++revision;
    const status = await ctx.api("duplicates", { action: "status" });
    if (!guard() || token !== revision) return;
    const running = status.state === "running";
    let confirmed = { groups: [], totalGroups: 0 };
    if (!running) {
      confirmed = await ctx.api("duplicates", {
        action: "groups",
        offset: state.offset,
        limit: 15,
      });
      Object.assign(status, confirmed);
    }
    if (!guard() || token !== revision) return;
    if (confirmed.totalGroups && state.offset >= confirmed.totalGroups) {
      state.offset = 0;
      return duplicateView();
    }
    const pending = running
      ? '<progress max="' +
        (status.total || 1) +
        '" value="' +
        status.processed +
        '"></progress>'
      : "";
    const summary = running
      ? number(status.processed) +
        " of " +
        number(status.total) +
        " candidates checked"
      : status.state === "complete"
        ? number(confirmed.totalGroups) +
          " confirmed groups · " +
          number(status.processed) +
          " candidates checked" +
          (status.verifiedAt ? " · " + fmtDate(status.verifiedAt) : "")
        : status.state === "idle"
          ? "Compare indexed files with matching sizes using SHA-256."
          : status.message || status.state;
    pane.innerHTML =
      '<div class="card card-pad lib-verification"><div class="card-head"><div><h2>Content verification</h2><p>' +
      h(summary) +
      (status.skipped ? " · " + number(status.skipped) + " unavailable" : "") +
      "</p></div>" +
      (running
        ? action("cancel-hash", "Cancel verification", "x", "outline")
        : action(
            "start-hash",
            status.state === "idle" ? "Verify duplicates" : "Verify again",
            "copy",
            "primary",
          )) +
      "</div>" +
      pending +
      '</div><div class="section-stack">' +
      confirmed.groups
        .map(
          (group) =>
            '<section class="card dupe-group"><div class="card-head"><h3>' +
            ic("files") +
            " " +
            h(base(group.paths[0] || "File")) +
            "</h3><small>" +
            number(group.count) +
            " copies · " +
            bytes(group.size) +
            " each</small></div>" +
            '<div class="lib-digest" title="' +
            attr(group.hash) +
            '">SHA-256 ' +
            h(group.hash) +
            '</div><div data-dup-items="' +
            attr(group.hash) +
            '">' +
            group.paths.map(dupePath).join("") +
            "</div>" +
            (group.count > group.paths.length
              ? '<button class="outline" data-dupe-more="' +
                attr(group.hash) +
                '" data-offset="' +
                group.paths.length +
                '">Show more paths</button>'
              : "") +
            "</section>",
        )
        .join("") +
      "</div>" +
      (confirmed.groups.length
        ? pager(state.offset, confirmed.totalGroups, 15)
        : status.state === "complete"
          ? empty(
              "No confirmed duplicates",
              "Verification found no matching content among the readable candidates.",
              "check",
            )
          : "");
    if (running || status.state === "checking") scheduleDuplicates(650);
  }
  function dupePath(path) {
    return (
      '<button type="button" class="lib-dupe-path" data-path="' +
      attr(path) +
      '" data-kind="file" data-file-entry>' +
      ic("file") +
      h(path) +
      "</button>"
    );
  }
  pane.addEventListener("click", async (event) => {
    const entry = event.target.closest("[data-file-entry]");
    if (entry) {
      select(entry.dataset.path);
      return;
    }
    const b = event.target.closest("button");
    if (!b) return;
    try {
      if (b.dataset.loc) {
        ctx.navigate(b.dataset.loc);
        return;
      }
      if (b.dataset.collection) {
        state.collection = b.dataset.collection;
        state.offset = 0;
        paint();
        return;
      }
      if (b.dataset.dupeMore) {
        b.disabled = true;
        const group = await ctx.api("duplicatePaths", {
          hash: b.dataset.dupeMore,
          offset: +b.dataset.offset,
          limit: 200,
        });
        if (!guard()) return;
        b.previousElementSibling.insertAdjacentHTML(
          "beforeend",
          group.paths.map(dupePath).join(""),
        );
        b.dataset.offset = String(+b.dataset.offset + group.paths.length);
        if (+b.dataset.offset >= group.total) b.remove();
        else b.disabled = false;
        return;
      }
      switch (b.dataset.act) {
        case "index":
          await ctx.index();
          break;
        case "tree":
          ctx.view("tree", ctx.folder);
          break;
        case "graph":
          ctx.view("graph", ctx.folder);
          break;
        case "list":
        case "grid":
          state.mode = b.dataset.act;
          paint();
          break;
        case "filters":
          state.filterOpen = !state.filterOpen;
          paint();
          break;
        case "clear":
          state.filters = {};
          state.offset = 0;
          paint();
          break;
        case "direction":
          state.desc = !state.desc;
          state.offset = 0;
          paint();
          break;
        case "next":
        case "prev":
          state.offset = Math.max(
            0,
            state.offset +
              (b.dataset.act === "next" ? 1 : -1) *
                (page === "duplicates" ? 15 : pageSize),
          );
          if (page === "duplicates") await duplicateView();
          else await load();
          if (guard()) container.scrollTop = 0;
          break;
        case "start-hash":
        case "cancel-hash":
          b.disabled = true;
          state.offset = 0;
          await ctx.api("duplicates", {
            action: b.dataset.act === "start-hash" ? "start" : "cancel",
          });
          await duplicateView();
          break;
      }
    } catch (err) {
      b.disabled = false;
      error(err);
    }
  });
  pane.addEventListener("dblclick", (e) => {
    const item = e.target.closest("[data-file-entry]");
    if (item) openEntry(item);
  });
  pane.addEventListener("keydown", (e) => {
    const item = e.target.closest("[data-file-entry]");
    if (!item) return;
    if (e.key === "Enter") {
      e.preventDefault();
      openEntry(item);
    }
    if (e.key === " ") {
      e.preventDefault();
      select(item.dataset.path);
    }
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      const rows = [...pane.querySelectorAll("[data-file-entry]")];
      const next = rows[rows.indexOf(item) + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        next.focus();
        select(next.dataset.path);
      }
    }
  });
  pane.addEventListener("change", (e) => {
    if (e.target.matches("[data-sort]")) {
      state.sort = e.target.value;
      state.offset = 0;
      load().catch(error);
    }
  });
  pane.addEventListener("input", (e) => {
    if (!e.target.matches("[data-search]")) return;
    state.query = e.target.value;
    state.offset = 0;
    revision++;
    clearTimeout(timer);
    timer = setTimeout(() => load().catch(error), 160);
  });
  pane.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    try {
      if (e.target.matches(".lib-new")) {
        const name = String(data.get("name") || "").trim();
        if (!name) return;
        names = await ctx.api("collections", { name });
        if (!guard()) return;
        state.collection =
          names.find((n) => n.toLowerCase() === name.toLowerCase()) || names[0];
        state.offset = 0;
        paint();
        return;
      }
      const values = Object.fromEntries([...data].filter(([, v]) => v !== ""));
      values.recursive = data.has("recursive");
      if (
        (values.minSize != null &&
          values.maxSize != null &&
          +values.minSize > +values.maxSize) ||
        (values.createdAfter &&
          values.createdBefore &&
          values.createdAfter > values.createdBefore) ||
        (values.modifiedAfter &&
          values.modifiedBefore &&
          values.modifiedAfter > values.modifiedBefore)
      ) {
        ctx.toast("The upper bound must follow the lower bound.");
        return;
      }
      state.filters = values;
      state.filterOpen = false;
      state.offset = 0;
      paint();
    } catch (err) {
      error(err);
    }
  });
  if (page === "duplicates") await duplicateView();
  else {
    if (page === "collections") {
      names = await ctx.api("collections");
      if (!names.includes(state.collection)) state.collection = names[0] || "";
    }
    paint();
  }
  return () => {
    live = false;
    revision++;
    clearTimeout(timer);
    clearTimeout(poll);
  };
}
