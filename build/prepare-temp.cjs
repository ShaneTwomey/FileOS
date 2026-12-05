// electron-winstaller's released version still uses temp 0.9.4 and its callback API.
// Remove this adapter and the rimraf override when the installer drops temp.
const fs = require("node:fs");
const { createRequire } = require("node:module");

function resolveOptional(from, name) {
  try {
    return from.resolve(name);
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND") return undefined;
    throw error;
  }
}

const builder = resolveOptional(require, "app-builder-lib");
if (!builder) return;
const squirrel = resolveOptional(createRequire(builder), "electron-builder-squirrel-windows");
if (!squirrel) return;
const installer = createRequire(squirrel).resolve("electron-winstaller");
const fromInstaller = createRequire(installer);
const temp = fromInstaller.resolve("temp");
const version = require(fromInstaller.resolve("temp/package.json")).version;
const source = fs.readFileSync(temp, "utf8");
const newline = source.includes("\r\n") ? "\r\n" : "\n";
const original = "let rimraf     = require('rimraf');";
const patched = [
  "const { rimraf: remove, rimrafSync: removeSync } = require('rimraf');",
  "const rimraf = require('node:util').callbackify((target, { maxBusyTries }) =>",
  "  remove(target, { maxRetries: maxBusyTries, glob: false }));",
  "rimraf.sync = (target, { maxBusyTries }) =>",
  "  removeSync(target, { maxRetries: maxBusyTries, glob: false });",
].join(newline);

if (version !== "0.9.4") throw new Error("Review the rimraf adapter for the installed version of temp.");
if (source.includes(patched)) return;
if (source.split(original).length !== 2) throw new Error("Unrecognized rimraf import in temp.");
fs.writeFileSync(temp, source.replace(original, patched));
