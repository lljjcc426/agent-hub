"""Run independent, paired Qwen calls and grade with the unmodified upstream LoCoMo QA functions."""
import argparse
import ast
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import statistics
import string
import time
import urllib.request

def ask(job, args):
    mode, row = job
    messages=[{"role":"system","content":row["instruction"]},{"role":"user","content":row[mode]+"\n\nQuestion: "+row["question"]}]
    raw=json.dumps(dict(model=args.model,messages=messages,temperature=0,seed=42,max_tokens=48)).encode()
    started=time.monotonic()
    req=urllib.request.Request(args.endpoint+"/v1/chat/completions",data=raw,headers={"Content-Type":"application/json"})
    for i in range(3):
        try:
            with urllib.request.urlopen(req,timeout=180) as res: obj=json.load(res)
            return dict(id=row["id"],mode=mode,prediction=obj["choices"][0]["message"]["content"],usage=obj["usage"],
                        wall_s=round(time.monotonic()-started,3))
        except (OSError,KeyError) as exc:
            if i==2: return dict(id=row["id"],mode=mode,error=str(exc))
            time.sleep(1)
def upstream(path):
    import numpy as np
    import regex
    from nltk.stem import PorterStemmer
    names={"normalize_answer","f1_score","f1","eval_question_answering"}
    tree=ast.parse(path.read_text())
    funcs=[s for s in tree.body if isinstance(s,ast.FunctionDef) and s.name in names]
    assert names=={s.name for s in funcs}
    scope={"string":string,"Counter":Counter,"np":np,"regex":regex,"ps":PorterStemmer()}
    exec(compile(ast.Module(body=funcs,type_ignores=[]),str(path),"exec"),scope)
    return scope["eval_question_answering"]
def run(args):
    rows=json.loads((args.out/"selected.json").read_text())
    predictions=args.out/"predictions.jsonl"
    cached={(p["mode"],p["id"]):p for p in (map(json.loads,predictions.read_text().splitlines()) if predictions.exists() else []) if "error" not in p}
    jobs=[(m,r) for r in rows for m in ["recent","ranked"] if (m,r["id"]) not in cached]
    jobs.sort(key=lambda j: hashlib.sha256(("interleave/"+j[0]+"/"+j[1]["id"]).encode()).digest())
    with predictions.open("a",buffering=1) as f,ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i,p in enumerate(pool.map(lambda j:ask(j,args),jobs)):
            print(json.dumps(p),file=f,flush=True)
            cached[p["mode"],p["id"]]=p
            if (i+1)%50==0: print(i+1,"/",len(jobs),flush=True)
    scorer=upstream(args.scorer)
    scores={}
    for mode in ["recent","ranked"]:
        qas=[dict(r,prediction=cached[mode,r["id"]].get("prediction","")) for r in rows]
        values=scorer(qas)[0]
        for r,v in zip(qas,values):
            r["score"]=float(v)
        stats={}
        for name,group in [("all",qas),("answerable",[r for r in qas if r["category"]!=5])]+[(str(cat),[r for r in qas if r["category"]==cat]) for cat in range(1,6)]:
            stats[name]={"n":len(group),"score":statistics.mean(r["score"] for r in group)}
        ps=[cached[mode,r["id"]] for r in rows]
        scores[mode]=dict(metrics=stats,errors=sum("error" in p for p in ps),
                          input_tokens=sum(p.get("usage",{}).get("prompt_tokens",0) for p in ps),
                          output_tokens=sum(p.get("usage",{}).get("completion_tokens",0) for p in ps))
        (args.out/(mode+"-scores.json")).write_text(json.dumps([{k:r[k] for k in ("id","category","answer","prediction","score")} for r in qas],indent=2))
    retrieval=json.loads((args.out/"retrieval.json").read_text())
    labels=[r for r in retrieval if r["category"]!=5 and r["gold"]]
    for m in scores:
        scores[m]["gold_evidence_recall"]=statistics.mean(sum(g in r["evidence"][m] for g in r["gold"])/len(r["gold"]) for r in labels)
        scores[m]["retrieval_n"]=len(labels)
    (args.out/"summary.json").write_text(json.dumps(scores,indent=2))
    print(json.dumps(scores))
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out",required=True,type=Path)
    p.add_argument("--endpoint",default="http://127.0.0.1:19583")
    p.add_argument("--model",default="qwen3-8b")
    p.add_argument("--scorer",required=True,type=Path)
    p.add_argument("--workers",type=int,default=2)
    run(p.parse_args())
