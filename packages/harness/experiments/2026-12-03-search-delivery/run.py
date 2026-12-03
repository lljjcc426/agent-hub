"""Run fresh native CLI pairs with one shared budget per run. Host grading is separate."""
import argparse
import gzip
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[1] / "bench"
sys.path.insert(0, str(BENCH))
from humaneval import run_client
from polyglot import INSTRUCTION, grade_tree, blob, COMMIT
from public_check import working_diff
from repair_eval import exercise, prepare_swe
from swe_verified import git

PLAN = json.loads((HERE / "plan.json").read_text())
PUBLIC = json.loads((HERE / "public.json").read_text())
TEAM = (" Use the delegate tool to ask two read-only assistants for separate, bounded investigations. "
        "Give each the relevant existing files. Use their findings to make and verify the implementation in the shared workspace.")
CASES = PLAN["known"] + PLAN["heldout"]
def sha(data):
    return hashlib.sha256(data).hexdigest()

def write(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    part = path.with_suffix(".tmp")
    part.write_text(json.dumps(value, ensure_ascii=False, separators=(",",":"))+"\n")
    part.replace(path)

def tree_hash(folder):
    h = hashlib.sha256()
    for path in sorted(folder.rglob("*")):
        if path.is_file():
            h.update(path.relative_to(folder).as_posix().encode()+b"\0"+hashlib.sha256(path.read_bytes()).digest())
    return h.hexdigest()

def setup(opt, case, root, label):
    project = root / "project"
    project.mkdir()
    host = [sys.executable, "-B", str(BENCH / "public_check.py"), "--docker-host", opt.docker_host, "--run-label", label]
    image_case = case if case != "tree-building" else "pallets__flask-5014"
    metadata = json.loads((opt.state/"inputs"/(image_case+".image.json")).read_text())
    if sha((opt.state/"inputs"/(image_case+".tar.gz")).read_bytes()) != metadata["archive_sha256"]:
        raise ValueError("Archive changed: "+image_case)
    if case == "tree-building":
        row = exercise(opt.polyglot)
        for path, key in [("tree_building.py","prompt"),("INSTRUCTIONS.md","instructions"),("tree_building_test.py","test")]:
            (project/path).write_text(row[key])
        git(project, "init", "-q")
        git(project, "add", ".")
        git(project, "commit", "-qm", "base")
        frozen = root / "public"
        frozen.mkdir()
        (frozen/"tree_building_test.py").write_text(row["test"])
        return project, INSTRUCTION, [sys.executable,"-B",str(HERE/"public_aider.py"),str(frozen/"tree_building_test.py")],row
    row = opt.rows[case]
    prepare_swe(opt.state/"inputs"/(case+".tar.gz"),project)
    host += ["--image",metadata["image"],"--base",row["base_commit"],"--test",PUBLIC[case]]
    prompt = ("Implement the following issue in the current " + row["repo"].split("/")[-1] +
              " repository. Inspect the source and save your implementation as edits inside the repository. "
              "A separate evaluator runs its regression suite.\n\n" + row["problem_statement"])
    return project, prompt, host, row

def tree_grade(code, row):
    passed, log = grade_tree(code, row)
    ran = re.search(r"Ran (\d+) tests?",log)
    failures = re.findall(r"(?:failures|errors)=(\d+)",log)
    count = row["count"] if passed else int(ran[1])-sum(map(int,failures)) if ran and failures else None
    return {"resolved":passed, "passed_tests":count, "total_tests":row["count"], "judge":log[-1000:]}

def trace(dbfile, project):
    db = sqlite3.connect(dbfile.as_uri()+"?mode=ro",uri=True)
    tasks, events = {}, []
    for task,kind,data in db.execute("select task_id,type,data from events order by sequence"):
        data = json.loads(data)
        if kind == "task.started":
            tasks[task] = "parent" if not tasks else "assistant-"+str(len(tasks))
        events.append((task,kind,data))
    calls = {}
    for key, val in db.execute("select key,value from checkpoints where key like 'model/%'"):
        _,task,turn = key.split("/")
        for call in json.loads(val).get("reply",{}).get("calls",[]):
            try: args = json.loads(call["arguments"])
            except ValueError: args = {}
            calls[(task,call["id"])] = (int(turn),args)
    db.close()
    role_counts = {r:Counter() for r in tasks.values()}
    outcomes, notes = [], []
    for task,kind,data in events:
        if isinstance(data.get("error"), str):
            data["error"] = data["error"].replace(str(project) + "/", "./")
        role = tasks.get(task,"parent")
        counts = role_counts.setdefault(role,Counter())
        if kind in ("model.started","model.completed"):
            counts[kind] += 1
            for key in ("inputTokens","outputTokens","cachedInputTokens"):
                counts[key] += (data.get("usage") or {}).get(key,0)
        if kind in ("task.progress_hint","task.strategy_changed","task.failed"):
            notes.append({"role":role,"event":kind,**{k:v for k,v in data.items() if k in ("reason","count","name","error")}})
        if kind not in ("tool.completed","tool.rejected","tool.failed","tool.unknown"): continue
        turn,args = calls.get((task,data["callId"]),(None,{}))
        item = {"role":role,"turn":turn,"name":data["name"],"outcome":kind}
        for k in ("path","directory","paths","query","regex","offset","limit","startLine","endLine","glob"):
            if k in args: item[k] = args[k]
        if "edits" in args and isinstance(args["edits"],list):
            item["edit_count"] = len(args["edits"])
        if kind != "tool.completed":
            item["error"] = str(data.get("error",""))[:320]
            diagnostic = data.get("diagnostic") or {}
            for k in ("editIndex","matchCount","reason","revision"):
                if k in diagnostic: item[k] = diagnostic[k]
        elif item["name"] in ("file_search","run_public_tests","file_patch","file_edit","apply_artifact"):
            try: output = json.loads(data["output"])
            except (ValueError,KeyError): output = {}
            if isinstance(output,dict):
                if "matches" in output:
                    item["hits"] = sum(len(m.get("hits",[m])) for m in output["matches"])
                    item["nextOffset"] = output.get("nextOffset")
                for k in ("passed","path","revision"):
                    if k in output: item[k] = output[k]
        outcomes.append(item)
    return {"roles":role_counts,"tools":outcomes,"notes":notes}

def one(opt, stage, arm, case, mode, rep):
    build = opt.builds[arm]
    identifier = f"{stage}/{case}/{mode}/{rep}-{arm}"
    record = opt.output/"runs"/(identifier+".json")
    if record.exists():
        saved = json.loads(record.read_text())
        if saved["build"] != build or saved["trial"] != identifier: raise ValueError("Mismatched resume receipt")
        return
    with tempfile.TemporaryDirectory(prefix="harness-pair-") as tmp:
        root = Path(tmp).resolve()
        label = uuid.uuid4().hex
        project,prompt,public,row = setup(opt,case,root,label)
        if mode == "team": prompt += TEAM
        client, raw = root/"client", root/"capture"
        client.mkdir()
        raw.mkdir()
        args = SimpleNamespace(endpoint=opt.endpoint,model=PLAN["model"],timeout=PLAN["deadline_seconds"],
             cli=opt.state/"builds"/build["commit"]/"dist/cli/bin.js",public_test_command=public,
             harness_extended_files=True,harness_context_tokens=PLAN["context_tokens_per_slot"],
             harness_args=["--steps",str(PLAN["shared_step_cap"]),"--max-tokens",str(PLAN["shared_token_cap"]),
                           "--max-children","2","--depth","1","--concurrency","2"])
        try:
            # A timed-out CLI can leave its last upstream response winding down. No new trial is
            # admitted until both slots are idle. clear_slots checks before any client is started.
            idle_deadline = time.monotonic() + 300
            while True:
                try:
                    result = run_client("harness-team" if mode == "team" else "harness",project,client,raw,args,prompt)
                    break
                except RuntimeError as error:
                    if str(error) != "A client is still using the benchmark server" or time.monotonic() >= idle_deadline: raise
                    time.sleep(2)
        finally:
            if case != "tree-building":
                docker = ["docker","--host",opt.docker_host]
                ids = subprocess.check_output(docker+["ps","-aq","--filter","label=roppo.public-trial="+label],text=True).split()
                if ids: subprocess.run(docker+["rm","-f",*ids],check=True)
        if result["model_requests"] == 0:
            raise RuntimeError("No model request: "+(raw/"stderr.log").read_text()[-1000:])
        patch = working_diff(project)
        patch_hash = sha(patch)
        if patch:
            f = opt.output/"patches"/case/(patch_hash+".patch")
            f.parent.mkdir(parents=True,exist_ok=True)
            f.write_bytes(patch)
        grade = None
        if case == "tree-building":
            target = project/"tree_building.py"
            grade = tree_grade(target.read_text() if target.is_file() and not target.is_symlink() else "",row)
        else:
            pred = opt.state/"predictions"/case/patch_hash/"prediction.json"
            write(pred,dict(instance_id=case,model_name_or_path=patch_hash,model_patch=patch.decode()))
        stats = trace(raw/"ledger.sqlite", project)
        stdout = (raw/"stdout.jsonl").read_text().splitlines()
        final = json.loads(stdout[-1]) if stdout else {}
        requests = [{k:v for k,v in req.items() if k in ("tokens","cached_input_tokens","elapsed_s","http_status","transport_error")}
                    for req in result["requests"] if req.get("model")]
        known = [r for r in requests if "tokens" in r]
        usage = {"requests":len(requests),"covered":len(known),"input":sum(r["tokens"][0] for r in known),
                 "output":sum(r["tokens"][1] for r in known),"cached_input":sum(r.get("cached_input_tokens",0) for r in known)}
        if usage["input"]+usage["output"] > PLAN["shared_token_cap"]: raise RuntimeError("Budget exceeded")
        # Exact local journal and process output stay compressed; the public export retains the measurements and actual patches.
        archive = opt.state/"raw"/identifier
        archive.mkdir(parents=True,exist_ok=True)
        for f in raw.iterdir():
            if f.is_file() and not f.name.endswith("-shm"):
                with f.open("rb") as r, gzip.open(archive/(f.name+".gz"),"wb") as out: shutil.copyfileobj(r,out)
        write(record,dict(trial=identifier,case=case,stage=stage,mode=mode,arm=arm,rep=rep,build=build,
                          prompt_sha256=sha(prompt.encode()),patch_sha256=patch_hash,patch_bytes=len(patch),
                          seconds=result["wall_s"],exit=result["exitcode"],timeout=result["timeout"],
                          status=final.get("status"),cleared_slots=result["cleared_slots"],usage=usage,requests=requests,
                          aider=grade,**stats))
        print(identifier,result["wall_s"],usage,grade and grade["resolved"],flush=True)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--state",type=Path,required=True)
    p.add_argument("--output",type=Path,default=HERE)
    p.add_argument("--polyglot",type=Path,required=True)
    p.add_argument("--docker-host",required=True)
    p.add_argument("--endpoint",default="http://127.0.0.1:19272/v1")
    p.add_argument("--stage",choices=PLAN["stages"])
    p.add_argument("--before")
    p.add_argument("--after")
    p.add_argument("--preflight",action="store_true")
    p.add_argument("--case",choices=CASES,help="Run a frozen subset first; the full pass resumes from receipts")
    opt = p.parse_args()
    opt.state=opt.state.resolve()
    opt.output=opt.output.resolve()
    opt.rows={r["instance_id"]:r for r in json.loads((opt.state/"inputs/instances.json").read_text())}
    if git(opt.polyglot,"rev-parse","HEAD").strip()!=COMMIT: raise ValueError("Aider checkout changed")
    if opt.preflight:
        for case in CASES:
            if opt.case and case != opt.case: continue
            with tempfile.TemporaryDirectory(prefix="harness-preflight-") as tmp:
                project,_,host,row = setup(opt,case,Path(tmp).resolve(),uuid.uuid4().hex)
                proc=subprocess.run(host,cwd=project,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=75)
                log=proc.stdout.decode(errors="replace")
                if "tree-building" == case:
                    starter,reference=tree_grade(row["prompt"],row),tree_grade(blob(opt.polyglot,".meta/example.py"),row)
                    if starter["resolved"] or not reference["resolved"] or proc.returncode!=1 or "Ran 13 tests" not in log: raise RuntimeError(log[-1200:])
                    write(opt.output/"controls"/case/"results.json",{"starter":starter,"reference":reference})
                elif proc.returncode: raise RuntimeError(case+" "+log[-1600:])
                write(opt.output/"controls"/case/"public.json",{"exit":proc.returncode,"suite":PUBLIC.get(case,"tree_building_test"),
                    "summary":log.strip().splitlines()[-1]})
                print("public preflight",case,proc.returncode,flush=True)
        return
    opt.builds={}
    for arm,ref in (("before",opt.before),("after",opt.after)):
        if not opt.stage or not ref: p.error("Supply a stage and both frozen revision IDs")
        actual=tree_hash(opt.state/"builds"/ref/"dist")
        opt.builds[arm]={"commit":ref,"dist_sha256":actual}
        revisions=json.loads((HERE/"sources.json").read_text())["revisions"]
        expected_stage = ("baseline" if opt.stage=="empty-search" else "empty-search") if arm=="before" else opt.stage
        if opt.builds[arm] != revisions[expected_stage]: raise ValueError("Unexpected build in "+arm)
    for rep in range(1,PLAN["trials_per_cell"]+1):
        for i,case in enumerate(CASES):
            if opt.case and case != opt.case: continue
            modes=PLAN["modes"] if (i+rep)%2 else list(reversed(PLAN["modes"]))
            for j,mode in enumerate(modes):
                arms=("before","after") if (rep+i+j)%2 else ("after","before")
                for arm in arms: one(opt,opt.stage,arm,case,mode,rep)
if __name__=="__main__":
    main()
