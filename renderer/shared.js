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
