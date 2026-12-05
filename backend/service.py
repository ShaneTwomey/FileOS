"""FileOS desktop bridge. Transport is a private parent/child stdio pipe."""

import argparse
import concurrent.futures
import json
import os
import sys
import threading

from indexer import Indexer
from queries import Queries


class Service:
    def __init__(self, dbpath):
        self.indexer = Indexer(dbpath)
        self.queries = Queries(self.indexer)
        q = self.queries
        self.routes = {
            "roots":q.roots, "drives":lambda _: self.indexer.drives(),
            "status":lambda _: self.indexer.status(), "exclusions":self.exclusions,
            "list":q.list_entries, "detail":q.detail, "dashboard":q.dashboard,
            "storage":q.storage, "overlay":q.overlay, "link":q.link,
            "collections":q.collections, "settings":q.settings, "duplicates":q.duplicates,
            "duplicatePaths":q.duplicate_paths,"export":q.export,"preview":q.preview,"canOpen":q.can_open,
        }

    def exclusions(self, args):
        if "values" in args:
            self.indexer.set_exclusions(args["values"])
        return self.indexer.get_exclusions()

    def dispatch(self, method, args):
        if not isinstance(args,dict):
            raise ValueError("Request arguments must be an object.")
        if method == "start":
            self.indexer.start(args["path"])
            return self.indexer.status()
        if method in ("pause","resume","cancel"):
            getattr(self.indexer,method)()
            return self.indexer.status()
        if method not in self.routes:
            raise ValueError("Unknown FileOS command.")
        return self.routes[method](args)

    def close(self):
        self.queries.close()
        self.indexer.close()


def main():
    parser = argparse.ArgumentParser(description="FileOS local metadata service")
    parser.add_argument("--db",required=True)
    args = parser.parse_args()
    for stream in (sys.stdin,sys.stdout):
        stream.reconfigure(encoding="utf-8",errors="strict")
    service = Service(os.path.abspath(args.db))
    write_lock = threading.Lock()

    def emit(payload):
        line = json.dumps(payload,ensure_ascii=True,allow_nan=False,separators=(",",":"))
        with write_lock:
            sys.stdout.write(line+"\n")
            sys.stdout.flush()

    def run(request):
        identifier = request.get("id")
        try:
            result = service.dispatch(request.get("method"),request.get("args",{}))
            emit({"id":identifier,"result":result})
        except (BrokenPipeError,ConnectionResetError):
            pass
        except Exception as exc:
            emit({"id":identifier,"error":str(exc)})

    # Keep writes ordered. Long, read-only exports use a separate thread and
    # a separate SQLite snapshot so the catalog remains interactive.
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as exports:
            for line in sys.stdin:
                try:
                    request = json.loads(line)
                    if not isinstance(request,dict):
                        raise ValueError("Expected a request object.")
                    if request.get("method")=="export":
                        exports.submit(run,request)
                    else:
                        run(request)
                except (TypeError,ValueError) as exc:
                    emit({"id":None,"error":str(exc)})
    finally:
        service.close()


if __name__ == "__main__":
    main()
