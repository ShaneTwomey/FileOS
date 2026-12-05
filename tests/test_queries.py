"""Integration checks using generated local files and an isolated SQLite database."""

import csv
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import _winapi
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(SRC / "backend"))
from service import Service


class CatalogIntegration(unittest.TestCase):
    def setUp(self):
        # The indexer's default exclusions include AppData and credential stores.
        # Keep synthetic input below a caller-controlled working directory.
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ.get("FILEOS_TEST_WORK",os.getcwd()))
        self.addCleanup(self.tmp.cleanup)
        self.area = Path(self.tmp.name).resolve()
        self.root = self.area / "Catalog"
        self.db = self.area / "state" / "inventory.sqlite"
        self.db.parent.mkdir()
        self.a = self.root / "a"
        self.a.mkdir(parents=True)
        (self.root / "a-other").mkdir()
        (self.root / "Empty").mkdir()
        self.files = [self.a / "memo.txt",self.root / "same.md",self.root / "different.txt",
                      self.root / "=sheet.csv",self.root / "日本語.txt"]
        for file,data in zip(self.files,[b"same",b"same",b"diff",b"short,example",b"sample text"]):
            file.write_bytes(data)
        self.svc = Service(str(self.db))
        self.addCleanup(lambda: self.svc.close() if self.svc else None)
        self.call("start",path=str(self.root))
        self.wait("status")

    def call(self,method,**args):
        return self.svc.dispatch(method,args)

    def wait(self,method):
        until = time.monotonic()+30
        while time.monotonic()<until:
            status = self.call(method)
            if status["state"]=="complete":
                return status
            if status["state"] in ("error","cancelled"):
                self.fail(str(status))
            time.sleep(0.03)
        self.fail("Background operation timed out: "+str(status))

    def test_audit_filters_and_storage(self):
        d = self.call("dashboard")
        self.assertEqual((d["files"],d["folders"],d["emptyCount"]),(5,4,2))
        self.assertEqual((d["potentialGroups"],d["potentialFiles"]),(1,3))
        self.assertEqual(d["bytes"],sum(f.stat().st_size for f in self.files))
        by_drive = self.call("storage",group="drive")
        self.assertEqual(by_drive["items"][0]["size"],d["bytes"])
        by_type = self.call("storage",group="type",path=str(self.a))
        self.assertEqual([(t["name"],t["size"]) for t in by_type["items"]],[("txt",4)])
        direct = self.call("storage",path=str(self.root),limit=1)
        self.assertEqual(direct["otherBytes"]+direct["items"][0]["size"],d["bytes"])
        self.assertEqual(self.call("list",parent=str(self.root))["total"],7)
        filtered = self.call("list",directory=str(self.root),query="MEMO",ext=".txt,md",minSize=4,
                             maxSize=4,kind="file",modifiedAfter=0,createdBefore="2099-12-31")
        self.assertEqual([r["path"] for r in filtered["items"]],[str(self.files[0])])
        self.assertEqual(self.call("list",directory=str(self.a))["total"],1)
        self.assertEqual(self.call("list",drive=self.root.anchor,kind="file",limit=2,offset=3)["total"],5)
        self.assertEqual(len(self.call("list",query="日本語")["items"]),1)

    def test_overlays_and_restart(self):
        file,target = map(str,self.files[:2])
        self.assertEqual(self.call("collections",name="Empty collection"),["Empty collection"])
        self.call("overlay",path=file,note="Review for the next release",tags=["University","university"],
                  collections=["Read next"],bookmarked=True)
        self.call("link",path=target,target=file)
        result = self.call("list",tag="university",collection="read next",bookmarked=True)["items"]
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["links"],[target])
        self.call("settings",key="example",value={"layout":"hierarchy"})
        self.svc.close()
        self.svc = Service(str(self.db))
        saved = self.call("detail",path=file)
        self.assertEqual((saved["tags"],saved["collections"],saved["links"],saved["bookmarked"]),
                         (["University"],["Read next"],[target],True))
        self.assertEqual(saved["note"],"Review for the next release")
        self.assertEqual(self.call("settings",key="example"),{"layout":"hierarchy"})
        self.assertEqual(self.call("link",path=file,target=target,remove=True)["links"],[])
        self.assertEqual(self.call("overlay",path=file,tags=[],bookmarked=False)["tags"],[])
        self.assertEqual(self.call("list",bookmarked=True)["total"],0)

    def test_duplicate_confirmation_preview_and_shell_validation(self):
        self.assertEqual(self.call("duplicates",action="groups")["totalGroups"],0)
        self.call("duplicates",action="start")
        progress = self.wait("duplicates")
        self.assertEqual((progress["total"],progress["processed"],progress["skipped"]),(3,3,0))
        result = self.call("duplicates",action="groups")["groups"]
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["hash"],hashlib.sha256(b"same").hexdigest())
        self.assertEqual(set(result[0]["paths"]),set(map(str,self.files[:2])))
        self.assertEqual(self.call("duplicatePaths",hash=result[0]["hash"],limit=1)["total"],2)
        self.assertEqual(self.call("preview",path=str(self.files[0]))["text"],"same")
        self.assertEqual(self.call("canOpen",path=str(self.files[0]))["kind"],"file")
        with self.assertRaises(ValueError):
            self.call("canOpen",path=str(self.area))
        self.files[1].write_bytes(b"longer")
        self.call("start",path=str(self.root))
        self.wait("status")
        self.assertEqual(self.call("duplicates",action="groups")["groups"],[])

    def test_exports_and_unchanged_source_files(self):
        original = {f:f.read_bytes() for f in self.files}
        for fmt in ("csv","json","md"):
            dest = self.area / ("inventory."+fmt)
            result = self.call("export",format=fmt,destination=str(dest),path=str(self.root))
            self.assertEqual(result["count"],9)
            content = dest.read_bytes()
            with self.assertRaises(FileExistsError):
                self.call("export",format=fmt,destination=str(dest),path=str(self.root))
            self.assertEqual(dest.read_bytes(),content)
        records = json.loads((self.area/"inventory.json").read_text(encoding="utf-8"))
        self.assertEqual({r["path"] for r in records if r["kind"]=="file"},set(map(str,self.files)))
        self.assertTrue(all("+" in r["modified"] for r in records))
        with (self.area/"inventory.csv").open(encoding="utf-8-sig",newline="") as f:
            rows = list(csv.DictReader(f))
        self.assertIn("'=sheet.csv",{r["name"] for r in rows})
        markdown = (self.area/"inventory.md").read_text(encoding="utf-8")
        self.assertIn("  - a/\n    - memo.txt\n  - a-other/",markdown)
        self.assertFalse(list(self.area.glob(".fileos-export-*.tmp")))
        self.assertEqual(original,{f:f.read_bytes() for f in self.files})

    def test_private_stdio_bridge(self):
        path = str(self.files[-1])
        request = [{"id":1,"method":"detail","args":{"path":path}},
                   {"id":2,"method":"missing","args":{}},{"id":3,"method":"roots"}]
        proc = subprocess.run([sys.executable,str(SRC/"backend"/"service.py"),"--db",str(self.db)],
                              input="".join(json.dumps(r)+"\n" for r in request),encoding="utf-8",
                              capture_output=True,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)
        responses = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual(responses[0]["result"]["path"],path)
        self.assertIn("error",responses[1])
        self.assertEqual(responses[2]["result"][0]["path"],str(self.root))

    def test_cloud_junction_excluded_and_racing_destinations(self):
        target = self.area/"target"
        target.mkdir()
        junction = self.area/"jump"
        _winapi.CreateJunction(str(target),str(junction))
        hidden = self.area/".ssh"
        hidden.mkdir()
        configuration = self.area/".config"/"example"/"preferences"
        configuration.mkdir(parents=True)
        with patch.dict(os.environ, {"FILEOS_PROTECTED_DIRS": os.pathsep.join(map(str, (hidden, target)))}):
            with self.assertRaises(ValueError):
                self.call("export", format="csv", destination=str(target/"protected.csv"))
        for dest in (r"\\localhost\unseen\data.csv",str(junction/"data.csv"),
                     str(hidden/"data.csv"),str(configuration/"data.csv"),str(target/"space.csv:alternate.csv"),
                     str(target/"CON.csv")):
            with self.assertRaises((ValueError,OSError)):
                self.call("export",format="csv",destination=dest)
        self.assertEqual(list(target.iterdir()),[])
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(target))
        self.assertTrue(ctypes.windll.kernel32.SetFileAttributesW(str(target),attrs|0x1000))
        try:
            with self.assertRaises((ValueError,OSError)):
                self.call("export",format="json",destination=str(target/"offline.json"))
        finally:
            ctypes.windll.kernel32.SetFileAttributesW(str(target),attrs)
        self.assertEqual(list(target.iterdir()),[])
        dest = target/"race.csv"
        real_rename = os.rename
        def concurrent_create(source,final):
            # Destination is pinned; an outside rename of this directory fails.
            with self.assertRaises(PermissionError):
                real_rename(target,self.area/"moved")
            Path(final).write_bytes(b"other writer")
            return real_rename(source,final)
        with patch("queries.os.rename",side_effect=concurrent_create),self.assertRaises(FileExistsError):
            self.call("export",format="csv",destination=str(dest))
        self.assertEqual(dest.read_bytes(),b"other writer")
        self.assertFalse(list(target.glob(".fileos-export-*.tmp")))

    def test_replacement_with_same_size_and_mtime_and_excluded_only_folder(self):
        blocked = self.root/"Only excluded"
        (blocked/".ssh").mkdir(parents=True)
        self.call("start",path=str(self.root))
        self.wait("status")
        audit = self.call("dashboard")
        self.assertNotIn(str(blocked),[r["path"] for r in audit["empty"]])
        self.assertEqual(audit["emptyCount"],2)
        self.call("duplicates",action="start")
        self.wait("duplicates")
        self.assertEqual(self.call("duplicates",action="groups")["totalGroups"],1)
        self.call("start",path=str(self.root))
        self.wait("status")
        self.assertEqual(self.call("duplicates",action="groups")["totalGroups"],1)
        original = self.files[1].stat()
        self.files[1].write_bytes(b"else")
        os.utime(self.files[1],ns=(original.st_atime_ns,original.st_mtime_ns))
        self.call("start",path=str(self.root))
        self.wait("status")
        fresh = self.call("duplicates",action="groups")
        self.assertEqual((fresh["totalGroups"],fresh["state"]),(0,"stale"))
        self.svc.close()
        self.svc = Service(str(self.db))
        self.assertEqual(self.call("duplicates",action="groups")["state"],"stale")
        self.assertEqual(self.call("duplicatePaths",hash=hashlib.sha256(b"same").hexdigest())["paths"],[])


if __name__=="__main__":
    unittest.main(verbosity=2)
