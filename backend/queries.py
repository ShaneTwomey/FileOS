"""Local catalog queries, organizational overlays and inventory exports."""

from __future__ import annotations

import base64
import csv
import ctypes
import datetime as dt
import hashlib
import json
import ntpath
import msvcrt
import os
import re
import sqlite3
import tempfile
import threading
import time
from collections import defaultdict
from contextlib import closing, contextmanager


SCHEMA = """
CREATE INDEX IF NOT EXISTS q_entries_size ON entries(kind,size);
CREATE INDEX IF NOT EXISTS q_entries_modified ON entries(kind,modified);
CREATE INDEX IF NOT EXISTS q_entries_created ON entries(kind,created);
CREATE INDEX IF NOT EXISTS q_entries_total ON entries(kind,total_size);
CREATE TABLE IF NOT EXISTS file_notes (
    path TEXT PRIMARY KEY COLLATE NOCASE, note TEXT NOT NULL DEFAULT '',
    bookmarked INTEGER NOT NULL DEFAULT 0, FOREIGN KEY(path) REFERENCES entries(path) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS file_tags (
    path TEXT COLLATE NOCASE, tag TEXT COLLATE NOCASE, PRIMARY KEY(path,tag),
    FOREIGN KEY(path) REFERENCES entries(path) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS q_tags ON file_tags(tag,path);
CREATE TABLE IF NOT EXISTS collections (
    name TEXT PRIMARY KEY COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS members (
    path TEXT COLLATE NOCASE, name TEXT COLLATE NOCASE, PRIMARY KEY(path,name),
    FOREIGN KEY(path) REFERENCES entries(path) ON DELETE CASCADE,
    FOREIGN KEY(name) REFERENCES collections(name) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS q_members ON members(name,path);
CREATE TABLE IF NOT EXISTS relations (
    a TEXT COLLATE NOCASE, b TEXT COLLATE NOCASE, PRIMARY KEY(a,b),
    FOREIGN KEY(a) REFERENCES entries(path) ON DELETE CASCADE,
    FOREIGN KEY(b) REFERENCES entries(path) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS q_relations_b ON relations(b);
CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS dup_hashes (
    path TEXT PRIMARY KEY COLLATE NOCASE, digest TEXT, size INTEGER, modified REAL,
    signature TEXT, dirty INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(path) REFERENCES entries(path) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS q_dup_hash ON dup_hashes(digest,size);
CREATE INDEX IF NOT EXISTS q_dup_dirty ON dup_hashes(path) WHERE dirty=1;
CREATE TABLE IF NOT EXISTS dup_run (id INTEGER PRIMARY KEY CHECK (id=1), summary TEXT);
CREATE TRIGGER IF NOT EXISTS q_invalidate_edited_hash
AFTER UPDATE OF size,created,modified,kind,attrs ON entries
WHEN OLD.kind='file' AND (OLD.size<>NEW.size OR OLD.created<>NEW.created OR OLD.modified<>NEW.modified
     OR OLD.kind<>NEW.kind OR OLD.attrs<>NEW.attrs)
BEGIN
    DELETE FROM dup_hashes WHERE path=OLD.path;
END;
DROP TRIGGER IF EXISTS q_invalidate_reconciled_hashes;
CREATE TRIGGER IF NOT EXISTS q_recheck_reconciled_hashes
AFTER UPDATE OF enumerated ON entries
WHEN NEW.kind='folder' AND EXISTS(SELECT 1 FROM dup_hashes LIMIT 1)
BEGIN
    UPDATE dup_hashes SET dirty=1 WHERE path IN (SELECT path FROM entries WHERE parent=NEW.path);
END;
CREATE TRIGGER IF NOT EXISTS q_invalidate_unreachable_hashes
AFTER UPDATE OF enumerated ON entries
WHEN NEW.kind='folder' AND NEW.enumerated<>1 AND EXISTS(SELECT 1 FROM dup_hashes LIMIT 1)
BEGIN
    DELETE FROM dup_hashes WHERE path>=rtrim(NEW.path,char(92))||char(92)
                            AND path<rtrim(NEW.path,char(92))||']';
END;
"""


def page(args, default=100):
    return max(0, int(args.get("offset") or 0)), max(1, min(500, int(args.get("limit") or default)))


def descendant_range(path):
    # The separator is an ASCII backslash. Incrementing it gives a half-open
    # indexed range, including drive roots, without wildcard expansion.
    base = str(path).rstrip("\\/") + "\\"
    return base, base[:-1] + "]"


def scoped(column, path):
    if not path:
        return "1", []
    lower, upper = descendant_range(path)
    return f"({column} = ? OR ({column} >= ? AND {column} < ?))", [path, lower, upper]


def parse_date(value, before):
    try:
        return float(value), "<=" if before else ">="
    except (ValueError, TypeError):
        moment = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if before and len(str(value)) == 10:
            return (moment + dt.timedelta(days=1)).timestamp(), "<"
        return moment.timestamp(), "<=" if before else ">="


def strings(value):
    if not isinstance(value, list) or len(value) > 250:
        raise ValueError("Use a list with up to 250 names.")
    values = {}
    for raw in value:
        if not isinstance(raw, str) or len(raw.strip()) > 256:
            raise ValueError("Names must contain at most 256 characters.")
        name = raw.strip()
        if name:
            values.setdefault(name.casefold(), name)
    return list(values.values())


def wire_timestamp(value):
    try:
        return dt.datetime.fromtimestamp(value, tz=dt.timezone.utc).isoformat()
    except (ValueError, OSError, OverflowError):
        return str(value)


class Queries:
    def __init__(self, indexer):
        self.indexer = indexer
        self.dbpath = os.fspath(indexer.dbpath)
        self.dup_lock = threading.Lock()
        self.dup_stop = threading.Event()
        self.dup_thread = None
        self.closing = False
        self.session_verified = False
        with self.connection() as db:
            columns = {row[1] for row in db.execute("PRAGMA table_info(dup_hashes)")}
            if columns and "signature" not in columns:
                db.execute("ALTER TABLE dup_hashes ADD COLUMN signature TEXT")
                db.execute("ALTER TABLE dup_hashes ADD COLUMN dirty INTEGER NOT NULL DEFAULT 1")
            db.executescript(SCHEMA)
            previous = db.execute("SELECT summary FROM dup_run WHERE id=1").fetchone()
        self.dup_progress = self._progress("idle")
        if previous:
            saved = json.loads(previous[0])
            self.dup_progress.update(state="stale",verifiedAt=saved.get("verifiedAt"),
                    message="Files may have changed while FileOS was closed. Verify again to see current matches.")

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.dbpath, timeout=15)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db

    @staticmethod
    def _progress(state):
        return dict(state=state, total=0, processed=0, skipped=0, message="",
                    confirmedGroups=0, totalGroups=0, groups=[])

    def roots(self, _):
        with self.connection() as db:
            return [dict(row) for row in db.execute("SELECT * FROM roots ORDER BY path")]

    @staticmethod
    def _require(db, path):
        row = db.execute("SELECT * FROM entries WHERE path=?", (path,)).fetchone()
        if row is None:
            raise ValueError("This path is outside the current inventory.")
        return dict(row)

    @staticmethod
    def _decorate(db, rows):
        items = [dict(r) for r in rows]
        if not items:
            return []
        paths = [r["path"] for r in items]
        marks = ",".join("?" for _ in paths)
        tags, links = defaultdict(list), defaultdict(list)
        for path, tag in db.execute(f"SELECT path,tag FROM file_tags WHERE path IN ({marks}) ORDER BY tag", paths):
            tags[path.casefold()].append(tag)
        # Query each direction independently so both use their path index.
        for own, other in (("a","b"),("b","a")):
            sql = (f"SELECT r.{own},r.{other} FROM relations r JOIN entries e "
                   f"ON e.path=r.{other} WHERE r.{own} IN ({marks})")
            for path, target in db.execute(sql, paths):
                links[path.casefold()].append(target)
        for item in items:
            key = item["path"].casefold()
            item.update(tags=tags[key], links=links[key])
        return items

    def list_entries(self, args):
        parent = args.get("parent")
        if parent:
            self.indexer.refresh_legacy_folder(parent)
        terms, params = [], []
        for field in ("parent", "kind"):
            if args.get(field):
                terms.append(f"e.{field}=?")
                params.append(args[field])
        for field in ("directory", "drive"):
            if args.get(field):
                low, high = descendant_range(args[field])
                terms.append("(e.path>=? AND e.path<? AND e.path<>?)")
                params.extend((low, high, args[field]))
        if args.get("query"):
            terms.append("(instr(lower(e.path),lower(?)) OR instr(lower(e.name),lower(?)))")
            params.extend([args["query"]] * 2)
        if args.get("ext"):
            raw = args["ext"]
            exts = raw if isinstance(raw, list) else str(raw).split(",")
            if len(exts) > 200:
                raise ValueError("Use at most 200 extension filters.")
            exts = [str(x).strip().lower().lstrip(".") for x in exts]
            terms.append("e.kind='file' AND e.ext IN (" + ",".join("?" for _ in exts) + ")")
            params.extend(exts)
        for field, op in (("minSize",">="),("maxSize","<=")):
            if args.get(field) not in (None, ""):
                terms.append(f"e.size_known=1 AND e.total_size {op} ?")
                params.append(max(0, int(args[field])))
        for attr in ("created","modified"):
            for suffix in ("After","Before"):
                value = args.get(attr + suffix)
                if value not in (None,""):
                    timestamp, op = parse_date(value, suffix == "Before")
                    terms.append(f"e.{attr}{op}?")
                    params.append(timestamp)
        for key, table, column in (("tag","file_tags","tag"),("collection","members","name")):
            if args.get(key):
                terms.append(f"e.path IN (SELECT path FROM {table} WHERE {column}=?)")
                params.append(args[key])
        if args.get("bookmarked"):
            terms.append("e.path IN (SELECT path FROM file_notes WHERE bookmarked=1)")
        where = " AND ".join(terms) or "1"
        sorts = {k: "e." + k for k in ("path","name","kind","ext","created","modified","child_files","child_folders")}
        sorts["size"] = "e.total_size"
        sort = args.get("sort") or "name"
        ordering = sorts.get(sort, "e.name") + (" COLLATE NOCASE" if sort in ("name","ext") else "")
        ordering += " DESC" if args.get("desc") else " ASC"
        if sort == "size":
            ordering = "e.size_known DESC, " + ordering
        if args.get("parent") and sort == "name":
            ordering = "e.kind DESC, " + ordering
        offset, limit = page(args)
        with self.connection() as db:
            db.execute("BEGIN")
            total = db.execute("SELECT count(*) FROM entries e WHERE " + where, params).fetchone()[0]
            rows = db.execute(f"SELECT e.* FROM entries e WHERE {where} ORDER BY {ordering},e.path LIMIT ? OFFSET ?",
                              [*params,limit,offset])
            result = {"items": self._decorate(db, rows), "total": total}
            if parent:
                folder = db.execute("SELECT scan_state FROM entries WHERE path=? AND kind='folder'", (parent,)).fetchone()
                result["folderState"] = folder[0] if folder else None
            return result

    def _detail(self, db, path):
        base = self._decorate(db,[self._require(db,path)])[0]
        note = db.execute("SELECT note,bookmarked FROM file_notes WHERE path=?", (path,)).fetchone()
        base["note"], base["bookmarked"] = (note[0],bool(note[1])) if note else ("",False)
        base["collections"] = [row[0] for row in db.execute("SELECT name FROM members WHERE path=? ORDER BY name", (path,))]
        return base

    def detail(self, args):
        with self.connection() as db:
            return self._detail(db,args["path"])

    def overlay(self, args):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            path = self._require(db,args["path"])["path"]
            for field, table, column in (("tags","file_tags","tag"),("collections","members","name")):
                if field not in args:
                    continue
                names = strings(args[field])
                if field == "collections":
                    db.executemany("INSERT OR IGNORE INTO collections(name) VALUES (?)", [(name,) for name in names])
                db.execute(f"DELETE FROM {table} WHERE path=?", (path,))
                db.executemany(f"INSERT INTO {table}(path,{column}) VALUES (?,?)",[(path,name) for name in names])
            if "note" in args or "bookmarked" in args:
                db.execute("INSERT OR IGNORE INTO file_notes(path) VALUES (?)",(path,))
            if "note" in args:
                note = args["note"]
                if not isinstance(note,str) or len(note)>200_000:
                    raise ValueError("Notes can contain up to 200,000 characters.")
                db.execute("UPDATE file_notes SET note=? WHERE path=?",(note,path))
            if "bookmarked" in args:
                db.execute("UPDATE file_notes SET bookmarked=? WHERE path=?",(bool(args["bookmarked"]),path))
            return self._detail(db,path)

    def link(self,args):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            first, second = [self._require(db,args[x])["path"] for x in ("path","target")]
            if first == second:
                raise ValueError("Choose two distinct items.")
            pair = sorted((first,second), key=lambda p:(p.casefold(),p))
            if args.get("remove"):
                db.execute("DELETE FROM relations WHERE a=? AND b=?",pair)
            else:
                db.execute("INSERT OR IGNORE INTO relations VALUES (?,?)",pair)
            return self._detail(db,first)

    def collections(self,args):
        with self.connection() as db:
            if args.get("name"):
                names = strings([args["name"]])
                db.executemany("INSERT OR IGNORE INTO collections VALUES (?)",[(n,) for n in names])
            return [r[0] for r in db.execute("SELECT name FROM collections ORDER BY name")]

    def settings(self,args):
        if not isinstance(args["key"],str) or not args["key"] or len(args["key"])>512:
            raise ValueError("Invalid preference key.")
        with self.connection() as db:
            if "value" in args:
                value = json.dumps(args["value"],ensure_ascii=False, allow_nan=False)
                if len(value)>1_000_000:
                    raise ValueError("Saved value is too large.")
                db.execute("INSERT OR REPLACE INTO preferences(key,value) VALUES (?,?)",(args["key"],value))
            row = db.execute("SELECT value FROM preferences WHERE key=?",(args["key"],)).fetchone()
            return json.loads(row[0]) if row else None

    @staticmethod
    def _groups(db, group, path):
        scope, params = scoped("e.path",path)
        if group == "type":
            sql = ("SELECT CASE WHEN ext='' THEN '[no extension]' ELSE ext END name, NULL path,"
                   "'type' kind,sum(size) size,min(size_known) size_known,count(*) count FROM entries e "
                   f"WHERE kind='file' AND {scope} GROUP BY ext")
        elif group == "drive":
            sql = ("SELECT upper(substr(path,1,3)) name,upper(substr(path,1,3)) path,'drive' kind,"
                   f"sum(size) size,min(size_known) size_known,count(*) count FROM entries e WHERE kind='file' AND {scope} GROUP BY upper(substr(e.path,1,3))")
        elif group == "folder":
            clause = "parent=?" if path else "path IN (SELECT path FROM roots)"
            params = [path] if path else []
            sql = ("SELECT name,path,kind,attrs,total_size size,scan_state,size_known,CASE WHEN kind='folder' THEN child_files+child_folders "
                   f"ELSE 1 END count FROM entries WHERE {clause}")
        else:
            raise ValueError("Storage group must be folder, type or drive.")
        return sql,params

    def storage(self,args):
        if args.get("group","folder") == "folder" and args.get("path"):
            self.indexer.refresh_legacy_folder(args["path"])
        sql,params = self._groups(None,args.get("group") or "folder",args.get("path"))
        offset,limit = page(args)
        with self.connection() as db:
            db.execute("BEGIN")
            total,size,known = db.execute(f"SELECT count(*),coalesce(sum(size),0),coalesce(min(size_known),1) FROM ({sql})",params).fetchone()
            items = [dict(r) for r in db.execute(sql+" ORDER BY size DESC,name LIMIT ? OFFSET ?",[*params,limit,offset])]
            return dict(items=items,total=total,sizeKnown=bool(known),otherBytes=size-sum(r["size"] for r in items))

    def dashboard(self,_):
        with self.connection() as db:
            db.execute("BEGIN")
            files,used = db.execute("SELECT count(*),coalesce(sum(size),0) FROM entries WHERE kind='file'").fetchone()
            folders = db.execute("SELECT count(*) FROM entries WHERE kind='folder'").fetchone()[0]
            empty = "kind='folder' AND enumerated=1 AND physically_empty=1"
            empty_count = db.execute("SELECT count(*) FROM entries WHERE "+empty).fetchone()[0]
            candidates = ("SELECT count(*) n FROM entries WHERE kind='file' AND size_known=1 "
                          "GROUP BY size HAVING count(*)>1")
            groups,potential = db.execute(f"SELECT count(*),coalesce(sum(n),0) FROM ({candidates})").fetchone()
            unavailable = db.execute("SELECT count(*) FROM entries WHERE kind='folder' AND enumerated<>1").fetchone()[0]
            out = dict(files=files,folders=folders,bytes=used,emptyCount=empty_count,incompleteFolders=unavailable,
                       potentialGroups=groups,potentialFiles=potential)
            for name,group in (("byType","type"),("byDrive","drive")):
                sql,params = self._groups(db,group,None)
                out[name] = [dict(row) for row in db.execute(sql+" ORDER BY size DESC,name",params)]
            for key,where,order in (("largestFiles","kind='file' AND size_known=1","size DESC"),
                                    ("largestFolders","kind='folder' AND (size_known=1 OR total_size>0)","total_size DESC"),
                                    ("recent","kind='file'","modified DESC"),
                                    ("recentCreated","kind='file'","created DESC"),
                                    ("empty",empty,"path")):
                out[key] = self._decorate(db,db.execute(f"SELECT * FROM entries WHERE {where} ORDER BY {order} LIMIT 20"))
            return out

    HASHES = (" FROM dup_hashes h JOIN entries e ON e.path=h.path AND e.kind='file' AND e.size_known=1 AND h.dirty=0 "
              "AND e.size=h.size AND e.modified=h.modified ")

    @staticmethod
    def _file_signature(stream):
        # Windows FILE_BASIC_INFO gives the change time, separate from the
        # user-settable last-write time. Keep it with the volume and file ID.
        info = (ctypes.c_longlong*5)()
        handle = ctypes.c_void_p(msvcrt.get_osfhandle(stream.fileno()))
        ok = ctypes.windll.kernel32.GetFileInformationByHandleEx(handle,0,ctypes.byref(info),ctypes.sizeof(info))
        stat = os.fstat(stream.fileno())
        if not ok or not info[3] or not stat.st_ino:
            return None
        return f"{stat.st_dev}/{stat.st_ino}/{info[0]}/{info[2]}/{info[3]}/{stat.st_size}"

    def _check_dirty_hashes(self,db):
        rows = db.execute("SELECT path,signature FROM dup_hashes WHERE dirty=1 LIMIT 64").fetchall()
        for path,signed in rows:
            current = None
            try:
                with self.indexer.safe_open(path) as stream:
                    current = self._file_signature(stream)
            except (OSError,ValueError):
                pass
            if current and current==signed:
                db.execute("UPDATE dup_hashes SET dirty=0 WHERE path=?",(path,))
            else:
                db.execute("DELETE FROM dup_hashes WHERE path=?",(path,))
        db.commit()
        return bool(db.execute("SELECT 1 FROM dup_hashes WHERE dirty=1 LIMIT 1").fetchone())

    def duplicates(self,args):
        action = args.get("action") or "status"
        if action not in ("status","groups","start","cancel"):
            raise ValueError("Unknown duplicate check action.")
        with self.dup_lock:
            if action == "start" and (not self.dup_thread or not self.dup_thread.is_alive()):
                if self.closing:
                    raise ValueError("Application is closing.")
                self.dup_stop.clear()
                self.dup_progress = self._progress("running")
                self.dup_thread = threading.Thread(target=self._hash_worker,name="FileOS hashes",daemon=True)
                self.dup_thread.start()
            elif action == "cancel":
                self.dup_stop.set()
            out = dict(self.dup_progress)
            verified = self.session_verified
        if action != "groups" or not verified:
            return out
        offset,limit = page(args,30)
        confirmed = ("SELECT h.digest hash,h.size size,count(*) count"+self.HASHES+
                     "GROUP BY h.digest,h.size HAVING count(*)>1")
        with self.connection() as db:
            more = self._check_dirty_hashes(db)
            db.execute("BEGIN")
            currently_confirmed = db.execute("SELECT count(*) FROM ("+confirmed+")").fetchone()[0]
            if out["state"] == "complete" and out["confirmedGroups"] != currently_confirmed:
                out.update(state="stale",message="The index changed since verification. Verify again to refresh all matches.")
            if more:
                out.update(state="checking",message="Checking file identities after an index update.")
            out["confirmedGroups"] = out["totalGroups"] = currently_confirmed
            groups = [dict(row) for row in db.execute(confirmed+" ORDER BY size DESC,hash LIMIT ? OFFSET ?",(limit,offset))]
            for group in groups:
                group["paths"] = [r[0] for r in db.execute("SELECT e.path"+self.HASHES+
                                    "WHERE h.digest=? AND h.size=? ORDER BY e.path LIMIT 200",(group["hash"],group["size"]))]
            out["groups"] = groups
        return out

    def duplicate_paths(self,args):
        with self.dup_lock:
            if not self.session_verified:
                return {"paths":[],"total":0}
        offset,limit = page(args)
        with self.connection() as db:
            self._check_dirty_hashes(db)
            db.execute("BEGIN")
            sql = self.HASHES+"WHERE digest=?"
            total = db.execute("SELECT count(*)"+sql,(args["hash"],)).fetchone()[0]
            paths = [r[0] for r in db.execute("SELECT e.path"+sql+" ORDER BY e.path LIMIT ? OFFSET ?",
                                               (args["hash"],limit,offset))] if total>1 else []
            return {"paths":paths,"total":total if total>1 else 0}

    def _hash_worker(self):
        try:
            with self.connection() as db:
                # Materialize the candidate metadata once. Disk-backed temporary
                # tables keep resident memory bounded on large equal-size sets.
                db.execute("PRAGMA temp_store=FILE")
                original_version = db.execute("PRAGMA data_version").fetchone()[0]
                db.execute("CREATE TEMP TABLE candidates AS SELECT path,size,modified,created FROM entries WHERE kind='file' AND size_known=1 "
                           "AND size IN (SELECT size FROM entries WHERE kind='file' AND size_known=1 GROUP BY size HAVING count(*)>1)")
                db.execute("CREATE TEMP TABLE verified(path TEXT PRIMARY KEY COLLATE NOCASE,digest TEXT,size INTEGER,modified REAL,signature TEXT)")
                total = db.execute("SELECT count(*) FROM candidates").fetchone()[0]
                with self.dup_lock:
                    self.dup_progress["total"] = total
                for path,size,modified,created in db.execute("SELECT path,size,modified,created FROM candidates"):
                    if self.dup_stop.is_set():
                        break
                    skipped = False
                    try:
                        digest = hashlib.sha256()
                        with self.indexer.safe_open(path) as stream:
                            before = os.fstat(stream.fileno())
                            born = getattr(before,"st_birthtime",before.st_ctime)
                            if (before.st_size != size or abs(before.st_mtime - modified) > 0.000001
                                    or abs(born-created)>0.000001):
                                raise OSError("Indexed metadata changed.")
                            while not self.dup_stop.is_set():
                                block = stream.read(1024*1024)
                                if not block:
                                    break
                                digest.update(block)
                            after = os.fstat(stream.fileno())
                            if (after.st_size,after.st_mtime_ns)!=(before.st_size,before.st_mtime_ns):
                                raise OSError("File changed during verification.")
                            signature = self._file_signature(stream)
                        if not self.dup_stop.is_set():
                            db.execute("INSERT INTO verified VALUES (?,?,?,?,?)",(path,digest.hexdigest(),size,modified,signature))
                    except (OSError,ValueError,PermissionError):
                        skipped = True
                    with self.dup_lock:
                        self.dup_progress["processed"] += 1
                        self.dup_progress["skipped"] += int(skipped)
                db.commit()
                if self.dup_stop.is_set():
                    with self.dup_lock:
                        self.dup_progress.update(state="cancelled",message="Verification cancelled. Previous completed results are available.")
                    return
                db.execute("BEGIN IMMEDIATE")
                if db.execute("PRAGMA data_version").fetchone()[0] != original_version:
                    db.rollback()
                    with self.dup_lock:
                        self.dup_progress.update(state="stale",message="The catalog changed during verification. Verify again.")
                    return
                db.execute("DELETE FROM dup_hashes")
                db.execute("INSERT INTO dup_hashes(path,digest,size,modified,signature) SELECT v.path,v.digest,v.size,v.modified,v.signature FROM verified v "
                           "JOIN entries e ON v.path=e.path AND e.size=v.size AND e.modified=v.modified "
                           "WHERE (digest,v.size) IN (SELECT digest,size FROM verified GROUP BY digest,size HAVING count(*)>1)")
                count = db.execute("SELECT count(*) FROM (SELECT digest,size FROM dup_hashes GROUP BY digest,size)").fetchone()[0]
                with self.dup_lock:
                    finished = dict(self.dup_progress,state="complete",confirmedGroups=count,totalGroups=count,verifiedAt=time.time(),
                                    message="SHA-256 verification finished.")
                    db.execute("INSERT OR REPLACE INTO dup_run VALUES (1,?)",(json.dumps(finished),))
                    db.commit()
                    self.session_verified = True
                    self.dup_progress = finished
        except Exception as exc:
            with self.dup_lock:
                self.dup_progress.update(state="error",message=str(exc))

    TEXT_EXTENSIONS = frozenset("txt md csv tsv json xml log yaml yml ini toml py js jsx ts tsx css html htm c cpp h cs rs go java sql sh ps1 bat cmd gitignore envsample rst tex srt vtt".split())
    IMAGE_SIGNATURES = {"png":("image/png",b"\x89PNG\r\n\x1a\n"),"jpg":("image/jpeg",b"\xff\xd8\xff"),
                        "jpeg":("image/jpeg",b"\xff\xd8\xff"),"gif":("image/gif",b"GIF8"),
                        "webp":("image/webp",b"RIFF")}

    def preview(self,args):
        with self.connection() as db:
            item = self._require(db,args["path"])
        ext,path = item["ext"],item["path"]
        if item["kind"] != "file":
            return {"type":"none","message":"Select a text or image file to preview."}
        if ext not in self.TEXT_EXTENSIONS and ext not in self.IMAGE_SIGNATURES:
            return {"type":"none","message":"No preview for this file type."}
        try:
            with self.indexer.safe_open(path) as stream:
                if ext in self.TEXT_EXTENSIONS:
                    raw = stream.read(64*1024+1)
                    truncated = len(raw)>64*1024
                    raw = raw[:64*1024]
                    if raw.startswith((b"\xff\xfe",b"\xfe\xff")):
                        value = raw.decode("utf-16",errors="replace")
                    elif b"\0" in raw:
                        return {"type":"none","message":"Binary file."}
                    else:
                        value = raw.decode("utf-8-sig",errors="replace")
                    return {"type":"text","text":value,"truncated":truncated}
                limit = 5*1024*1024
                if os.fstat(stream.fileno()).st_size>limit:
                    return {"type":"none","message":"Image exceeds the 5 MiB preview limit."}
                raw = stream.read(limit+1)
                mime,signature = self.IMAGE_SIGNATURES[ext]
                if (len(raw)>limit or not raw.startswith(signature)
                        or (ext=="webp" and raw[8:12]!=b"WEBP")):
                    return {"type":"none","message":"Image format could not be verified."}
                return {"type":"image","url":"data:"+mime+";base64,"+base64.b64encode(raw).decode("ascii")}
        except (OSError,ValueError):
            return {"type":"none","message":"Content is unavailable or excluded by the local-file policy."}

    def can_open(self,args):
        with self.connection() as db:
            item = self._require(db,args["path"])
        return dict(path=self.indexer.validate_path(item["path"],content=True),kind=item["kind"])

    EXPORT_FIELDS = ("path","parent","name","kind","ext","size","total_size","created","modified","scan_state","size_known")

    @staticmethod
    def _markdown_name(name):
        # Preserve the visible name while escaping Markdown and active HTML.
        name = name.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;")
        return re.sub(r"([\\\x60*_[\]()#!|])", r"\\\1", name).replace("\r"," ").replace("\n"," ")

    def export(self,args):
        fmt = args.get("format")
        if fmt not in ("csv","json","md"):
            raise ValueError("Choose CSV, JSON, or Markdown.")
        dest = os.fspath(args["destination"])
        parent,name = os.path.split(dest)
        # Refuse device names and alternate data streams even if a caller skips
        # the native Save dialog. No overwrite, including interrupted exports.
        if (not ntpath.isabs(dest) or not re.match(r"^[A-Za-z]:[\\/]",dest)
                or not name or ":" in dest[2:] or name.endswith((" ","."))
                or (hasattr(os.path,"isreserved") and os.path.isreserved(name))
                or ntpath.basename(name).split(".")[0].upper() in
                {"CON","PRN","AUX","NUL","CONIN$","CONOUT$",*(f"COM{i}" for i in range(1,10)),*(f"LPT{i}" for i in range(1,10))}
                or not name.lower().endswith("."+fmt)):
            raise ValueError("Choose a new local file with the requested format extension.")
        normalized = ntpath.normcase(ntpath.normpath(parent))
        if ".config" in normalized.split("\\"):
            raise ValueError("Choose an export location outside application configuration directories.")
        for configured in os.environ.get("FILEOS_PROTECTED_DIRS", "").split(os.pathsep):
            configured = configured.strip()
            if configured and ntpath.isabs(configured):
                protected = ntpath.normcase(ntpath.normpath(configured)).rstrip("\\")
                if normalized==protected or normalized.startswith(protected+"\\"):
                    raise ValueError("Choose an export location outside the protected directory.")
        scope = args.get("path")
        with self.indexer.guard_directory(parent), self.connection() as db:
            db.execute("BEGIN")
            base = self._require(db,scope) if scope else None
            if (scope or fmt=="md") and (not base or base["kind"]!="folder"):
                raise ValueError("Choose an indexed directory.")
            clause,params = scoped("path",base["path"] if base else None)
            ordering = "replace(path,char(92),char(1)) COLLATE NOCASE" if fmt=="md" else "path"
            query = "SELECT "+",".join(self.EXPORT_FIELDS)+" FROM entries WHERE "+clause+" ORDER BY "+ordering
            count = 0
            temp_path = None
            try:
                if os.path.lexists(dest):
                    raise FileExistsError("Choose a new filename. A file already exists at that destination.")
                with tempfile.NamedTemporaryFile("w",dir=parent,prefix=".fileos-export-",suffix=".tmp",delete=False,
                                                 encoding="utf-8-sig" if fmt=="csv" else "utf-8",newline="") as stream:
                    temp_path = stream.name
                    if fmt=="csv":
                        writer = csv.DictWriter(stream,fieldnames=self.EXPORT_FIELDS)
                        writer.writeheader()
                    elif fmt=="json":
                        stream.write("[\n")
                    else:
                        stream.write("# Directory inventory\n\n")
                    for raw in db.execute(query,params):
                        row = dict(raw)
                        if fmt=="md":
                            relative = ntpath.relpath(row["path"],base["path"])
                            depth = 0 if relative=="." else relative.count("\\")+1
                            label = self._markdown_name(row["name"] or row["path"])
                            suffix = "/" if row["kind"]=="folder" else ""
                            if row["scan_state"] in ("excluded", "unreadable", "partial", "cycle", "link", "offline"):
                                suffix += " (" + row["scan_state"] + ")"
                            stream.write("  "*depth+"- "+label+suffix+"\n")
                        else:
                            if row["kind"] == "file" and not row["size_known"]:
                                row["size"] = row["total_size"] = None
                            for field in ("created","modified"):
                                row[field] = wire_timestamp(row[field])
                            if fmt=="json":
                                stream.write((",\n" if count else "")+json.dumps(row,ensure_ascii=False))
                            else:
                                # Excel treats several leading characters as formulas.
                                # Full Windows paths remain literal and lossless.
                                for field in ("name","ext"):
                                    value = row[field]
                                    if value and (value[0] in "\t\r\n" or value.lstrip().startswith(("=","+","-","@"))):
                                        row[field] = "'"+value
                                writer.writerow(row)
                        count += 1
                    if fmt=="json":
                        stream.write("\n]\n")
                # On Windows rename to an existing name fails atomically, even
                # if another program created the file after the dialog closed.
                os.rename(temp_path,dest)
                temp_path = None
                return dict(destination=dest,count=count)
            finally:
                if temp_path:
                    try:
                        os.remove(temp_path)
                    except OSError:
                        pass

    def close(self):
        with self.dup_lock:
            self.closing = True
            self.dup_stop.set()
            thread = self.dup_thread
        if thread:
            thread.join(timeout=4)
