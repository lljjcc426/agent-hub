"""Replay four published sessions and identical five held-out questions through each native CLI."""
import argparse
from importlib.util import spec_from_file_location,module_from_spec
import json
from pathlib import Path
import re
import shutil

def sibling(name):
    spec=spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    module=module_from_spec(spec);spec.loader.exec_module(module)
    return module
clients=sibling("context-clients")
scores=sibling("locomo-qwen")
def run(a):
    row=json.loads(a.dataset.read_text())[0]
    # Predeclared chronological prefix; first public QA in each category grounded entirely in that prefix.
    qas=[next(dict(q) for q in row["qa"] if q["category"]==cat and q.get("evidence") and all(re.fullmatch(r"D[1-4]:\d+",e) for e in q["evidence"])) for cat in range(1,6)]
    events=[]
    for i in range(1,5):
        k="session_"+str(i); date=row["conversation"][k+"_date_time"]
        text="\n".join(t["speaker"]+": "+t["text"]+(" [image: "+t["blip_caption"]+"]" if t.get("blip_caption") else "") for t in row["conversation"][k])
        events.append((date,"Record this dated conversation for later questions. Use no files. Reply with just OK.\n"+date+"\n"+text))
    questions="\n".join("Q"+str(i)+": "+q["question"] for i,q in enumerate(qas,1))
    events.append(("questions","From the supplied dated records, give one short answer per question. For missing evidence answer no information available. Use no files. Return a single JSON object with string keys Q1 through Q5.\n"+questions))
    a.out.mkdir(parents=True,exist_ok=True)
    (a.out/"queries.json").write_text(json.dumps(qas,indent=2))
    scorer=scores.upstream(a.scorer)
    rows=[]
    for agent in a.agents:
        day="locomo-prefix"
        where=a.out /agent/day/"result.json"
        if not where.exists(): clients.trial(agent,day,a,events)
        report=json.loads(where.read_text())
        raw=report['answer']; values={}
        decoder=json.JSONDecoder()
        for match in re.finditer(r"\{",raw):
            try:
                parsed,_=decoder.raw_decode(raw[match.start():])
                if isinstance(parsed,dict) and any("Q"+str(i) in parsed for i in range(1,6)): values=parsed;break
            except ValueError:pass
        pred=[dict(q,answer=q.get('answer',''),prediction=str(values.get("Q"+str(i),""))) for i,q in enumerate(qas,1)]
        points=[float(v) for v in scorer(pred)[0]]
        rows.append(dict(agent=agent,questions=5,parsed=sum("Q"+str(i) in values for i in range(1,6)),scores=points,mean=sum(points)/5,
                         answerable_mean=sum(points[:4])/4,answer=raw))
        (a.out/"scores.json").write_text(json.dumps(rows,indent=2))
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out",type=Path,required=True);p.add_argument("--scorer",type=Path,required=True);p.add_argument("--dataset",type=Path,required=True)
    p.add_argument("--agents",nargs="+",default=["roppo","roppo-full","codex","opencode","pi"])
    p.add_argument("--endpoint",default="http://127.0.0.1:19583");p.add_argument("--model",default="qwen3-8b")
    p.add_argument("--cli",type=Path,default=clients.HERE/"dist/cli/bin.js")
    p.add_argument("--codex",default=shutil.which("codex"));p.add_argument("--pi",default=shutil.which("pi"))
    p.add_argument("--opencode",default=shutil.which("opencode") or str(clients.HERE.parents[1]/"node_modules/.bin/opencode"))
    p.set_defaults(pressure=False,timeout=180,context_bytes=8500)
    run(p.parse_args())
