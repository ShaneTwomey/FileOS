"""Windows local filesystem inventory. Only SQLite state is written by this module."""

import contextlib
import ctypes
from ctypes import wintypes as wt
import json
import msvcrt
import ntpath
import os
import re
import sqlite3
import struct
import threading
import time
import uuid

kernel = ctypes.WinDLL("kernel32", use_last_error=True)


def _api(name, result, *args):
    fn = getattr(kernel, name)
    fn.argtypes, fn.restype = args, result
    return fn


class FileInfo(ctypes.Structure):
    _fields_ = [
        ("attrs", wt.DWORD), ("created", wt.FILETIME), ("accessed", wt.FILETIME),
        ("modified", wt.FILETIME), ("volume", wt.DWORD), ("size_hi", wt.DWORD),
        ("size_lo", wt.DWORD), ("links", wt.DWORD), ("id_hi", wt.DWORD),
        ("id_lo", wt.DWORD),
    ]


class Overlapped(ctypes.Structure):
    _fields_ = [
        ("internal", ctypes.c_size_t), ("high", ctypes.c_size_t),
        ("offset", wt.DWORD), ("offhigh", wt.DWORD), ("event", wt.HANDLE),
    ]


_create = _api("CreateFileW", wt.HANDLE, wt.LPCWSTR, wt.DWORD, wt.DWORD, wt.LPVOID,
               wt.DWORD, wt.DWORD, wt.HANDLE)
_close = _api("CloseHandle", wt.BOOL, wt.HANDLE)
_info = _api("GetFileInformationByHandle", wt.BOOL, wt.HANDLE, ctypes.POINTER(FileInfo))
_drive_type = _api("GetDriveTypeW", wt.UINT, wt.LPCWSTR)
_drive_mask = _api("GetLogicalDrives", wt.DWORD)
_disk_space = _api("GetDiskFreeSpaceExW", wt.BOOL, wt.LPCWSTR, ctypes.POINTER(ctypes.c_ulonglong),
                   ctypes.POINTER(ctypes.c_ulonglong), ctypes.POINTER(ctypes.c_ulonglong))
_event = _api("CreateEventW", wt.HANDLE, wt.LPVOID, wt.BOOL, wt.BOOL, wt.LPCWSTR)
_read_changes = _api("ReadDirectoryChangesW", wt.BOOL, wt.HANDLE, wt.LPVOID, wt.DWORD,
                     wt.BOOL, wt.DWORD, ctypes.POINTER(wt.DWORD), ctypes.POINTER(Overlapped), wt.LPVOID)
_wait = _api("WaitForSingleObject", wt.DWORD, wt.HANDLE, wt.DWORD)
_async_result = _api("GetOverlappedResult", wt.BOOL, wt.HANDLE, ctypes.POINTER(Overlapped),
                     ctypes.POINTER(wt.DWORD), wt.BOOL)
_cancel_io = _api("CancelIoEx", wt.BOOL, wt.HANDLE, ctypes.POINTER(Overlapped))

INVALID = ctypes.c_void_p(-1).value
DIRECTORY = 0x10
UNSAFE_ATTRS = 0x400 | 0x1000 | 0x40000 | 0x400000  # reparse, offline, recall-open, recall-data
OPEN_FLAGS = 0x00200000 | 0x00100000 | 0x02000000  # open reparse point, no recall, backup semantics
EXCLUDED_NAMES = {
    "$recycle.bin", "system volume information", "windows", "program files", "program files (x86)",
    "programdata", "recovery", "$windows.~bt", "config.msi", "appdata", "application data",
    ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config/gcloud",
    ".password-store", ".pki", ".nuget", ".codex", ".mozilla", "browserprofiles", "browser profiles",
    "chrome user data", "user data", "1password", ".1password", ".vault", ".secrets",
    "credentials", "credential stores", "secrets", ".netrc", "_netrc", ".npmrc", ".pypirc",
    "login data", "web data", "cookies", "logins.json", "key4.db", "wallet.dat", "ntuser.dat",
    "pagefile.sys", "swapfile.sys", "hiberfil.sys", ".git", "node_modules", "__pycache__",
    ".git-credentials", ".gitcookies", ".terraform", "keepass", "bitwarden", "gcloud",
    "id_rsa", "id_dsa", "id_ed25519", "id_ecdsa", ".bash_history", ".python_history",
}
SECRET_EXTS = (".pem", ".key", ".pfx", ".p12", ".kdb", ".kdbx", ".ovpn", ".rdp",
               ".ppk", ".keychain", ".keychain-db")
SCHEMA = """
CREATE TABLE IF NOT EXISTS entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE COLLATE NOCASE, parent TEXT COLLATE NOCASE,
 name TEXT NOT NULL, kind TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL,
 created REAL NOT NULL, modified REAL NOT NULL, attrs INTEGER NOT NULL,
 total_size INTEGER NOT NULL DEFAULT 0, child_files INTEGER NOT NULL DEFAULT 0,
 child_folders INTEGER NOT NULL DEFAULT 0, enumerated INTEGER NOT NULL DEFAULT 0,
 physically_empty INTEGER NOT NULL DEFAULT 0,
 scan_state TEXT NOT NULL DEFAULT 'indexed', size_known INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS entries_parent ON entries(parent);
CREATE INDEX IF NOT EXISTS entries_ext ON entries(ext);
CREATE INDEX IF NOT EXISTS entries_size ON entries(size) WHERE kind='file';
CREATE INDEX IF NOT EXISTS entries_modified ON entries(modified);
CREATE INDEX IF NOT EXISTS entries_created ON entries(created);
CREATE TABLE IF NOT EXISTS roots (path TEXT PRIMARY KEY COLLATE NOCASE, scanned REAL NOT NULL);
CREATE TABLE IF NOT EXISTS index_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS full_scan_queue (path TEXT PRIMARY KEY COLLATE NOCASE, requested REAL NOT NULL);
"""


def _normal(path):
    if not isinstance(path, str) or not path or "\x00" in path:
        raise ValueError("Select a local Windows path.")
    path = path.replace("/", "\\")
    if path.startswith("\\\\?\\") and re.match(r"^[a-zA-Z]:\\", path[4:]):
        path = path[4:]
    if not re.match(r"^[a-zA-Z]:\\", path) or ":" in path[2:]:
        raise ValueError("Only local drive-letter paths are supported.")
    if any(part in (".", "..") or part.endswith((" ", ".")) for part in path[3:].split("\\") if part):
        raise ValueError("Ambiguous Windows paths are excluded.")
    path = ntpath.normpath(path)
    if _drive_type(path[:3]) not in (2, 3):
        raise ValueError("Select a mounted local fixed or removable drive.")
    return path[0].upper() + path[1:]


def _long(path):
    return "\\\\?\\" + path


def _inside(path, root):
    p, r = path.casefold(), root.rstrip("\\").casefold()
    return p == root.casefold() or p.startswith(r + "\\")


def _ancestors(path):
    values = [path]
    while ntpath.dirname(values[-1]) != values[-1]:
        values.append(ntpath.dirname(values[-1]))
    return reversed(values)


class MetadataOnly(PermissionError):
    """Windows reports this path as a link, offline item, or cloud placeholder."""


def _open_handle(path, access=0x80, share=3, flags=OPEN_FLAGS, folder=False):
    h = _create(_long(path), access, share, None, 3, flags, None)
    if h == INVALID or h is None:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        info = FileInfo()
        if not _info(h, ctypes.byref(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        if info.attrs & UNSAFE_ATTRS:
            raise MetadataOnly("Links, offline items and cloud placeholders are metadata-only.")
        if folder and not info.attrs & DIRECTORY:
            raise NotADirectoryError(path)
        return h
    except BaseException:
        _close(h)
        raise


@contextlib.contextmanager
def _guard(path, directory=False):
    """Pin each ancestor against replacement while validating its own reparse attributes."""
    path = _normal(path)
    handles = []
    try:
        for ancestor in _ancestors(path):
            must_be_directory = directory or ancestor != path
            # Windows ignores share-delete restrictions for attributes-only
            # handles. First reject cloud/reparse metadata, then take a handle
            # that participates in sharing checks and revalidate its attributes.
            metadata = _open_handle(ancestor, folder=must_be_directory)
            try:
                info = FileInfo()
                if not _info(metadata, ctypes.byref(info)):
                    raise ctypes.WinError(ctypes.get_last_error())
                # FILE_TRAVERSE for directories, FILE_READ_DATA for regular files.
                access = 0x20 if info.attrs & DIRECTORY else 1
                handles.append(_open_handle(ancestor, access=access | 0x80, folder=must_be_directory))
            finally:
                _close(metadata)
        yield
    finally:
        for h in reversed(handles):
            _close(h)


def _inventory_stat(path):
    # Pin all ancestors before inspecting the final entry without following it.
    with _guard(ntpath.dirname(path), directory=True):
        return os.lstat(_long(path))


def _metadata_only_state(attrs):
    if attrs & (0x1000 | 0x40000 | 0x400000):
        return "offline"
    if attrs & 0x400:
        return "link"
    return None


def _db(path):
    conn = sqlite3.connect(path, timeout=30, isolation_level=None)
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


class Cancelled(Exception):
    pass


class Indexer:
    def __init__(self, dbpath):
        self.dbpath = os.path.abspath(dbpath)
        self._state_dir = os.path.dirname(self.dbpath)
        os.makedirs(self._state_dir, exist_ok=True)
        with contextlib.closing(_db(self.dbpath)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
            db.execute("BEGIN IMMEDIATE")
            columns = {r[1] for r in db.execute("PRAGMA table_info(entries)")}
            if "physically_empty" not in columns:
                db.execute("ALTER TABLE entries ADD COLUMN physically_empty INTEGER NOT NULL DEFAULT 0")
            if "scan_state" not in columns:
                db.execute("ALTER TABLE entries ADD COLUMN scan_state TEXT NOT NULL DEFAULT 'indexed'")
                db.execute("ALTER TABLE entries ADD COLUMN size_known INTEGER NOT NULL DEFAULT 1")
            row = db.execute("SELECT value FROM index_preferences WHERE key='exclusions'").fetchone()
            self._custom = json.loads(row[0]) if row else []
            policy = db.execute("SELECT value FROM index_preferences WHERE key='windows_access_policy'").fetchone()
            draft_queue = db.execute("SELECT 1 FROM index_preferences WHERE key='windows_access_rebuild_queue'").fetchone()
            if not policy:
                # Recheck the listing when opened, or on the next explicit rescan.
                db.execute("""UPDATE entries SET scan_state='legacy', size_known=0
                              WHERE kind='folder' AND physically_empty=0""")
                for path in self._custom:
                    db.execute("UPDATE entries SET scan_state='excluded',size_known=0 WHERE path=?", (path,))
            if policy == ("1",) or draft_queue:
                self._prune_draft_inventory(db)
                db.execute("DELETE FROM index_preferences WHERE key='windows_access_rebuild_queue'")
            if policy != ("2",):
                db.execute("INSERT OR REPLACE INTO index_preferences VALUES ('windows_access_policy','2')")
            roots = [r[0] for r in db.execute("SELECT path FROM roots")]
            db.commit()
            self._requested = self._read_requests(db)
        self._lock = threading.RLock()
        self._signal = threading.Condition(self._lock)
        self._stopping = False
        self._cancelled = False
        self._paused = False
        self._worker = None
        self._watch = {}
        self._pending = {}
        self._last_event = 0.0
        self._first_event = 0.0
        self._status = dict(state="idle", path="", deep=False, count=0, errors=0, message="", current="",
                            watch_errors=0, revision=0, finished=0.0)
        for root in roots:
            self._watch_root(root)
        self._scheduler = threading.Thread(target=self._schedule, daemon=True, name="FileOS change queue")
        self._scheduler.start()

    def _protected(self, path):
        if _inside(path, self._state_dir):
            return True
        return any(part in EXCLUDED_NAMES or part == ".env" or part.startswith(".env.")
                   or part.endswith(SECRET_EXTS) or part.startswith("ntuser.dat.")
                   for part in path[3:].casefold().split("\\"))

    def _excluded(self, path):
        return self._protected(path) or any(_inside(path, root) for root in self._custom)

    def _prune_draft_inventory(self, db):
        # The development schema indexed sensitive names and descendants of
        # junctions. Apply the release policy before any reader sees that cache.
        overlays = [name for name, in db.execute("""SELECT name FROM sqlite_schema WHERE type='table'
                     AND name IN ('file_notes','file_tags','members','relations')""")]

        def overlay_count():
            return sum(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in overlays)

        original_count = overlay_count()
        db.create_function("protected_path", 1, self._protected)
        for table in ("entries", "roots", "full_scan_queue"):
            db.execute(f"DELETE FROM {table} WHERE protected_path(path)")
        boundaries = {p for p, in db.execute(
            "SELECT path FROM entries WHERE kind='folder' AND attrs & ?", (UNSAFE_ATTRS,))}
        # A separately selected root may have an alias *above* its first stored row.
        selected = list(db.execute("SELECT path FROM roots UNION SELECT path FROM full_scan_queue"))
        for path, in selected:
            try:
                with _guard(ntpath.dirname(path), directory=True):
                    pass
            except MetadataOnly:
                boundaries.add(path)
                db.execute("DELETE FROM entries WHERE path=?", (path,))
            except (OSError, ValueError):
                pass  # Keep the previous snapshot of a disconnected drive.
        for boundary in boundaries:
            prefix = boundary.rstrip("\\") + "\\"
            upper = prefix[:-1] + "]"
            db.execute("DELETE FROM entries WHERE path<>? AND path>=? AND path<?", (boundary, prefix, upper))
            for table in ("roots", "full_scan_queue"):
                db.execute(f"DELETE FROM {table} WHERE path=? OR (path>=? AND path<?)", (boundary, prefix, upper))
        db.execute("""UPDATE entries SET scan_state=CASE WHEN attrs & ? THEN 'offline' ELSE 'link' END,
                      size_known=0,size=0,total_size=0,enumerated=0,physically_empty=0,
                      child_files=0,child_folders=0 WHERE attrs & ?""", (UNSAFE_ATTRS & ~0x400, UNSAFE_ATTRS))
        folders = (p for p, in db.execute("SELECT path FROM entries WHERE kind='folder' ORDER BY length(path) DESC"))
        self._recount(db, folders, ordered=True)
        if overlay_count() < original_count:
            # A separate reader sees the pre-migration snapshot in the WAL.
            # If copying fails the surrounding write transaction rolls back.
            backup = self.dbpath + ".before-index-policy-" + uuid.uuid4().hex + ".sqlite3"
            partial = backup + ".partial"
            try:
                with contextlib.closing(_db(self.dbpath)) as original, contextlib.closing(sqlite3.connect(partial)) as dest:
                    original.backup(dest)
                os.rename(partial, backup)
            finally:
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(partial)

    @staticmethod
    def _read_requests(db):
        return [row[0] for row in db.execute("SELECT path FROM full_scan_queue ORDER BY requested, path")]

    @staticmethod
    def _remove_requests(db, root):
        prefix = root.rstrip("\\") + "\\"
        db.execute("DELETE FROM full_scan_queue WHERE path=? OR (path>=? AND path<?)",
                   (root, prefix, prefix[:-1] + "]"))

    def _allowed(self, path):
        path = _normal(path)
        if self._excluded(path):
            raise PermissionError("This location is excluded from the inventory.")
        return path

    def validate_path(self, path, content=False):
        path = self._allowed(path)
        with _guard(path):
            return path

    @contextlib.contextmanager
    def guard_directory(self, path):
        path = self._allowed(path)
        with _guard(path, directory=True):
            yield path

    def safe_open(self, path):
        """Return a read-only local file descriptor, holding off writers for its lifetime."""
        path = self._allowed(path)
        # Check metadata on the final item before requesting content access. The
        # first handle pins that item in place through acquisition of the reader.
        with _guard(path):
            h = _open_handle(path, access=0x80000000, share=1)
            try:
                fd = msvcrt.open_osfhandle(h, os.O_RDONLY | os.O_BINARY)
            except BaseException:
                _close(h)
                raise
            try:
                return os.fdopen(fd, "rb")
            except BaseException:
                os.close(fd)
                raise

    def drives(self):
        result, mask = [], _drive_mask()
        for letter in range(26):
            if not mask & (1 << letter):
                continue
            path = chr(65 + letter) + ":\\"
            kind = _drive_type(path)
            if kind not in (2, 3):  # do not interrogate network drives
                continue
            available, total, free = (ctypes.c_ulonglong() for _ in range(3))
            ok = _disk_space(path, ctypes.byref(available), ctypes.byref(total), ctypes.byref(free))
            result.append(dict(path=path, name=path[:2], type="fixed" if kind == 3 else "removable",
                               total=total.value if ok else 0, free=free.value if ok else 0))
        return result

    def get_exclusions(self):
        return list(self._custom)

    def set_exclusions(self, paths):
        if not isinstance(paths, list):
            raise ValueError("Provide a list of absolute file or folder paths.")
        paths = list({ntpath.normcase(p): p for p in map(_normal, paths)}.values())
        with self._lock, contextlib.closing(_db(self.dbpath)) as db:
            if self._busy():
                raise RuntimeError("Finish or cancel the current scan before changing exclusions.")
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR REPLACE INTO index_preferences VALUES ('exclusions', ?)", (json.dumps(paths),))
            for p in paths:
                self._remove_requests(db, p)
                prefix = p.rstrip("\\") + "\\"
                db.execute("""DELETE FROM entries WHERE path<>? AND substr(path,1,?)=? COLLATE NOCASE
                              AND path NOT IN (SELECT path FROM roots)""", (p, len(prefix), prefix))
                # Retain the boundary row (including an explicitly excluded file)
                # and any selected root so it can be re-included in Settings.
                db.execute("""UPDATE entries SET scan_state='excluded', size_known=0, size=0,total_size=0,
                              child_files=0,child_folders=0,enumerated=0,physically_empty=0 WHERE path=? OR path IN
                              (SELECT path FROM roots WHERE substr(path,1,?)=? COLLATE NOCASE)""", (p,len(prefix),prefix))
            if paths:
                self._recount(db, {a for p in paths for a in _ancestors(ntpath.dirname(p))})
            db.commit()
            self._custom = paths
            self._requested = self._read_requests(db)
            roots = [r[0] for r in db.execute("SELECT path FROM roots")]
            self._sync_watchers(roots)
            for root in roots:
                self._queue(root, root, True)
        return paths

    def status(self):
        with self._lock:
            result = self._status.copy()
            active_deep = self._busy() and result["deep"]
            result["queued"] = [p for p in self._requested if not active_deep or not _inside(p, result["path"])]
            return result

    def refresh_legacy_folder(self, path):
        """Publish only the opened legacy listing, even during a background rebuild."""
        if not path:
            return
        with contextlib.closing(_db(self.dbpath)) as db:
            row = db.execute("SELECT scan_state FROM entries WHERE path=? AND kind='folder'", (path,)).fetchone()
            if row != ("legacy",):
                return
            with self._lock:
                if self._stopping or self._paused or self._excluded(path):
                    return
            db.execute("ATTACH DATABASE ':memory:' AS stage")
            try:
                self._scan_attached(db, _normal(path), deep=False, explicit=False, direct_only=True)
            except (OSError, ValueError):
                return  # Disconnected volumes retain their last snapshot.
            with self._lock:
                self._status["revision"] += 1

    def _busy(self):
        return self._status["state"] in ("scanning", "paused")

    def start(self, path):
        path = self._allowed(path)
        try:
            attrs = _inventory_stat(path).st_file_attributes
            if not attrs & DIRECTORY:
                raise NotADirectoryError(path)
            if _metadata_only_state(attrs):
                raise MetadataOnly("Links, offline items and cloud placeholders are metadata-only.")
        except MetadataOnly:
            raise
        except PermissionError:
            pass  # Retain the selected boundary when its metadata is unavailable.
        requested = time.time()
        with self._signal:
            if self._stopping:
                raise RuntimeError("Indexer is shutting down.")
            if any(_inside(path, pending) for pending in self._requested):
                if not self._busy():
                    self._launch_requested()
                return self.status()
            covering_job = self._active_job if self._busy() and self._status["deep"] and _inside(path, self._status["path"]) else None
        # A long stage can coexist with this independent short write. Never
        # hold the state lock while waiting for an inventory commit.
        with contextlib.closing(_db(self.dbpath)) as db:
            while True:
                try:
                    db.execute("BEGIN IMMEDIATE")
                    break
                except sqlite3.OperationalError as exc:
                    if exc.sqlite_errorcode != sqlite3.SQLITE_BUSY or self._stopping:
                        raise
            covered = any(_inside(path, r[0]) for r in db.execute("SELECT path FROM roots WHERE scanned>=?", (requested,)))
            if covering_job and not covered:
                covered = db.execute("SELECT value FROM index_preferences WHERE key='last_completed_deep_job'").fetchone() == (covering_job,)
            if not covered and not any(_inside(path, pending) for pending in self._read_requests(db)):
                self._remove_requests(db, path)
                db.execute("INSERT INTO full_scan_queue VALUES(?,?)", (path, requested))
            db.commit()
            with self._signal:
                self._requested = self._read_requests(db)
                if not self._stopping and not self._busy() and self._requested:
                    self._launch_requested()
                self._signal.notify_all()
                return self.status()

    def _launch_requested(self):
        path = self._requested[0]
        # Changes already waiting are covered by this traversal. Changes
        # received after it starts still get their own reconciliation.
        for key in list(self._pending):
            if _inside(key[1], path):
                self._pending.pop(key)
        if not any(_inside(path, root) for root in self._watch):
            self._watch_root(path)
        self._launch(path, True, True)

    def _launch(self, path, deep, explicit):
        self._paused = self._cancelled = False
        self._active_job = uuid.uuid4().hex
        self._status.update(state="scanning", path=path, deep=deep, count=0, errors=0, current=path,
                            message="Indexing" if explicit else "Updating changed folders")
        self._worker = threading.Thread(target=self._run, args=(path, deep, explicit), daemon=True,
                                        name="FileOS index worker")
        self._worker.start()

    def pause(self):
        with self._signal:
            if self._status["state"] == "scanning":
                self._paused = True
                self._status.update(state="paused", message="Scan paused")
            return self.status()

    def resume(self):
        with self._signal:
            if self._paused:
                self._paused = False
                self._status.update(state="scanning", message="Indexing")
                self._signal.notify_all()
            return self.status()

    def cancel(self):
        with self._signal:
            if self._busy():
                self._cancelled = True
                self._paused = False
                self._status.update(message="Cancelling scan")
                self._signal.notify_all()
                root = self._status["path"] if self._status["deep"] else None
            else:
                root = None
        if root:
            with contextlib.closing(_db(self.dbpath)) as db:
                self._remove_requests(db, root)
                with self._signal:
                    self._requested = self._read_requests(db)
        return self.status()

    def _checkpoint(self):
        with self._signal:
            while self._paused and not self._cancelled and not self._stopping:
                self._signal.wait()
            if self._stopping or self._cancelled:
                raise Cancelled()

    def _run(self, root, deep, explicit):
        outcome, message = "complete", "Inventory up to date"
        try:
            with contextlib.closing(_db(self.dbpath)) as db:
                self._scan(db, root, deep, explicit)
        except Cancelled:
            outcome, message = "cancelled", "Scan cancelled. Previous inventory retained."
        except Exception as exc:
            outcome, message = "error", str(exc)
        finally:
            with contextlib.closing(_db(self.dbpath)) as db:
                # A user cancel or an unrecoverable failure consumes this
                # request. Shutdown leaves it durable for the next session.
                if deep and outcome != "complete" and not self._stopping:
                    self._remove_requests(db, root)
                with self._signal:
                    self._requested = self._read_requests(db)
                    self._paused = False
                    self._status.update(state=outcome, message=message, current="", finished=time.time())
                    if outcome == "complete":
                        self._status["revision"] += 1
                    if not self._stopping:
                        self._sync_watchers([r[0] for r in db.execute("SELECT path FROM roots")])
                    self._signal.notify_all()

    def _scan(self, db, root, deep, explicit, direct_only=False):
        # SQLite removes its private temporary staging database when the handle closes.
        db.execute("ATTACH DATABASE '' AS stage")
        try:
            self._scan_attached(db, root, deep, explicit, direct_only)
        finally:
            db.set_progress_handler(None, 0)
            if db.in_transaction:
                db.rollback()
            db.execute("DETACH DATABASE stage")

    def _scan_attached(self, db, root, deep, explicit, direct_only):
        db.executescript("""
        PRAGMA stage.journal_mode=OFF;
        PRAGMA stage.cache_size=-32768;
        CREATE TABLE stage.seen (
          path TEXT PRIMARY KEY COLLATE NOCASE, parent TEXT COLLATE NOCASE, name TEXT, kind TEXT,
          ext TEXT, size INTEGER, created REAL, modified REAL, attrs INTEGER, scan_state TEXT
        ) WITHOUT ROWID;
        CREATE TABLE stage.listed (path TEXT PRIMARY KEY COLLATE NOCASE, ok INTEGER, empty INTEGER,
                                   scan_state TEXT) WITHOUT ROWID;
        """)
        known = _db(self.dbpath)
        try:
            db.execute("BEGIN")
            self._enumerate(db, known, root, deep, direct_only)
            db.commit()
        finally:
            known.close()
        if not direct_only:
            self._checkpoint()
            with self._lock:
                self._status["message"] = "Updating inventory totals"
        db.execute("BEGIN IMMEDIATE")
        db.set_progress_handler(lambda: int(self._stopping or (not direct_only and self._cancelled)), 10000)
        try:
            if direct_only and db.execute("SELECT scan_state FROM entries WHERE path=?", (root,)).fetchone() != ("legacy",):
                db.rollback()
                return  # A newer full scan published while this listing was read.
            # A directory replaced by a regular file no longer owns its old descendants.
            db.execute("""INSERT OR IGNORE INTO stage.listed SELECT s.path,0,0,'indexed' FROM stage.seen s
                          JOIN entries e ON e.path=s.path WHERE s.kind='file' AND e.kind='folder'""")
            # Deleted children are known only for folders actually enumerated.
            db.execute("""
            WITH RECURSIVE gone(path) AS (
             SELECT e.path FROM stage.listed l JOIN entries e ON e.parent=l.path
             WHERE l.ok>=0 AND NOT EXISTS(SELECT 1 FROM stage.seen s WHERE s.path=e.path)
             UNION ALL SELECT e.path FROM entries e JOIN gone g ON e.parent=g.path
            ) DELETE FROM entries WHERE path IN (SELECT path FROM gone)
            """)
            db.execute("""
            INSERT INTO entries (path,parent,name,kind,ext,size,created,modified,attrs,total_size,scan_state,size_known)
            SELECT path,parent,name,kind,ext,size,created,modified,attrs,size,scan_state,
                   kind='file' AND scan_state='indexed' FROM stage.seen WHERE true
            ON CONFLICT(path) DO UPDATE SET path=excluded.path,parent=excluded.parent,name=excluded.name,
              kind=excluded.kind,ext=excluded.ext,size=excluded.size,created=excluded.created,
              modified=excluded.modified,attrs=excluded.attrs,
              total_size=CASE WHEN excluded.kind='file' THEN excluded.size ELSE entries.total_size END,
              scan_state=CASE WHEN entries.kind=excluded.kind AND entries.kind='folder'
                              THEN entries.scan_state ELSE excluded.scan_state END,
              size_known=CASE WHEN entries.kind=excluded.kind AND entries.kind='folder'
                              THEN entries.size_known ELSE excluded.size_known END,
              enumerated=CASE WHEN entries.kind=excluded.kind AND entries.kind='folder'
                              THEN entries.enumerated ELSE 0 END,
              physically_empty=CASE WHEN entries.kind=excluded.kind AND entries.kind='folder'
                                    THEN entries.physically_empty ELSE 0 END,
              child_files=CASE WHEN excluded.kind='file' THEN 0 ELSE entries.child_files END,
              child_folders=CASE WHEN excluded.kind='file' THEN 0 ELSE entries.child_folders END
            WHERE entries.parent IS NOT excluded.parent OR entries.name IS NOT excluded.name OR
              entries.kind<>excluded.kind OR entries.ext<>excluded.ext OR entries.size<>excluded.size OR
              entries.created<>excluded.created OR entries.modified<>excluded.modified OR entries.attrs<>excluded.attrs
              OR (entries.kind='file' AND entries.scan_state<>excluded.scan_state)
            """)
            db.execute("""UPDATE entries SET (enumerated,physically_empty,scan_state)=(
                          SELECT max(0,ok),empty,scan_state FROM stage.listed l WHERE l.path=entries.path)
                          WHERE kind='folder' AND path IN (SELECT path FROM stage.listed)""")
            to_count = (x[0] for x in db.execute("SELECT path FROM stage.listed ORDER BY length(path) DESC"))
            self._recount(db, to_count, ordered=True)
            self._recount(db, _ancestors(ntpath.dirname(root)))
            current = [r[0] for r in db.execute("SELECT path FROM roots")]
            if explicit and not any(_inside(root, p) for p in current):
                for p in current:
                    if _inside(p, root):
                        db.execute("DELETE FROM roots WHERE path=?", (p,))
                db.execute("INSERT INTO roots VALUES(?,?)", (root, time.time()))
            if deep:
                db.execute("UPDATE roots SET scanned=? WHERE path=?", (time.time(), root))
                self._remove_requests(db, root)
                db.execute("INSERT OR REPLACE INTO index_preferences VALUES ('last_completed_deep_job',?)", (self._active_job,))
            if not direct_only:
                self._checkpoint()
            db.commit()
        except BaseException:
            db.set_progress_handler(None, 0)
            db.rollback()
            if (not direct_only and self._cancelled) or self._stopping:
                raise Cancelled()
            raise

    @staticmethod
    def _recount(db, paths, ordered=False):
        for p in paths if ordered else sorted(set(paths), key=len, reverse=True):
            db.execute("""UPDATE entries SET (total_size, child_files, child_folders, size_known)=(
                         SELECT coalesce(sum(total_size),0),count(*) FILTER (WHERE kind='file'),
                                count(*) FILTER (WHERE kind='folder'),
                                entries.scan_state='indexed' AND coalesce(min(child.size_known),1)
                         FROM entries child WHERE child.parent=?
                         ) WHERE path=? AND kind='folder'""", (p, p))

    def _enumerate(self, db, known, root, deep, direct_only=False):
        self._allowed(root)
        parent = ntpath.dirname(root)
        parent = None if parent == root else parent
        try:
            root_row = self._entry(root, parent, _inventory_stat(root))
        except MetadataOnly:
            raise  # Never publish rows reached through an uninspectable ancestor.
        except PermissionError:
            root_row = self._unavailable_row(known, root, parent, True, "unreadable")
        if root_row[3] != "folder":
            raise NotADirectoryError(root)
        batch = [root_row]
        stack = [root]
        root_state = _metadata_only_state(root_row[8])
        if root_state:
            db.execute("INSERT INTO stage.listed VALUES(?,0,0,?)", (root, root_state))
            stack.clear()
        count, errors = 1, 0
        while stack:
            if not direct_only:
                self._checkpoint()
            folder = stack.pop()
            empty = True
            complete = True
            try:
                with _guard(folder, directory=True), os.scandir(_long(folder)) as children:
                    for ent in children:
                        path = ntpath.join(folder, ent.name)
                        if self._protected(path):
                            empty = False  # The folder is physically nonempty.
                            continue
                        omitted = any(_inside(path, root) for root in self._custom)
                        try:
                            st = ent.stat(follow_symlinks=False)
                            row = self._entry(path, folder, st)
                        except FileNotFoundError:
                            continue
                        except OSError:
                            try:
                                is_dir = ent.is_dir(follow_symlinks=False)
                            except OSError:
                                is_dir = None
                            state = "excluded" if omitted else "unreadable"
                            row = self._unavailable_row(known, path, folder, is_dir, state)
                            if row[3] == "folder":
                                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,?,0,?)",
                                           (path, 0 if omitted else -1, state))
                            if not omitted:
                                errors += 1
                                complete = False
                        else:
                            state = "excluded" if omitted else _metadata_only_state(st.st_file_attributes)
                            if state:
                                row = self._unmeasured(row, state)
                                if row[3] == "folder":
                                    db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,0,0,?)", (path, state))
                            elif row[3] == "file":
                                try:
                                    # The parent is pinned. Probe read-data permission
                                    # without reading content or following a replacement link.
                                    _close(_open_handle(path, access=1 | 0x80, share=7))
                                except FileNotFoundError:
                                    continue
                                except OSError:
                                    row = self._unmeasured(row, "unreadable")
                                    errors += 1
                            elif not direct_only and (deep or not known.execute(
                                    "SELECT 1 FROM entries WHERE path=? AND kind='folder' AND enumerated=1", (path,)
                            ).fetchone()):
                                stack.append(path)
                        batch.append(row)
                        empty = False
                        count += 1
                        if len(batch) >= 512:
                            self._flush(db, batch)
                            if not direct_only:
                                self._checkpoint()
                                with self._lock:
                                    self._status.update(count=count, errors=errors, current=folder)
                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,1,?,?)",
                           (folder,int(empty),"indexed" if complete else "partial"))
            except MetadataOnly:
                # A directory or its ancestor changed after its listing was staged.
                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,0,0,'link')", (folder,))
            except OSError:
                errors += 1
                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,-1,0,'unreadable')", (folder,))
            if not direct_only:
                with self._lock:
                    self._status.update(count=count, errors=errors, current=folder)
        self._flush(db, batch)

    @staticmethod
    def _unmeasured(row, state):
        return row[:5] + (0,) + row[6:9] + (state,)

    def _unavailable_row(self, known, path, parent, is_dir, state):
        previous = known.execute("""SELECT path,parent,name,kind,ext,size,created,modified,attrs,scan_state
                                    FROM entries WHERE path=?""", (path,)).fetchone()
        if previous and (is_dir is None or (previous[3] == "folder") == is_dir):
            return self._unmeasured(previous, state)
        name = ntpath.basename(path) or path
        return (path, parent, name, "folder" if is_dir else "file", "" if is_dir else ntpath.splitext(name)[1][1:].lower(),
                0, 0, 0, DIRECTORY if is_dir else 0, state)

    @staticmethod
    def _flush(db, batch):
        db.executemany("INSERT OR REPLACE INTO stage.seen VALUES(?,?,?,?,?,?,?,?,?,?)", batch)
        batch.clear()

    @staticmethod
    def _entry(path, parent, st):
        name = ntpath.basename(path) or path
        folder = bool(st.st_file_attributes & DIRECTORY)
        return (path, parent, name, "folder" if folder else "file",
                "" if folder else ntpath.splitext(name)[1][1:].lower(), 0 if folder else st.st_size,
                getattr(st, "st_birthtime", st.st_ctime), st.st_mtime, st.st_file_attributes,
                "legacy" if folder else "indexed")

    def _queue(self, root, folder, deep):
        with self._signal:
            if self._stopping or root not in self._watch or self._excluded(folder):
                return
            if not self._pending:
                self._first_event = time.monotonic()
            key = (root, folder)
            self._pending[key] = self._pending.get(key, False) or deep
            if len(self._pending) > 2000:
                roots = {k[0] for k in self._pending}
                self._pending = {(r, r): True for r in roots}
            self._last_event = time.monotonic()
            self._signal.notify_all()

    def _schedule(self):
        while True:
            with self._signal:
                if self._stopping:
                    return
                if self._requested and not self._busy():
                    self._launch_requested()
                    continue
                now = time.monotonic()
                ready = self._pending and (now-self._last_event >= 1.2 or now-self._first_event >= 7.0)
                if self._busy() or not ready:
                    self._signal.wait(timeout=0.7)
                    continue
                (root, folder), deep = next(iter(self._pending.items()))
                self._pending.pop((root, folder))
                if root not in self._watch:
                    continue
                # A deleted directory is reconciled by the nearest existing parent.
                while folder != root:
                    try:
                        if not _inventory_stat(folder).st_file_attributes & DIRECTORY:
                            raise NotADirectoryError(folder)
                        break
                    except (FileNotFoundError, NotADirectoryError):
                        folder = ntpath.dirname(folder)
                    except OSError:
                        break  # Recheck this visible but possibly unreadable directory.
                if _inside(folder, root) and not self._excluded(folder):
                    self._launch(folder, deep, False)

    def _watch_root(self, root):
        with self._lock:
            if self._stopping or root in self._watch or self._excluded(root):
                return
            stop = threading.Event()
            thread = threading.Thread(target=self._monitor, args=(root, stop), daemon=True,
                                      name="FileOS directory notifications")
            self._watch[root] = (stop, thread)
            thread.start()

    def _sync_watchers(self, roots):
        for root in list(self._watch):
            if root not in roots or self._excluded(root):
                stop, _ = self._watch.pop(root)
                stop.set()
                for key in list(self._pending):
                    if key[0] == root:
                        self._pending.pop(key)
        for root in roots:
            self._watch_root(root)

    def _monitor(self, root, stop):
        first_failure = True
        while not stop.is_set():
            try:
                self._listen(root, stop, recovered=not first_failure)
                return
            except (OSError, ValueError):
                if first_failure:
                    with self._lock:
                        self._status["watch_errors"] += 1
                    first_failure = False
                if stop.wait(15):
                    return

    def _listen(self, root, stop, recovered):
        # Overlapped I/O allows clean cancellation without writing to the watched tree.
        with _guard(self._allowed(root), directory=True):
            h = _create(_long(root), 1, 7, None, 3, OPEN_FLAGS | 0x40000000, None)
            if h == INVALID or h is None:
                raise ctypes.WinError(ctypes.get_last_error())
        event = _event(None, True, False, None)
        if not event:
            _close(h)
            raise ctypes.WinError(ctypes.get_last_error())
        buffer = ctypes.create_string_buffer(32768)
        try:
            if recovered:
                self._queue(root, root, True)
            while not stop.is_set():
                ov = Overlapped(event=event)
                n = wt.DWORD()
                if not _read_changes(h, buffer, len(buffer), True, 0x15f, None, ctypes.byref(ov), None):
                    raise ctypes.WinError(ctypes.get_last_error())
                while _wait(event, 250) == 258 and not stop.is_set():
                    pass
                if stop.is_set():
                    _cancel_io(h, ctypes.byref(ov))
                    _async_result(h, ctypes.byref(ov), ctypes.byref(n), True)
                    return
                if not _async_result(h, ctypes.byref(ov), ctypes.byref(n), False):
                    raise ctypes.WinError(ctypes.get_last_error())
                if not n.value:  # notification buffer overflow requires reconciliation
                    self._queue(root, root, True)
                    continue
                data, at = buffer.raw[:n.value], 0
                while at + 12 <= len(data):
                    following, action, length = struct.unpack_from("<III", data, at)
                    name = data[at+12:at+12+length].decode("utf-16le", errors="replace")
                    path = ntpath.join(root, name)
                    # A skipped folder's own rename/create/delete changes its
                    # visible parent's listing. _queue filters events inside it.
                    if not self._protected(path) and _inside(path, root) and (action != 3 or not self._excluded(path)):
                        self._queue(root, ntpath.dirname(path), False)
                    if not following:
                        break
                    at += following
        finally:
            _close(event)
            _close(h)

    def close(self):
        with self._signal:
            self._stopping = self._cancelled = True
            self._paused = False
            watchers = list(self._watch.values())
            for stop, _ in watchers:
                stop.set()
            self._signal.notify_all()
        self._scheduler.join()
        if self._worker:
            self._worker.join()
        for _, thread in watchers:
            thread.join()
