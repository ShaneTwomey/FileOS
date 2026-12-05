const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");

const fromBuilder = createRequire(require.resolve("app-builder-lib"));

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fileos-packaging-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("electron-builder matches files and ASAR archives the selected contents", async (t) => {
  const { FileMatcher } = fromBuilder("./fileMatcher");
  const asar = await import(pathToFileURL(fromBuilder.resolve("@electron/asar")).href);
  const universal = await import(pathToFileURL(fromBuilder.resolve("@electron/universal")).href);
  assert.equal(typeof universal.makeUniversalApp, "function");

  const dir = await fixture(t);
  const source = path.join(dir, "source");
  const notes = path.join(source, "notes");
  const guide = path.join(notes, "guide.md");
  const draft = path.join(notes, "draft.md");
  const contents = "FileOS packaging fixture\n";
  await fs.mkdir(notes, { recursive: true });
  await fs.writeFile(guide, contents);
  await fs.writeFile(draft, "Draft\n");

  const archive = path.join(dir, "fixture.asar");
  const matcher = new FileMatcher(source, dir, (value) => value, ["**/*.md", "!**/draft.md"]);
  const filter = matcher.createFilter();
  assert.equal(filter(guide, await fs.stat(guide)), true);
  assert.equal(filter(draft, await fs.stat(draft)), false);

  await asar.createPackageWithOptions(source, archive, {
    globOptions: { cwd: source, ignore: "notes/draft.md" },
  });
  const entries = asar.listPackage(archive).map((entry) => entry.split(path.sep).join("/"));
  assert.deepEqual(entries.sort(), ["/notes", "/notes/guide.md"]);
  assert.equal(asar.extractFile(archive, path.join("notes", "guide.md")).toString(), contents);
});

test("Squirrel cleans tracked directories by literal path with callback and sync APIs", async (t) => {
  const fromSquirrel = createRequire(fromBuilder.resolve("electron-builder-squirrel-windows"));
  const fromInstaller = createRequire(fromSquirrel.resolve("electron-winstaller"));
  const { createTempDir } = fromInstaller("./temp-utils");
  const temp = fromInstaller("temp");
  const dir = await fixture(t);
  t.after(() => temp.track(false));

  for (const mode of ["callback", "sync"]) {
    const options = { dir, prefix: `${mode}-notes[d]-` };
    const tracked = mode === "callback" ? await createTempDir(options) : temp.mkdirSync(options);
    const sibling = path.join(dir, path.basename(tracked).replace("[d]", "d"));
    await fs.mkdir(path.join(tracked, "nested"));
    await fs.writeFile(path.join(tracked, "nested", "note.md"), "Tracked");
    await fs.mkdir(sibling);
    const keep = path.join(sibling, "note.md");
    await fs.writeFile(keep, "Keep");

    const result = mode === "callback" ? await promisify(temp.cleanup)() : temp.cleanupSync();
    assert.deepEqual(result, { files: 0, dirs: 1 });
    await assert.rejects(fs.stat(tracked), { code: "ENOENT" });
    assert.equal(await fs.readFile(keep, "utf8"), "Keep");
  }
});
