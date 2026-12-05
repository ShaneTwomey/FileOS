# FileOS

FileOS is a Windows desktop explorer that maps folders and files as an interactive graph. Choose a directory, expand its branches, and switch to a treemap to see which files account for its size. A local SQLite inventory lets you search the same files, compare duplicates, and add tags or notes while keeping everything in its original location.

![FileOS showing an interactive file hierarchy in the global graph](docs/screenshots/graph.png)

The screenshots use fictional sample data.

## Explore your first folder

1. Choose **Index folder** and select a local directory. The first launch shows available drives and an empty inventory. The status bar lets you pause, resume, or cancel a scan.
2. Open **Global graph**. Click a folder for branch actions, double-click it to focus, or click a file to inspect it. Drag to pan and use the wheel to zoom. **Controls** adjusts depth, file filters, colors and labels. Saved views retain a layout and its filters.
3. Use **File explorer** for a list, grid, or folder tree. Press **Ctrl + K** to search across indexed locations. Combine filename or path text with extension, size, date, tag, directory, or drive filters.
4. Use the inspector to preview a supported file, open it with its Windows application, bookmark it, or add notes and tags. Collections group items from different directories. Manual relationships appear as dashed edges in the graph.

![Indexed files in the explorer with the selected item's metadata in the inspector](docs/screenshots/explorer.png)

## Audit storage and export an inventory

The **Storage map** sizes rectangles by logical file size. Select a directory to drill into it, or group the map by file type. The **Overview** lists the largest files and directories, recent changes, and empty folders. The **Timeline** arranges indexed files by date.

![Storage treemap showing relative sizes within the sample inventory](docs/screenshots/storage.png)

- **Duplicate files** identifies equal-size candidates. Choose **Verify duplicates** to read eligible candidates and compare their SHA-256 digests. Repeat verification after reopening the app.
- **Export** on the overview writes a CSV or JSON inventory with absolute paths, sizes, file types and UTC timestamps. Choose a new local filename. JSON preserves the exact text of names, and CSV escapes text that spreadsheet software could interpret as a formula.
- **Export Markdown tree** in a directory's inspector writes that folder's hierarchy. Inventory exports include your local path names, so review them before sharing.

## Run from source

Use Windows x64, Node.js 24 and npm. From the repository root, run these commands in PowerShell. The build downloads its dependencies and verifies the pinned embedded Python archive. The prepared application runs offline.

```powershell
npm ci
npm run prepareRuntime
node node_modules/electron/install.js
npm start
```

To produce a portable Windows executable, close the development app and run the packaging script.

```powershell
npm run package
```

The build produces `dist\FileOS.exe` and an unpacked application under `dist\win-unpacked\`. The portable executable is unsigned and includes its own Electron and Python runtimes.

## Local data and limits

- The default index is `%APPDATA%\FileOS\inventory.sqlite3`. Scanning reads metadata. File previews and duplicate verification read file contents when requested. Opening a file hands it to its Windows application.
- FileOS indexes local fixed and removable drives. It skips sensitive system directories, credential stores, browser profiles, and its own data by default. Add exclusions for individual files or folder trees in **Settings**. Junctions, symbolic links, and offline placeholders receive metadata-only handling.
- Explorer marks user exclusions **Excluded**, access failures **Unreadable**, and sizes it cannot establish **Unknown**. You can request another scan while one is running. The status bar shows waiting locations, and pending full scans resume when you reopen FileOS.
- When upgrading from a development build that indexed protected paths, FileOS removes their metadata from the active index. If this would remove a note, tag, collection membership, or manual link, it first saves the previous database beside the index as `<database-name>.before-index-policy-<id>.sqlite3`.
- Change monitoring runs while FileOS is open. Use **Rescan folder** after offline edits or drive reconnection. A cancelled rescan preserves the previous committed inventory. Tags and relations are associated with paths, so an external move can require reapplying them.
- Logical byte totals count hard-linked paths individually. Compression, sparse files and excluded directories can make indexed totals differ from physical drive usage.
- The graph displays up to 380 nodes at once and pages large branches in groups of 18. The treemap displays up to 500 entries per scope and accounts for remaining bytes in an aggregate region.

## Development

The Electron main process owns native dialogs and shell operations. The renderer draws the graph and treemap with D3. A bundled Python service handles Windows traversal, indexing and SQLite queries over private standard I/O pipes. The service messages and data model are documented in [the backend protocol](backend/RPC.md).

The Windows test suites generate synthetic fixtures. After preparing the runtime, run the backend and packaging tests from a working copy in an ordinary writable local directory.

```powershell
.\runtime\python.exe -B -m unittest discover -s tests -p "test_*.py" -v
node --test tests/packaging-deps.cjs
```

The [test directory](tests/) also includes packaged desktop smoke tests and separate disk-indexing and query benchmarks. The graph's deterministic seed helper is adapted from FilDOS under its [MIT license](licenses/FilDOS.txt). Asset preparation copies the notices for D3, Lucide and Inter into the application.
