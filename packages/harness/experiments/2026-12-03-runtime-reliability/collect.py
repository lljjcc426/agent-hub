"""Export selected, inspectable receipts from one private run directory without exposing client profiles."""
import argparse
import ast
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile

from run import HERE, STAGES, CODES, PAGES, event_summary, exercise, paging_grade
from humaneval import judge_source

def save(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    if "requests" not in value:
        path.write_text(json.dumps(value,indent=2,ensure_ascii=False)+"\n")
        return
    fields=[]
    for key,item in value.items():
        if key in ("requests","inference_events"):
            data="[\n    "+",\n    ".join(json.dumps(row,ensure_ascii=False) for row in item)+"\n  ]" if item else "[]"
        else:
            data=json.dumps(item,indent=2,ensure_ascii=False).replace("\n","\n  ")
        fields.append("  "+json.dumps(key)+": "+data)
    path.write_text("{\n"+",\n".join(fields)+"\n}\n")

def clean(value):
    if isinstance(value,str):
        return re.sub(r"/(?:private/)?var/folders/[^\s'\"\],]+","<trial-temp>",value.replace(str(Path.home()),"<home>"))
    if isinstance(value,list): return [clean(v) for v in value]
    if isinstance(value,dict): return {k:clean(v) for k,v in value.items()}
    return value

def aider_tests(patch, checkout):
    row=exercise(checkout)
    tree=ast.parse(row["test"])
    tests=[(c.name,m.name) for c in tree.body if isinstance(c,ast.ClassDef) for m in c.body
           if isinstance(m,ast.FunctionDef) and m.name.startswith("test_")]
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        (root/"tree_building.py").write_text(row["prompt"])
        (root/"INSTRUCTIONS.md").write_text(row["instructions"])
        (root/"tree_building_test.py").write_text(row["test"])
        if patch:
            subprocess.run(["git","apply","--binary","-"],input=patch,cwd=root,check=True)
        code=(root/"tree_building.py").read_text()
    details={}
    for cls,method in tests:
        source=f"""
import types,sys,unittest
implementation=types.ModuleType('tree_building')
sys.modules['tree_building']=implementation
exec(compile({code!r},'tree_building.py','exec'),implementation.__dict__)
tests=types.ModuleType('held_original')
exec(compile({row['test']!r},'held_original.py','exec'),tests.__dict__)
result=unittest.TestResult()
getattr(tests,{cls!r})({method!r}).run(result)
assert result.testsRun == 1 and result.wasSuccessful()
"""
        details[method]=judge_source(source)[0]
    assert len(details)==13
    return details

def export(folder, dst, official, checkout, incident=False):
    raw=json.loads((folder/"result.json").read_text())
    stats,reads=event_summary(folder)
    final=(folder/"stdout.jsonl").read_text().strip()
    answer=json.loads(final.splitlines()[-1])["output"] if final else ""
    record={**raw,**stats}
    record["final_excerpt"]=answer[:650]
    patch=(folder/"candidate.patch").read_bytes()
    record["patch_sha256"]=hashlib.sha256(patch).hexdigest()
    if patch and incident:
        record["incident_patch_utf8"]=patch.decode()
    elif patch:
        path=dst.with_suffix(".patch")
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(patch)
    db=sqlite3.connect((folder/"ledger.sqlite").as_uri()+"?mode=ro",uri=True)
    attempts=[]
    for n,task,run,kind,body in db.execute("select sequence,task_id,run_id,type,data from events where type like 'model.%' order by sequence"):
        value=json.loads(body)
        attempts.append(dict(sequence=n,role="root" if task==run else "child",task_id=task,kind=kind,step=value.get("step"),
                             usage=value.get("usage"),duration_ms=value.get("durationMs")))
    db.close()
    record["inference_events"]=attempts
    if raw["case"]=="forward-pages":
        record["initial_artifact_grade"]=raw["artifact_grade"]
        record["artifact_grade"]=paging_grade(reads,answer)
        record["read_markers_in_call_order"]=[[v for v in PAGES if v in s] for _,r,p,s in reads if r and p=="pages.txt"]
    if raw["case"] in ("role-retry","team-default"):
        record["child_reads"]=[dict(task=t,path=p,codes=[v for v in CODES if v in s]) for t,r,p,s in reads if not r]
    if raw["case"]=="aider-team":
        record["aider_tests"]=aider_tests(patch,checkout)
        assert all(record["aider_tests"].values())==raw["artifact_grade"]
    if "__" in raw["case"]:
        record["official"]=json.loads((official/raw["case"]/(raw["arm"]+".json")).read_text())
    save(dst,clean(record))

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--state",type=Path,required=True)
    p.add_argument("--polyglot",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--aider-repeat",type=Path,help="Retain the infrastructure-affected Aider pair separately")
    a=p.parse_args()
    for stage,cases in STAGES.items():
        for case in cases:
            for arm in ("before","after"):
                rel=Path("stage"+stage)/case/arm
                folder=a.state/rel
                if case=="aider-team" and a.aider_repeat:
                    export(folder,a.output/"incidents"/case/(arm+".json"),a.state/"scored",a.polyglot,incident=True)
                    folder=a.aider_repeat/rel
                export(folder,a.output/"runs"/stage/case/(arm+".json"),a.state/("scored-2b" if stage=="2b" else "scored"),a.polyglot)
            if "__" in case:
                exact = a.state/"unchanged-trees"/case/"report.json"
                if exact.is_file():
                    save(a.output/"controls"/case/"unchanged-tree.json",json.loads(exact.read_text()))
                for control in ("reference","starter"):
                    save(a.output/"controls"/case/(control+".json"),json.loads((a.state/"scored"/case/(control+".json")).read_text()))
