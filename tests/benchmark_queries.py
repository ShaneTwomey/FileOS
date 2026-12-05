from pathlib import Path
import sys,os,time,tempfile,json
from contextlib import closing
sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "backend"))
from indexer import Indexer
from queries import Queries
with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp:
    dbpath=Path(temp)/"state"/"test.sqlite"
    index=Indexer(str(dbpath))
    try:
        query=Queries(index)
        with query.connection() as db:
            def rows():
                for n in range(250000):
                    folder=r"Q:\Synthetic catalog\Group"+str(n//500)
                    name=f"research-{n:06}.pdf"
                    yield (folder+"\\"+name,folder,name,"file","pdf",100+n%50000,1770000000+n,1780000000+n,0,100+n%50000)
            db.executemany("INSERT INTO entries(path,parent,name,kind,ext,size,created,modified,attrs,total_size) VALUES(?,?,?,?,?,?,?,?,?,?)",rows())
        labels={}
        def test(key,fn,validate):
            start=time.perf_counter()
            value=fn()
            labels[key+"_ms"]=round((time.perf_counter()-start)*1000)
            assert validate(value),str(value)[:200]
        test("unique_substring",lambda:query.list_entries({"query":"earch-034582"}),lambda v:v["total"]==1)
        test("compound",lambda:query.list_entries({"directory":r"Q:\Synthetic catalog\Group123","ext":"pdf","minSize":0,"modifiedAfter":1765000000,"sort":"size","desc":True,"limit":75}),lambda v:v["total"]==500 and len(v["items"])==75)
        test("dashboard",lambda:query.dashboard({}),lambda v:v["files"]==250000)
        test("storage_by_type",lambda:query.storage({"group":"type"}),lambda v:v["items"][0]["count"]==250000)
        print(json.dumps(labels))
    finally:
        index.close()
