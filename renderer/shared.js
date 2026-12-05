export const h = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const ic = (name, cls = "") =>
  '<svg class="ico ' +
  h(cls) +
  '" aria-hidden="true"><use href="#i-' +
  h(name) +
  '"></use></svg>';
export function bytes(n) {
  if (n == null) return "Unknown";
  n = Number(n);
  if (!Number.isFinite(n)) return "—";
  const labels = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (n >= 1024 && i < labels.length - 1) {
    n /= 1024;
    i++;
  }
  return (
    new Intl.NumberFormat(undefined, {
      maximumFractionDigits: i === 0 || n >= 100 ? 0 : 1,
    }).format(n) +
    " " +
    labels[i]
  );
}
export function entrySize(entry) {
  if (entry.size_known === 0) return null;
  return entry.kind === "folder" ? entry.total_size : entry.size;
}
export function indexedSize(entry) {
  if (entry.size_known !== 0) return bytes(entry.size);
  return entry.size > 0 ? bytes(entry.size) + " indexed" : "Unknown";
}
// Windows reparse, offline, recall-on-open and recall-on-data-access attributes.
const metadataOnlyAttributes = 0x400 | 0x1000 | 0x40000 | 0x400000;
export function indexStatus(entry) {
  const labels = { excluded: "Excluded", unreadable: "Unreadable", partial: "Partially indexed", cycle: "Circular link", link: "Metadata-only link", offline: "Offline", legacy: "Awaiting refresh" };
  return labels[entry.scan_state] || (entry.attrs & metadataOnlyAttributes ? "Metadata only" : "");
}
export function canOpenEntry(entry) {
  return !(entry.attrs & metadataOnlyAttributes) &&
    !["excluded", "unreadable", "cycle", "link", "offline"].includes(entry.scan_state);
}
export function canBrowseChildren(entry) {
  return entry.kind === "folder" && !(entry.attrs & metadataOnlyAttributes) &&
    !["excluded", "cycle", "link", "offline"].includes(entry.scan_state);
}
export const fmtDate = (sec) =>
  Number.isFinite(Number(sec)) && Number(sec) > 0
    ? new Date(Number(sec) * 1000).toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
export const base = (p) =>
  String(p || "")
    .split(/[\\/]/)
    .filter(Boolean)
    .at(-1) ||
  p ||
  "";
export function fileIcon(e) {
  const ext = (e.ext || "").toLowerCase();
  let [name, cls] =
    e.kind === "folder"
      ? ["folder", "type-folder"]
      : /^(png|jpg|jpeg|gif|webp|bmp)$/.test(ext)
        ? ["image", "type-image"]
        : /^(js|ts|c|py|cpp|go|rs|html|css|json)$/.test(ext)
          ? ["code-2", "type-code"]
          : /^(docx?|pdf|md|txt|csv|xlsx?)$/.test(ext)
            ? ["file-text", "type-doc"]
            : /^(mp3|wav|flac)$/.test(ext)
              ? ["music", ""]
              : /^(mp4|mov|mkv)$/.test(ext)
                ? ["film", ""]
                : /^(zip|7z|tar|gz)$/.test(ext)
                  ? ["archive", ""]
                  : ["file", ""];
  return ic(name, cls);
}
export const btn = (label, icon, cls = "outline") =>
  '<button class="' + h(cls) + '">' + ic(icon) + h(label) + "</button>";
