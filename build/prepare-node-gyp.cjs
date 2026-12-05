// Temporary backport of the stream API change in nodejs/node-gyp#3396.
// Remove with the tar override when both packaging dependencies support tar 8.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

// Production-only installs omit the entire packaging toolchain.
if (!fs.existsSync(path.join(__dirname, "../node_modules/electron-builder"))) return;

const fromBuilder = createRequire(require.resolve("app-builder-lib"));
const fromRebuild = createRequire(fromBuilder.resolve("@electron/rebuild"));
const manifest = fromRebuild.resolve("node-gyp/package.json");
const installer = path.join(path.dirname(manifest), "lib/install.js");
const source = fs.readFileSync(installer, "utf8");
const newline = source.includes("\r\n") ? "\r\n" : "\n";
const original = ["              tar.extract({", "                strip: 1,"].join(newline);
const patched = [
  "              (source) => tar.extract({",
  "                input: source,",
  "                strip: 1,",
].join(newline);

if (source.includes(patched)) return;
if (require(manifest).version !== "12.4.0" || source.split(original).length !== 2) {
  throw new Error("Review the tar 8 backport for the installed version of node-gyp.");
}
fs.writeFileSync(installer, source.replace(original, patched));
