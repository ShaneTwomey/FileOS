# FileOS local service

Start `service.py --db <absolute database path>`. Each UTF-8 input line contains
`{"id":1,"method":"detail","args":{"path":"C:\\Example"}}`. An output line with
the same ID contains either `result` or a human-readable `error` string.
There is no network listener. Callers poll status. At EOF the service releases
the watcher, scanner and database.

| Method | Arguments | Result |
| --- | --- | --- |
| roots | none | Selected root records, each containing `path` |
| drives | none | Local drive records with `path,name,type,total,free` |
| status, pause, resume, cancel | none | Scan progress with `state,count,path,errors,message` |
| start | path | Starts or queues a full scan. Status includes the active path, deep flag, and queued paths. Requests survive app restarts. |
| exclusions | Optional values (absolute file or folder paths) | Current user-selected exclusions as strings. Built-in protections always apply |
| list | See below | `{items,total}` |
| detail | path | One entry including `tags,links,collections,note,bookmarked` |
| dashboard | none | `{files,folders,bytes,emptyCount,potentialGroups,potentialFiles,byType,byDrive,largestFiles,largestFolders,recent,recentCreated,empty}` |
| storage | Optional path, group (folder/type/drive), offset, limit | `{items,total,otherBytes,sizeKnown}` with size completeness for the full result. Each item has name, path, kind, size and count. Type aggregates have a null path |
| overlay | path and any of tags (strings), note, bookmarked (boolean), collections (strings) | Updated detail. Named arrays replace previous membership |
| link | path, target, optional remove (boolean) | Updated detail. Relationships are undirected |
| collections | Optional name to create | List of collection names, including empty ones |
| settings | key, optional value (JSON) | Stored value or null |
| duplicates | Optional action (status/groups/start/cancel), offset, limit | `{state,processed,total,skipped,confirmedGroups,totalGroups,groups,message}`; group records contain `{hash,size,count,paths}`. Status is cheap and returns an empty groups array. Use groups for results |
| duplicatePaths | hash, optional offset, limit | `{paths,total}` for a confirmed group |
| preview | path | `{type:"text",text}`, `{type:"image",url}` (data URL), or `{type:"none",message}` |
| canOpen | path | `{path,kind}` after safe-path checks for an indexed item |
| export | format (csv/json/md), destination, optional path (required for md) | `{destination,count}` on success. Destination must be a new local file |

Each entry exposes `id,path,parent,name,kind,ext,size,created,modified,attrs,
total_size,child_files,child_folders,tags,links`. Dates are Unix seconds.
`kind` is file or folder. Extensions are lowercase without the leading dot.
`size` is logical file size, while `total_size` gives the sum of
indexed bytes. Files and folders include `scan_state` and `size_known`.
Display **Unknown** when `size_known` is false. An `excluded` row identifies
a user-excluded file or folder. An `unreadable` row identifies an access failure.
Links and offline entries expose metadata only. FileOS does not enumerate their children.
A list page includes tags and links. Full notes and collections are
retrieved with detail.

List filters can be combined: parent (direct children), directory (descendants),
drive, query (case-insensitive filename or path substring), ext (comma-delimited
or string array), tag, collection, bookmarked, kind, minSize, maxSize,
createdAfter, createdBefore, modifiedAfter and modifiedBefore. Date bounds
accept Unix seconds or ISO dates. A date-only end bound includes the whole
local day. Sort fields are name, path, kind, ext, size, created, modified,
child_files and child_folders. Sorting supports desc, limit (1–500) and offset.

Folder storage returns direct children or selected roots when path is omitted.
Type and drive storage group indexed file bytes. A group with `size_known=0`
has an incomplete total. `otherBytes` covers the
sum outside the returned page. Dashboard distribution records use name, size
and count; drive records also contain path. Its ranked lists contain entries.
Potential groups count matching file sizes. Only a user-started SHA-256 run
produces confirmed groups. A groups page shows at most 200 paths per group;
duplicatePaths retrieves the rest. Zero-byte files are included.

Verification results describe content read at `verifiedAt`, in Unix seconds.
After a directory scan, FileOS checks the volume, file ID and Windows change
time before displaying cached matches. This detects same-size edits whose
modification timestamps were restored. Filesystems that do not expose those
identity fields require fresh hashing after a rescan. Inaccessible branches and
removed paths also invalidate matches. After reopening FileOS, the service requests fresh
verification. A catalog change during verification can require a retry.
Hard links can have identical content under different paths.

`incompleteFolders` counts indexed directories whose most recent enumeration
was incomplete. Storage totals sum logical sizes in the index. The empty-folder
count uses an observed successful enumeration with zero physical entries.

Exports use a new local destination outside protected directories. The service
blocks directories named `.config` and any additional absolute paths in
`FILEOS_PROTECTED_DIRS` (a semicolon-delimited list). CSV protects spreadsheet formula-like
names and extensions with a leading apostrophe. JSON keeps their exact text.
Dates in both formats use UTC ISO 8601. The Markdown export is an indented tree.
