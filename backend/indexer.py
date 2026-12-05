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
 physically_empty INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS entries_parent ON entries(parent);
CREATE INDEX IF NOT EXISTS entries_ext ON entries(ext);
CREATE INDEX IF NOT EXISTS entries_size ON entries(size) WHERE kind='file';
CREATE INDEX IF NOT EXISTS entries_modified ON entries(modified);
CREATE INDEX IF NOT EXISTS entries_created ON entries(created);
CREATE TABLE IF NOT EXISTS roots (path TEXT PRIMARY KEY COLLATE NOCASE, scanned REAL NOT NULL);
CREATE TABLE IF NOT EXISTS index_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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


def _open_handle(path, access=0x80, share=3, flags=OPEN_FLAGS, folder=False):
    h = _create(_long(path), access, share, None, 3, flags, None)
    if h == INVALID or h is None:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        info = FileInfo()
        if not _info(h, ctypes.byref(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        if info.attrs & UNSAFE_ATTRS:
            raise PermissionError("Links, offline items and cloud placeholders are metadata-only.")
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
            if "physically_empty" not in {r[1] for r in db.execute("PRAGMA table_info(entries)")}:
                db.execute("ALTER TABLE entries ADD COLUMN physically_empty INTEGER NOT NULL DEFAULT 0")
            row = db.execute("SELECT value FROM index_preferences WHERE key='exclusions'").fetchone()
            self._custom = json.loads(row[0]) if row else []
            roots = [r[0] for r in db.execute("SELECT path FROM roots")]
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
        self._status = dict(state="idle", path="", count=0, errors=0, message="", current="",
                            watch_errors=0, revision=0, finished=0.0)
        for root in roots:
            self._watch_root(root)
        self._scheduler = threading.Thread(target=self._schedule, daemon=True, name="FileOS change queue")
        self._scheduler.start()

    def _excluded(self, path):
        if _inside(path, self._state_dir) or any(_inside(path, root) for root in self._custom):
            return True
        parts = path[3:].casefold().split("\\")
        for part in parts:
            if (part in EXCLUDED_NAMES or part == ".env" or part.startswith(".env.")
                    or part.endswith(SECRET_EXTS) or part.startswith("ntuser.dat.")):
                return True
        return False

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
            raise ValueError("Provide a list of absolute directory paths.")
        paths = list(dict.fromkeys(_normal(p) for p in paths))
        with self._lock, contextlib.closing(_db(self.dbpath)) as db:
            if self._busy():
                raise RuntimeError("Finish or cancel the current scan before changing exclusions.")
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR REPLACE INTO index_preferences VALUES ('exclusions', ?)", (json.dumps(paths),))
            for p in paths:
                prefix = p.rstrip("\\") + "\\"
                db.execute("DELETE FROM entries WHERE path=? OR substr(path,1,?)=? COLLATE NOCASE",
                           (p, len(prefix), prefix))
                db.execute("DELETE FROM roots WHERE path=? OR substr(path,1,?)=? COLLATE NOCASE",
                           (p, len(prefix), prefix))
            if paths:
                self._recount(db, {a for p in paths for a in _ancestors(ntpath.dirname(p))})
            db.commit()
            self._custom = paths
            roots = [r[0] for r in db.execute("SELECT path FROM roots")]
            self._sync_watchers(roots)
            for root in roots:
                self._queue(root, root, True)
        return paths

    def status(self):
        with self._lock:
            return self._status.copy()

    def _busy(self):
        return self._status["state"] in ("scanning", "paused")

    def start(self, path):
        path = self._allowed(path)
        with _guard(path, directory=True), self._lock:
            if self._busy():
                raise RuntimeError("A scan is already running.")
            if self._stopping:
                raise RuntimeError("Indexer is shutting down.")
            # Start watching before enumeration so edits during scanning get a follow-up.
            if not any(_inside(path, root) for root in self._watch):
                self._watch_root(path)
            self._launch(path, True, True)
            return self.status()

    def _launch(self, path, deep, explicit):
        self._paused = self._cancelled = False
        self._status.update(state="scanning", path=path, count=0, errors=0, current=path,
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
            with self._signal:
                self._paused = False
                self._status.update(state=outcome, message=message, current="", finished=time.time())
                if outcome == "complete":
                    self._status["revision"] += 1
                if not self._stopping:
                    with contextlib.closing(_db(self.dbpath)) as db:
                        self._sync_watchers([r[0] for r in db.execute("SELECT path FROM roots")])
                self._signal.notify_all()

    def _scan(self, db, root, deep, explicit):
        db.executescript("""
        ATTACH DATABASE '' AS stage;
        CREATE TABLE stage.seen (
          path TEXT PRIMARY KEY COLLATE NOCASE, parent TEXT COLLATE NOCASE, name TEXT, kind TEXT,
          ext TEXT, size INTEGER, created REAL, modified REAL, attrs INTEGER
        ) WITHOUT ROWID;
        CREATE TABLE stage.listed (path TEXT PRIMARY KEY COLLATE NOCASE, ok INTEGER, empty INTEGER) WITHOUT ROWID;
        """)
        known = _db(self.dbpath)
        try:
            db.execute("BEGIN")
            self._enumerate(db, known, root, deep)
            db.commit()
        finally:
            known.close()
        self._checkpoint()
        with self._lock:
            self._status["message"] = "Updating inventory totals"
        db.execute("BEGIN IMMEDIATE")
        db.set_progress_handler(lambda: int(self._stopping or self._cancelled), 10000)
        try:
            # A directory replaced by a regular file no longer owns its old descendants.
            db.execute("""INSERT OR IGNORE INTO stage.listed SELECT s.path,0,0 FROM stage.seen s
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
            INSERT INTO entries (path,parent,name,kind,ext,size,created,modified,attrs,total_size)
            SELECT path,parent,name,kind,ext,size,created,modified,attrs,size FROM stage.seen WHERE true
            ON CONFLICT(path) DO UPDATE SET path=excluded.path,parent=excluded.parent,name=excluded.name,
              kind=excluded.kind,ext=excluded.ext,size=excluded.size,created=excluded.created,
              modified=excluded.modified,attrs=excluded.attrs,
              total_size=CASE WHEN excluded.kind='file' THEN excluded.size ELSE entries.total_size END,
              child_files=CASE WHEN excluded.kind='file' THEN 0 ELSE entries.child_files END,
              child_folders=CASE WHEN excluded.kind='file' THEN 0 ELSE entries.child_folders END
            WHERE entries.parent IS NOT excluded.parent OR entries.name IS NOT excluded.name OR
              entries.kind<>excluded.kind OR entries.ext<>excluded.ext OR entries.size<>excluded.size OR
              entries.created<>excluded.created OR entries.modified<>excluded.modified OR entries.attrs<>excluded.attrs
            """)
            db.execute("""UPDATE entries SET (enumerated,physically_empty)=(
                          SELECT max(0,ok),empty FROM stage.listed l WHERE l.path=entries.path)
                          WHERE path IN (SELECT path FROM stage.listed)""")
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
            self._checkpoint()
            db.commit()
        except BaseException:
            db.set_progress_handler(None, 0)
            db.rollback()
            if self._cancelled or self._stopping:
                raise Cancelled()
            raise

    @staticmethod
    def _recount(db, paths, ordered=False):
        for p in paths if ordered else sorted(set(paths), key=len, reverse=True):
            db.execute("""UPDATE entries SET (total_size, child_files, child_folders)=(
                         SELECT coalesce(sum(total_size),0),count(*) FILTER (WHERE kind='file'),
                                count(*) FILTER (WHERE kind='folder') FROM entries WHERE parent=?
                         ) WHERE path=? AND kind='folder'""", (p, p))

    def _enumerate(self, db, known, root, deep):
        with _guard(root, directory=True):
            stat = os.stat(_long(root), follow_symlinks=False)
        parent = ntpath.dirname(root)
        batch = [self._entry(root, None if parent == root else parent, stat)]
        stack = [root]
        count, errors = 1, 0
        while stack:
            self._checkpoint()
            folder = stack.pop()
            empty = True
            try:
                with _guard(folder, directory=True), os.scandir(_long(folder)) as children:
                    for ent in children:
                        empty = False
                        path = ntpath.join(folder, ent.name)
                        if self._excluded(path):
                            continue
                        try:
                            st = ent.stat(follow_symlinks=False)
                        except OSError:
                            errors += 1
                            # Retain previously recorded metadata if this item is inaccessible.
                            db.execute("""INSERT OR IGNORE INTO stage.seen SELECT path,parent,name,kind,ext,size,
                                       created,modified,attrs FROM main.entries WHERE path=?""", (path,))
                            continue
                        row = self._entry(path, folder, st)
                        batch.append(row)
                        count += 1
                        if row[3] == "folder":
                            if st.st_file_attributes & UNSAFE_ATTRS:
                                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,0,0)", (path,))
                            elif deep or not known.execute(
                                "SELECT 1 FROM entries WHERE path=? AND kind='folder' AND enumerated=1", (path,)
                            ).fetchone():
                                stack.append(path)
                        if len(batch) >= 512:
                            self._checkpoint()
                            self._flush(db, batch)
                            with self._lock:
                                self._status.update(count=count, errors=errors, current=folder)
                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,1,?)", (folder,int(empty)))
            except OSError:
                if folder == root:
                    raise
                errors += 1
                db.execute("INSERT OR REPLACE INTO stage.listed VALUES(?,-1,0)", (folder,))
            with self._lock:
                self._status.update(count=count, errors=errors, current=folder)
        self._flush(db, batch)

    @staticmethod
    def _flush(db, batch):
        db.executemany("INSERT OR REPLACE INTO stage.seen VALUES(?,?,?,?,?,?,?,?,?)", batch)
        batch.clear()

    @staticmethod
    def _entry(path, parent, st):
        name = ntpath.basename(path) or path
        folder = bool(st.st_file_attributes & DIRECTORY)
        return (path, parent, name, "folder" if folder else "file",
                "" if folder else ntpath.splitext(name)[1][1:].lower(), 0 if folder else st.st_size,
                getattr(st, "st_birthtime", st.st_ctime), st.st_mtime, st.st_file_attributes)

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
                        with _guard(folder, directory=True):
                            break
                    except (OSError, ValueError):
                        folder = ntpath.dirname(folder)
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
            if root not in roots:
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
        with _guard(root, directory=True):
            h = _open_handle(root, 1, 7, OPEN_FLAGS | 0x40000000, folder=True)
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
                if not _read_changes(h, buffer, len(buffer), True, 0x5f, None, ctypes.byref(ov), None):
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
                    following, _, length = struct.unpack_from("<III", data, at)
                    name = data[at+12:at+12+length].decode("utf-16le", errors="replace")
                    path = ntpath.join(root, name)
                    if _inside(path, root) and not self._excluded(path):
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
