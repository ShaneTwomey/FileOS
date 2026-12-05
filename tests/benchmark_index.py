"""Create and index 100,000 synthetic files. Run from a scratch directory on a local drive."""

import argparse
import contextlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from indexer import Indexer


def scan(indexer, root):
    start = time.perf_counter()
    while True:
        try:
            indexer.start(str(root))
            break
        except RuntimeError as exc:
            if "already running" not in str(exc):
                raise
            time.sleep(0.05)
    while True:
        result = indexer.status()
        if result["state"] != "scanning":
            break
        time.sleep(0.05)
    if result["state"] != "complete" or result["errors"]:
        raise RuntimeError(result)
    return round(time.perf_counter() - start, 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--files", type=int, default=100_000)
    n = parser.parse_args().files
    if not 1 <= n <= 500_000:
        parser.error("--files must be between 1 and 500000")
    with tempfile.TemporaryDirectory(prefix="fileos-scale-", dir=Path.cwd()) as tmp:
        root = Path(tmp) / "fixture"
        root.mkdir()
        start = time.perf_counter()
        for i in range(n):
            if i % 1000 == 0:
                folder = root / f"branch-{i // 1000:03d}"
                folder.mkdir()
            (folder / f"item-{i:06d}.txt").write_bytes(b"fileos\n")
        generate = time.perf_counter() - start
        dbpath = str(Path(tmp) / "state" / "benchmark.sqlite")
        with contextlib.closing(Indexer(dbpath)) as idx:
            initial = scan(idx, root)
            unchanged = scan(idx, root)
            with contextlib.closing(sqlite3.connect(dbpath)) as db:
                files, folders, logical = db.execute(
                    "SELECT SUM(kind='file'),SUM(kind='folder'),sum(size) FROM entries"
                ).fetchone()
                assert files == n and folders == 1 + (n + 999)//1000 and logical == n * 7
                assert db.execute("SELECT total_size FROM entries WHERE path=?", (str(root),)).fetchone()[0] == logical
                print(json.dumps(dict(files=files, folders=folders, logical_bytes=logical,
                                      fixture_creation_s=round(generate, 3), first_scan_s=initial,
                                      unchanged_rescan_s=unchanged,
                                      database_bytes=os.path.getsize(dbpath))), flush=True)


if __name__ == "__main__":
    main()
