"""Real Windows filesystem tests. All data is generated within a fresh test directory."""

import contextlib
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import _winapi

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from indexer import Indexer


class WindowsIndexTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fileos-synthetic-", dir=Path.cwd())
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.source = base / "inventory"
        self.source.mkdir()
        self.dbpath = str(base / "state" / "index.sqlite3")
        self.idx = Indexer(self.dbpath)
        self.addCleanup(lambda: self.idx.close())

    def sql(self, query, args=()):
        with contextlib.closing(sqlite3.connect(self.dbpath)) as con:
            return con.execute(query, args).fetchall()

    def wait_for(self, check, seconds=15):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if check():
                return
            time.sleep(0.03)
        self.fail(f"Timed out; indexer status: {self.idx.status()}")

    def scan(self, path=None):
        self.idx.start(str(path or self.source))
        self.wait_for(lambda: self.idx.status()["state"] not in ("scanning", "paused"))
        self.assertEqual(self.idx.status()["state"], "complete", self.idx.status())

    def test_counts_reconciliation_subtree_and_restart(self):
        docs = self.source / "研究 O'Brien"
        docs.mkdir()
        (docs / "Data.BIN").write_bytes(b"12345")
        (docs / "empty").mkdir()
        (self.source / "file.txt").write_text("abc")
        self.scan()
        self.assertEqual(self.sql("SELECT count(*),sum(size) FROM entries"), [(5, 8)])
        self.assertEqual(self.sql("SELECT total_size,child_files,child_folders FROM entries WHERE path=?",
                                  (str(self.source),)), [(8, 1, 1)])
        id_before = self.sql("SELECT id FROM entries WHERE name='Data.BIN'")
        (docs / "Data.BIN").write_bytes(b"123456789")
        (docs / "empty").rmdir()
        self.scan(docs)
        self.assertEqual(self.sql("SELECT id FROM entries WHERE ext='bin'"), id_before)
        self.assertEqual(self.sql("SELECT total_size FROM entries WHERE path=?", (str(self.source),)), [(12,)])
        self.idx.close()
        self.idx = Indexer(self.dbpath)
        self.assertEqual(self.sql("SELECT path FROM roots"), [(str(self.source),)])
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(4,)])
        self.assertEqual(self.idx.status()["state"], "idle")

    def test_live_create_rename_and_delete(self):
        self.scan()
        f = self.source / "watch.txt"
        f.write_text("metadata")
        self.wait_for(lambda: self.sql("SELECT size FROM entries WHERE name='watch.txt'") == [(8,)])
        renamed = f.with_name("renamed.txt")
        f.rename(renamed)
        self.wait_for(lambda: self.sql("SELECT name FROM entries WHERE kind='file'") == [("renamed.txt",)])
        renamed.unlink()
        self.wait_for(lambda: self.sql("SELECT child_files FROM entries WHERE kind='folder'") == [(0,)])
        skipped = self.source / "Skipped by user"
        self.idx.set_exclusions([str(skipped)])
        skipped.mkdir()
        (skipped / "hidden.txt").write_bytes(b"hidden")
        self.wait_for(lambda: self.sql("SELECT scan_state,size_known FROM entries WHERE path=?",
                                       (str(skipped),)) == [("excluded", 0)])
        self.assertEqual(self.sql("SELECT name FROM entries WHERE parent=?", (str(skipped),)), [])
        (skipped / "hidden.txt").unlink()
        skipped.rmdir()
        self.wait_for(lambda: self.sql("SELECT name FROM entries WHERE parent=?", (str(self.source),)) == [])
        self.assertEqual(self.sql("SELECT size_known,total_size FROM entries WHERE path=?",
                                  (str(self.source),)), [(1, 0)])

    def test_excluded_paths_links_offline_and_read_guard(self):
        hidden = self.source / ".ssh"
        hidden.mkdir()
        (hidden / "sensitive.txt").write_text("fixture only")
        (self.source / "test.pfx").write_bytes(b"synthetic")
        (self.source / ".env.local").write_bytes(b"synthetic")
        target = self.source.parent / "other"
        target.mkdir()
        (target / "outside.txt").write_text("outside")
        junc = self.source / "junction"
        _winapi.CreateJunction(str(target), str(junc))
        self.addCleanup(lambda: junc.rmdir() if junc.exists() else None)
        profile_alias = self.source / "profile link"
        _winapi.CreateJunction(str(Path(self.dbpath).parent), str(profile_alias))
        self.addCleanup(lambda: profile_alias.rmdir() if profile_alias.exists() else None)
        local = self.source / "local.txt"
        local.write_bytes(b"ok")
        offline = self.source / "offline.txt"
        offline.write_bytes(b"offline fixture")
        set_attrs = ctypes.windll.kernel32.SetFileAttributesW
        set_attrs.argtypes = [wintypes.LPCWSTR, wintypes.DWORD]
        self.assertTrue(set_attrs(str(offline), 0x1000))
        self.addCleanup(lambda: set_attrs(str(offline), 0x80))
        self.idx.set_exclusions([])
        self.scan()
        names = [r[0] for r in self.sql("SELECT name FROM entries")]
        self.assertCountEqual(names, [self.source.name, local.name, junc.name, profile_alias.name, offline.name])
        for boundary, state in ((junc, "link"), (profile_alias, "link"), (offline, "offline")):
            with self.subTest(boundary=boundary):
                self.assertEqual(self.sql("SELECT enumerated,scan_state,size_known FROM entries WHERE path=?",
                                          (str(boundary),)), [(0, state, 0)])
        child = target / "subfolder"
        child.mkdir()
        for protected in (hidden, Path(self.dbpath).parent, junc, junc / child.name):
            with self.subTest(protected=protected), self.assertRaises(PermissionError):
                self.idx.start(str(protected))
        for f in [hidden / "sensitive.txt", junc / "outside.txt", offline]:
            with self.assertRaises(OSError):
                self.idx.safe_open(str(f))
        with self.idx.safe_open(str(local)) as stream:
            self.assertEqual(stream.read(), b"ok")
        for bad in [r"\\server\share\file", r"C:\test\file.txt:stream"]:
            with self.assertRaises(ValueError):
                self.idx.validate_path(bad)

    def test_user_exclusions_persist_and_remove_aggregates(self):
        skip = self.source / "custom exclusion"
        skip.mkdir()
        (skip / "example.txt").write_text("bytes")
        self.scan()
        self.idx.set_exclusions([str(skip)])
        self.assertCountEqual(self.sql("SELECT name,total_size,size_known FROM entries"),
                              [(self.source.name, 0, 0), (skip.name, 0, 0)])
        self.assertEqual(self.sql("SELECT scan_state FROM entries WHERE path=?", (str(skip),)), [("excluded",)])
        self.idx.close()
        self.idx = Indexer(self.dbpath)
        self.assertEqual(self.idx.get_exclusions(), [str(skip)])
        with self.assertRaises(PermissionError):
            self.idx.start(str(skip))
        self.idx.set_exclusions([])
        self.scan()
        self.assertEqual(self.sql("SELECT total_size,size_known FROM entries WHERE path=?", (str(skip),)), [(5, 1)])

    def test_explicit_file_exclusion_and_denied_read_recovery(self):
        allowed = self.source / "notes" / "preferences.txt"
        allowed.parent.mkdir()
        allowed.write_bytes(b"settings")
        skipped = self.source / "Skip this.txt"
        denied = self.source / "Denied.txt"
        empty = self.source / "Empty.txt"
        skipped.write_bytes(b"private fixture")
        denied.write_bytes(b"denied fixture")
        empty.touch()
        self.idx.set_exclusions([str(skipped)])
        subprocess.run(["icacls", str(denied), "/deny", "*S-1-1-0:(RD)"], capture_output=True, check=True)
        try:
            self.scan()
            for file, expected in ((allowed, ("indexed", 1, 8)), (skipped, ("excluded", 0, 0)),
                                   (denied, ("unreadable", 0, 0)), (empty, ("indexed", 1, 0))):
                self.assertEqual(self.sql("SELECT scan_state,size_known,total_size FROM entries WHERE path=?",
                                          (str(file),)), [expected])
            self.assertEqual(self.sql("SELECT count(*) FROM entries WHERE scan_state='excluded'"), [(1,)])
        finally:
            subprocess.run(["icacls", str(denied), "/remove:d", "*S-1-1-0"], capture_output=True, check=True)
        self.idx.set_exclusions([])
        self.scan()
        self.assertEqual(self.sql("SELECT count(*) FROM entries WHERE scan_state IN ('excluded','unreadable')"), [(0,)])
        self.assertEqual(self.sql("SELECT size_known,total_size FROM entries WHERE path=?",
                                  (str(denied),)), [(1, len(b"denied fixture"))])

    def test_file_locked_by_another_process_is_unreadable(self):
        locked = self.source / "locked.txt"
        locked.write_bytes(b"busy")
        handle = _winapi.CreateFile(str(locked), 0x80000000, 0, 0, 3, 0, 0)
        try:
            self.scan()
            self.assertEqual(self.sql("SELECT scan_state,size_known FROM entries WHERE path=?", (str(locked),)),
                             [("unreadable", 0)])
        finally:
            _winapi.CloseHandle(handle)
        self.scan()
        self.assertEqual(self.sql("SELECT scan_state,total_size FROM entries WHERE path=?", (str(locked),)),
                         [("indexed", 4)])

    def test_directory_cycle_terminates_without_hiding_readable_siblings(self):
        branch = self.source / "branch"
        branch.mkdir()
        (branch / "visible.txt").write_bytes(b"readable")
        cycle = branch / "loop"
        _winapi.CreateJunction(str(self.source), str(cycle))
        self.addCleanup(lambda: cycle.rmdir() if cycle.exists() else None)
        self.scan()
        self.assertEqual(self.sql("SELECT scan_state,size_known FROM entries WHERE path=?", (str(cycle),)), [("link", 0)])
        self.assertEqual(self.sql("SELECT name FROM entries WHERE parent=?", (str(cycle),)), [])
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(4,)])

    def test_manual_cancel_and_pause_keep_published_snapshot(self):
        pkg = self.source / "a.txt"
        pkg.write_text("first")
        self.scan()
        for i in range(25):
            (self.source / str(i)).mkdir()
        reached = __import__("threading").Event()
        release = __import__("threading").Event()
        original = self.idx._checkpoint
        def barrier():
            reached.set()
            release.wait(5)
            original()
        self.idx._checkpoint = barrier
        self.idx.start(str(self.source))
        self.assertTrue(reached.wait(2))
        self.assertEqual(self.idx.pause()["state"], "paused")
        release.set()
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(2,)])
        self.assertEqual(self.idx.resume()["state"], "scanning")
        self.idx.cancel()
        self.wait_for(lambda: self.idx.status()["state"] == "cancelled")
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(2,)])
        self.idx._checkpoint = original
        self.scan()
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(27,)])

    def test_deep_long_paths_on_windows(self):
        deep = self.source
        for i in range(7):
            deep = deep / ("level_%d_" % i + "x"*34)
            os.mkdir("\\\\?\\" + str(deep))
        f = deep / "長い名前.txt"
        with open("\\\\?\\" + str(f), "wb") as stream:
            stream.write(b"long")
        self.assertGreater(len(str(f)), 260)
        self.scan()
        with self.idx.safe_open(str(f)) as stream:
            self.assertEqual(stream.read(), b"long")

    def test_folder_replaced_with_file_clears_descendants(self):
        item = self.source / "same"
        item.mkdir()
        inside = item / "previous.txt"
        inside.write_text("test")
        self.scan()
        inside.unlink()
        item.rmdir()
        item.write_text("abc")
        self.scan()
        self.assertEqual(self.sql("SELECT kind,total_size,child_files FROM entries WHERE path=?", (str(item),)),
                         [("file", 3, 0)])
        self.assertEqual(self.sql("SELECT count(*) FROM entries"), [(2,)])

    def test_inaccessible_directory_keeps_previous_rows_and_empty_is_physical(self):
        hidden = self.source / "ignored children"
        (hidden / ".ssh").mkdir(parents=True)
        self.idx.set_exclusions([str(hidden / ".ssh")])
        locked = self.source / "busy"
        locked.mkdir()
        (locked / "retain.txt").write_text("old")
        empty = self.source / "truly empty"
        empty.mkdir()
        self.scan()
        self.assertEqual(self.sql("SELECT name FROM entries WHERE physically_empty=1"), [(empty.name,)])
        # RD on a directory is LIST_DIRECTORY. Change only this generated
        # fixture's ACL and leave owner access to restore it after the test.
        subprocess.run(["icacls",str(locked),"/deny","*S-1-1-0:(RD)"],capture_output=True,check=True)
        try:
            self.scan()
            self.assertGreaterEqual(self.idx.status()["errors"],1)
            self.assertEqual(self.sql("SELECT size FROM entries WHERE name='retain.txt'"), [(3,)])
            self.assertEqual(self.sql("SELECT enumerated FROM entries WHERE path=?", (str(locked),)), [(0,)])
            self.assertEqual(self.sql("SELECT scan_state,size_known,physically_empty FROM entries WHERE path=?",
                                      (str(locked),)), [("unreadable", 0, 0)])
            self.assertEqual(self.sql("SELECT size_known FROM entries WHERE path=?", (str(self.source),)), [(0,)])
            self.assertEqual(self.sql("SELECT size_known,total_size FROM entries WHERE path=?",
                                      (str(empty),)), [(1, 0)])
        finally:
            subprocess.run(["icacls",str(locked),"/remove:d","*S-1-1-0"],capture_output=True,check=True)
        self.scan()
        self.assertEqual(self.sql("SELECT scan_state,size_known,total_size FROM entries WHERE path=?",
                                  (str(locked),)), [("indexed", 1, 3)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
