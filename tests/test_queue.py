"""Full-drive scheduling regressions on small, isolated Windows directory trees."""

from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from indexer import Indexer
import indexer


class ControlledIndexer(Indexer):
    """Run the real scan and scheduler; control notification arrival and scan checkpoints."""

    def __init__(self, dbpath, hold=False):
        self.calls = []
        self.hold = hold
        self.permits = threading.Semaphore(0)
        self.fail = False
        super().__init__(str(dbpath))

    def _listen(self, root, stop, recovered):
        # Tests feed the same _queue used by the native watcher. An unrelated
        # timestamp or cleanup notification should not alter the work order.
        stop.wait()

    def _scan(self, db, root, deep, explicit, *args, **kwargs):
        self.calls.append((root, deep, explicit))
        if self.hold:
            while not self.permits.acquire(timeout=0.03):
                self._checkpoint()
            self._checkpoint()
        if self.fail:
            raise PermissionError("Synthetic access failure")
        return super()._scan(db, root, deep, explicit, *args, **kwargs)


class FullScanQueueTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path.cwd(), prefix="fileos-queue-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root = base / "first"
        self.child = self.root / "changed"
        self.child.mkdir(parents=True)
        self.other = base / "second"
        self.other.mkdir()
        self.db = base / "profile" / "inventory.sqlite"
        self.idx = ControlledIndexer(self.db)
        self.addCleanup(self.close_index)

    def close_index(self):
        if self.idx is not None:
            self.idx.close()
            self.idx = None

    def restart(self, hold=False):
        self.close_index()
        self.idx = ControlledIndexer(self.db, hold=hold)

    def query(self, sql, args=()):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql, args).fetchall()

    def exec_sql(self, sql, args=()):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute(sql, args)

    def pending(self):
        return {path for path, in self.query("SELECT path FROM full_scan_queue")}

    def wait_for(self, predicate, timeout=10):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            if predicate():
                return
            time.sleep(0.02)
        self.fail(f"Timed out. Status: {self.idx.status()}, calls: {self.idx.calls}")

    def wait_calls(self, number):
        self.wait_for(lambda: len(self.idx.calls) >= number)

    def scan(self, path):
        started = len(self.idx.calls)
        self.idx.start(str(path))
        self.wait_calls(started + 1)
        self.wait_for(lambda: self.idx.status()["state"] == "complete")

    def test_new_index_does_not_rebuild_after_restart(self):
        self.scan(self.root)
        previous = self.query("SELECT scanned FROM roots")
        self.restart(hold=True)
        self.assertFalse(self.pending())
        self.assertEqual(self.idx.status()["state"], "idle")
        self.assertEqual(self.query("SELECT scanned FROM roots"), previous)
        self.assertFalse(self.idx.calls)

    def test_legacy_migration_waits_for_an_explicit_full_scan(self):
        self.scan(self.root)
        self.close_index()
        self.exec_sql("DROP TABLE full_scan_queue")
        self.exec_sql("DELETE FROM index_preferences WHERE key='windows_access_policy'")
        self.exec_sql("UPDATE entries SET scan_state='legacy',size_known=0 WHERE path=?", (str(self.child),))
        new_file = self.child / "discovered.txt"
        new_file.write_text("new")
        self.idx = ControlledIndexer(self.db, hold=True)
        self.assertFalse(self.pending())
        self.assertEqual(self.idx.status()["state"], "idle")
        self.assertFalse(self.idx.calls)
        self.idx.start(str(self.root))
        self.wait_calls(1)
        self.assertEqual(self.idx.calls[0][:2], (str(self.root), True))
        self.assertEqual(self.pending(), {str(self.root)})
        self.idx.permits.release()
        self.wait_for(lambda: self.idx.status()["state"] == "complete")
        self.assertEqual(self.query("SELECT scan_state FROM entries WHERE path=?", (str(new_file),)), [("indexed",)])
        self.assertFalse(self.pending())
        self.restart(hold=True)
        self.assertEqual(self.idx.status()["state"], "idle")
        self.assertFalse(self.pending())

    def test_draft_policy_keeps_recoverable_notes_before_pruning(self):
        self.scan(self.root)
        self.close_index()
        protected = str(self.root / ".env.local")
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE index_preferences SET value='1' WHERE key='windows_access_policy'")
            db.execute("""INSERT INTO entries(path,parent,name,kind,ext,size,created,modified,attrs)
                          VALUES(?,? ,'.env.local','file','local',2,0,0,0)""", (protected, str(self.root)))
            db.execute("""CREATE TABLE file_notes(path TEXT PRIMARY KEY COLLATE NOCASE,
                       note TEXT, FOREIGN KEY(path) REFERENCES entries(path) ON DELETE CASCADE)""")
            db.execute("INSERT INTO file_notes VALUES(?,?)", (protected, "Synthetic recovery note"))
            db.execute("INSERT INTO file_notes VALUES(?,?)", (str(self.child), "Ordinary note"))
        self.restart()
        self.assertEqual(self.query("SELECT note FROM file_notes"), [("Ordinary note",)])
        self.assertEqual(self.query("SELECT path FROM entries WHERE path=?", (protected,)), [])
        pattern = self.db.name + ".before-index-policy-*.sqlite3"
        backups = list(self.db.parent.glob(pattern))
        self.assertEqual(len(backups), 1)
        with closing(sqlite3.connect(backups[0])) as recovery:
            self.assertEqual(recovery.execute("PRAGMA integrity_check").fetchone(), ("ok",))
            self.assertEqual(recovery.execute("SELECT note FROM file_notes WHERE path=?", (protected,)).fetchone(),
                             ("Synthetic recovery note",))
        self.restart()
        self.assertEqual(list(self.db.parent.glob(pattern)), backups)

    def test_paused_watcher_accepts_one_request_and_prioritizes_it(self):
        self.scan(self.root)
        self.scan(self.other)
        self.idx.calls.clear()
        self.idx.hold = True
        self.idx._queue(str(self.root), str(self.child), False)
        self.wait_calls(1)
        self.assertEqual(self.idx.calls[0], (str(self.child), False, False))
        self.idx.pause()
        self.idx._queue(str(self.other), str(self.other), False)
        self.idx.start(str(self.root))
        self.idx.start(str(self.root))
        self.assertEqual(self.idx.status()["state"], "paused")
        self.assertEqual(self.idx.status()["queued"], [str(self.root)])
        self.assertEqual(self.pending(), {str(self.root)})
        self.idx.resume()
        self.idx.permits.release()
        self.wait_calls(2)
        self.assertEqual(self.idx.calls[1][:2], (str(self.root), True))
        self.assertEqual(self.idx.status()["queued"], [])
        self.idx.start(str(self.root))
        self.assertEqual(self.pending(), {str(self.root)})
        self.idx.permits.release()
        self.wait_calls(3)
        self.assertEqual(self.idx.calls[2], (str(self.other), False, False))
        self.idx.permits.release()
        self.wait_for(lambda: self.idx.status()["state"] == "complete")
        self.assertFalse(self.pending())

    def test_cancel_persists_without_restarting_the_full_scan(self):
        self.scan(self.root)
        previous = self.query("SELECT scanned FROM roots")
        self.idx.hold = True
        self.idx.start(str(self.root))
        self.wait_calls(2)
        self.assertEqual(self.pending(), {str(self.root)})
        self.idx.cancel()
        self.wait_for(lambda: self.idx.status()["state"] == "cancelled")
        self.assertFalse(self.pending())
        self.assertEqual(self.query("SELECT scanned FROM roots"), previous)
        self.restart(hold=True)
        self.assertEqual(self.idx.status()["state"], "idle")
        self.assertFalse(self.pending())

    def test_cancel_returns_status_for_idle_and_shallow_jobs(self):
        self.assertEqual(self.idx.cancel()["state"], "idle")
        self.scan(self.root)
        self.idx.hold = True
        self.idx._queue(str(self.root), str(self.child), False)
        self.wait_calls(2)
        self.assertFalse(self.idx.cancel()["deep"])
        self.wait_for(lambda: self.idx.status()["state"] == "cancelled")

    def test_active_deep_watcher_satisfies_same_root_request(self):
        self.scan(self.root)
        self.idx.calls.clear()
        self.idx.hold = True
        self.idx._queue(str(self.root), str(self.root), True)
        self.wait_calls(1)
        self.assertEqual(self.idx.calls[0], (str(self.root), True, False))
        self.idx.start(str(self.root))
        self.idx.start(str(self.root))
        self.assertEqual(self.idx.status()["queued"], [])
        self.idx.permits.release()
        self.wait_for(lambda: self.idx.status()["state"] == "complete")
        self.assertFalse(self.pending())
        self.assertEqual(len(self.idx.calls), 1)
        self.restart(hold=True)
        self.assertEqual(self.idx.status()["state"], "idle")

    def test_queue_drain_rolls_back_with_the_inventory(self):
        self.scan(self.root)
        previous = self.query("SELECT scanned FROM roots")
        new_file = self.child / "atomic-marker.txt"
        new_file.write_text("new")
        # At successful queue completion, inject a rollback after the new row
        # has been staged for publication. On a separate transaction this
        # would leave the new file visible despite a failed root scan.
        self.exec_sql("""CREATE TRIGGER inject_commit_error BEFORE DELETE ON full_scan_queue
                         WHEN EXISTS(SELECT 1 FROM entries WHERE name='atomic-marker.txt')
                         BEGIN SELECT RAISE(ROLLBACK, 'synthetic commit error'); END""")
        self.idx.start(str(self.root))
        self.wait_for(lambda: self.idx.status()["state"] == "error")
        self.assertEqual(self.query("SELECT scan_state FROM entries WHERE path=?", (str(new_file),)), [])
        self.assertEqual(self.query("SELECT scanned FROM roots"), previous)
        self.assertFalse(self.pending())
        self.exec_sql("DROP TRIGGER inject_commit_error")
        self.scan(self.root)
        self.assertEqual(self.query("SELECT scan_state FROM entries WHERE path=?", (str(new_file),)), [("indexed",)])

    def test_request_during_watcher_commit_does_not_deadlock_or_repeat(self):
        self.scan(self.root)
        self.idx.calls.clear()
        publishing = threading.Event()
        waiting = threading.Event()
        resume = threading.Event()
        native_connection = indexer._db

        def connection(path):
            db = native_connection(path)
            submitting = threading.current_thread().name.startswith("scan-submit")

            def trace(sql):
                if submitting and sql.startswith("BEGIN IMMEDIATE"):
                    waiting.set()
                elif sql.startswith("UPDATE roots SET scanned=") and not publishing.is_set():
                    publishing.set()
                    resume.wait(5)

            db.set_trace_callback(trace)
            return db

        with patch.object(indexer, "_db", connection), ThreadPoolExecutor(1, thread_name_prefix="scan-submit") as pool:
            self.idx._queue(str(self.root), str(self.root), True)
            try:
                self.assertTrue(publishing.wait(5), "Watcher did not enter its publication transaction")
                submitted = pool.submit(self.idx.start, str(self.root))
                self.assertTrue(waiting.wait(5), "Request did not reach the contended write")
            finally:
                resume.set()
            submitted.result(timeout=5)
            self.wait_for(lambda: self.idx.status()["state"] == "complete" and not self.pending())
        self.assertEqual(self.idx.calls, [(str(self.root), True, False)])

    def test_requested_deep_scan_survives_shutdown(self):
        self.scan(self.root)
        self.idx.hold = True
        self.idx._queue(str(self.root), str(self.child), False)
        self.wait_calls(2)
        self.idx.start(str(self.root))
        self.restart(hold=True)
        self.wait_calls(1)
        self.assertEqual(self.idx.calls[0][:2], (str(self.root), True))
        self.assertEqual(self.pending(), {str(self.root)})
        # A second restart interrupts the full scan itself.
        self.restart(hold=True)
        self.wait_calls(1)
        self.assertEqual(self.idx.calls[0][:2], (str(self.root), True))
        self.idx.permits.release()
        self.wait_for(lambda: self.idx.status()["state"] == "complete")
        self.assertFalse(self.pending())

    def test_failure_requires_a_new_user_request(self):
        self.scan(self.root)
        previous = self.query("SELECT scanned FROM roots")
        self.idx.fail = True
        self.idx.start(str(self.root))
        self.wait_calls(2)
        self.wait_for(lambda: self.idx.status()["state"] == "error")
        self.assertFalse(self.pending())
        self.assertEqual(self.query("SELECT scanned FROM roots"), previous)
        self.restart(hold=True)
        self.assertEqual(self.idx.status()["state"], "idle")
        self.assertFalse(self.pending())
        self.idx.hold = False
        self.scan(self.root)


if __name__ == "__main__":
    unittest.main(verbosity=2)
