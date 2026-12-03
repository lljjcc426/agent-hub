"""Aggregate the native/client receipts. Pass output roots in reporting order (first existing client wins)."""
import argparse
from importlib.util import spec_from_file_location,module_from_spec
import json
from pathlib import Path
import sqlite3

spec=spec_from_file_location("bench_client",Path(__file__).with_name("context-clients.py"))
client=module_from_spec(spec)
spec.loader.exec_module(client)

def count_compactions(agent,profile):
    if agent.startswith("roppo"):
        with sqlite3.connect(profile/"ledger.sqlite") as db:
            db.execute("PRAGMA query_only=ON")
            return db.execute("SELECT count(*) FROM events WHERE type='context.compacted'").fetchone()[0]
    if agent=="opencode":
        files=list(profile.rglob("opencode.db"))
        if not files: return None
        with sqlite3.connect(files[0]) as db:
            db.execute("PRAGMA query_only=ON")
            return db.execute("SELECT count(*) FROM part WHERE json_extract(data,'$.type')='compaction'").fetchone()[0]
    files=list(profile.rglob("rollout-*.jsonl")) if agent=="codex" else [profile/"day.jsonl"]
    if not files or not all(f.exists() for f in files): return None
    n=0
    for f in files:
        for line in f.open():
            r=json.loads(line)
            n+=r.get("type")==("compacted" if agent=="codex" else "compaction")
    return n

def collect(roots):
    seen=set()
    rows=[]
    for root in roots:
        for f in sorted(root.resolve().glob("*/*/result.json")):
            data=json.loads(f.read_text())
            agent,day=data["agent"],data["day"]
            if (agent,day) in seen: continue
            seen.add((agent,day))
            turns=json.loads((f.parent/"turns.json").read_text())
            reqs=[r for t in turns for r in t["requests"] if r.get("model")]
            uses=[r["tokens"] for r in reqs if "tokens" in r]
            completed=sum(t["exitcode"]==0 and bool(t["answer"]) for t in turns)
            fields=client.grade(data["answer"],data["expected"]) if completed==6 else [False]*4
            rows.append(dict(agent=agent,day=day,source=root.name,correct_fields=sum(fields),fields=fields,answer=data["answer"],
                completed=completed,attempted=len(turns),compact_events=count_compactions(agent,f.parent/"profile"),
                requests=len(reqs),usage_coverage=len(uses),input=sum(u[0] for u in uses),output=sum(u[1] for u in uses),
                final_input=next((r["tokens"][0] for r in reversed(reqs) if "tokens" in r),None),wall_s=round(data["wall_s"],2),
                strict=completed==6 and all(fields) and len(data["answer"].strip().splitlines())==1 and data["answer"].count("|")==3))
    return rows

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("roots",nargs="+",type=Path)
    args=parser.parse_args()
    args.out.write_text(json.dumps(collect(args.roots),indent=2))
