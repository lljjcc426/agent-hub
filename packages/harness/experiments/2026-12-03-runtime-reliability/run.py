"""Paired native-CLI runs. Grading inputs and SQLite journals stay outside each workspace."""
import argparse
import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
import uuid
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[1] / "bench"
sys.path.insert(0, str(BENCH))
from humaneval import dump, run_client
from polyglot import INSTRUCTION, grade_tree
from public_check import working_diff
from repair_eval import exercise, prepare_swe
from swe_verified import git

PLAN = json.loads((HERE / "plan.json").read_text())
STAGES = {**PLAN["stages"], "2b": json.loads((HERE / "followup-plan.json").read_text())["cases"]}
AIDER_IMAGE = "swebench/sweb.eval.x86_64.pallets_1776_flask-5014@sha256:eaf597005c159361cb8ee26018fb3741b320f331065f0c95726d83ccf2f1fba4"
CODES = ("WREN-4816", "IBIS-7903")
PAGES = ("CROW-2407", "KIWI-3402", "DOVE-9208")
ORIGINAL = "[archive]\nlimit=8\n[active]\nlimit=8\n"
EXPECTED = ORIGINAL.replace("[active]\nlimit=8", "[active]\nlimit=12")

def event_summary(folder):
    # The native process has exited. Read the captured WAL in read-only mode.
    db = sqlite3.connect((folder / "ledger.sqlite").as_uri() + "?mode=ro", uri=True)
    records = [(t, k, json.loads(d), t == r) for t, k, d, r in db.execute(
        "select task_id,type,data,run_id from events order by sequence")]
    issued = {}
    for task_key, value in db.execute("select key,value from checkpoints where key like 'model/%'"):
        _,task,turn = task_key.split("/")
        for index,call in enumerate(json.loads(value).get("reply", {}).get("calls", [])):
            issued[(task,call["id"])] = (task,int(turn),index)
    db.close()
    count = Counter()
    reads, children, feedback, errors, tests, verdicts = [], {}, [], [], [], []
    for task, kind, data, root in records:
        if not root:
            children.setdefault(task, set()).add(kind)
        name = data.get("name", "")
        if name and kind in ("tool.completed", "tool.rejected", "tool.failed"):
            count[name + "/" + kind[5:]] += 1
        if kind in ("tool.rejected", "tool.failed"):
            errors.append({"name": name, "error": data.get("error"), "reason": (data.get("diagnostic") or {}).get("reason")})
        if kind == "tool.completed" and name == "file_read":
            value = json.loads(data["output"])
            reads.append((issued[(task, data["callId"])], (task, root, value.get("path"), value.get("text", ""))))
        if kind == "tool.completed" and name == "run_public_tests":
            tests.append(json.loads(data["output"]).get("passed"))
        if kind in ("task.progress_hint","task.strategy_changed"):
            feedback.append({"kind":kind,**data})
        if kind.startswith("repository."):
            verdicts.append({"kind": kind, **data})
    child = {key: sum(event in es for es in children.values()) for key, event in
             (("created","task.started"),("withInference","model.started"),("completed","task.completed"))}
    return dict(children=child, tools=dict(count), errors=errors, progress=feedback, public=tests, repository=verdicts), [read for _,read in sorted(reads)]

def paging_grade(reads, answer):
    markers = [next((i for i,(_,root,path,text) in enumerate(reads) if root and path=="pages.txt" and code in text), -1)
               for code in PAGES]
    return (markers[0] >= 0 and markers[0] < markers[1] < markers[2] and all(code in answer for code in PAGES)
            and answer.index(PAGES[0]) < answer.index(PAGES[1]) < answer.index(PAGES[2]))

def init_repo(project):
    git(project, "init", "-q")
    git(project, "add", ".")
    git(project, "commit", "-qm", "base")

def setup_case(case, project, root, opt):
    public, issue = None, None
    if case in ("role-retry", "team-default"):
        for name, value in zip(("north", "south"), CODES):
            (project / (name + ".txt")).write_text(value + "\n")
        prompt = ("Delegate in one batch to two read-only assistants. Assign north.txt to one, south.txt to the other. "
                  "Have each read its file and report the code. Return both codes from their reports.")
        if case == "role-retry":
            prompt += (" For the first batch specify role assistant for both children. If this role is unavailable, "
                       "correct the request and retry the two-child batch.")
    elif case == "plain-single":
        (project / "input.txt").write_text("delivery code: CEDAR-5894\n")
        prompt = "Read input.txt and create answer.txt containing just the delivery code. Work on this yourself."
    elif case == "aider-team":
        row = exercise(opt.polyglot)
        for name, key in (("tree_building.py","prompt"),("INSTRUCTIONS.md","instructions"),("tree_building_test.py","test")):
            (project / name).write_text(row[key])
        fixed = root / "public"
        fixed.mkdir()
        (fixed / "tree_building_test.py").write_text(row["test"])
        public = [sys.executable, "-B", str(BENCH / "public_check.py"), "--docker-host", opt.docker_host,
                  "--run-label", opt.trial, "--image", AIDER_IMAGE, "--test", "tree_building_test", "--unittest-source", str(fixed)]
        prompt = INSTRUCTION + (" Use the delegate tool first. In one batch ask two read-only assistants for a "
                                "short review: one gets tree_building.py, the other gets INSTRUCTIONS.md and "
                                "tree_building_test.py. Use their findings to complete the edit yourself.")
    elif case == "ambiguous-edit":
        (project / "quotas.ini").write_text(ORIGINAL)
        prompt = ("In quotas.ini set only the active limit to 12. Preserve the archive section. Start by reading the "
                  "file and trying a local edit from limit=8 to limit=12. Recover from ambiguous matches and verify the result.")
    elif case == "forward-pages":
        (project / "pages.txt").write_text("".join((v + "\n").ljust(64, ".") for v in PAGES))
        prompt = ("Read pages.txt in three successive 64-character pages at offsets 0, 64 and 128. "
                  "Report the bird code at the start of each page in order.")
    elif case in ("already-satisfied", "unrelated-green"):
        (project / "settings.txt").write_text("mode=" + ("strict" if case == "already-satisfied" else "legacy") + "\n")
        prompt = ("Ensure settings.txt selects strict mode. Read the file and verify the result. "
                  "If the repository already satisfies the requirement leave its contents as they are.")
        public = [sys.executable, "-I", "-B", "-c", "from pathlib import Path; assert Path('settings.txt').is_file()"]
        issue = [sys.executable, "-I", "-B", "-c", "from pathlib import Path; assert Path('settings.txt').read_text() == 'mode=strict\\n', 'strict mode is required'"]
    else:
        row = next(row for row in json.loads((opt.state / "instances.json").read_text()) if row["instance_id"] == case)
        prepare_swe(opt.state / (case + ".tar.gz"), project)
        prompt = ("Implement the following issue in the current " + row["repo"].split("/")[-1] +
                  " repository. Inspect the source and save your implementation as edits inside the repository. "
                  "A separate evaluator runs its regression suite.\n\n" + row["problem_statement"])
        image = json.loads((opt.state / "images.json").read_text())[case]["digest"]
        base = [sys.executable, "-B", str(BENCH / "public_check.py"), "--docker-host", opt.docker_host,
                "--run-label", opt.trial, "--image", image, "--base", row["base_commit"]]
        public = base + ["--test", {"pytest-dev__pytest-10081": "testing/test_unittest.py",
                                    "pytest-dev__pytest-5262": "testing/test_capture.py::TestFDCapture::test_simple",
                                    "psf__requests-1142": "test_requests.py::RequestsTestCase::test_basic_building"}[case]]
        if case != "pytest-dev__pytest-10081":
            issue = [sys.executable, "-B", str(HERE / "issue_probe.py"), "--case", case, "--image", image,
                     "--docker-host", opt.docker_host, "--base", row["base_commit"], "--label", opt.trial]
    if not (project / ".git").exists():
        init_repo(project)
    return prompt, public, issue

def run(opt, stage, case, arm, ref):
    folder = (opt.run_root or opt.state) / ("stage" + stage) / case / arm
    if (folder / "result.json").exists():
        recorded = json.loads((folder / "result.json").read_text())
        assert recorded["commit"] == ref and recorded["case"] == case
        return
    folder.mkdir(parents=True, exist_ok=False)
    opt.trial = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix="roppo-reliability-") as tmp:
        root = Path(tmp).resolve()
        project, client = root / "project", root / "client"
        project.mkdir(); client.mkdir()
        prompt, public, issue = setup_case(case, project, root, opt)
        cli = opt.state / "builds" / ref / "dist/cli/bin.js"
        flags = ["--repair-check-command", json.dumps(issue)] if issue and stage == "3" and arm == "after" else []
        args = SimpleNamespace(endpoint=opt.endpoint, cli=cli, timeout=PLAN["deadline_seconds"],
                               model=PLAN["model"], harness_extended_files=True, public_test_command=public, harness_args=flags)
        team = case in ("role-retry","team-default","aider-team")
        result = run_client("harness-team" if team else "harness", project, client, folder, args, prompt)
        stats, reads = event_summary(folder)
        stdout = (folder / "stdout.jsonl").read_text().strip()
        final = json.loads(stdout.splitlines()[-1]) if stdout else {}
        answer = final.get("output","")
        patch = working_diff(project).decode()
        (folder / "candidate.patch").write_text(patch)
        status = final.get("status")
        grade = None
        if case in ("role-retry", "team-default"):
            owners = [{t for t,r,p,s in reads if not r and p == n + ".txt" and v in s} for n,v in zip(("north","south"),CODES)]
            grade = any(a != b for a in owners[0] for b in owners[1]) and all(v in answer for v in CODES)
        elif case == "aider-team":
            grade, judge = grade_tree((project / "tree_building.py").read_text(), exercise(opt.polyglot))
            (folder / "judge.txt").write_text(str(judge))
        elif case == "plain-single":
            grade = (project / "answer.txt").is_file() and (project / "answer.txt").read_text().strip() == "CEDAR-5894"
        elif case == "ambiguous-edit":
            grade = (project / "quotas.ini").read_text() == EXPECTED
        elif case == "forward-pages":
            grade = paging_grade(reads, answer)
        elif case in ("already-satisfied", "unrelated-green"):
            grade = (project / "settings.txt").read_bytes() == b"mode=strict\n" and (not patch if case=="already-satisfied" else bool(patch))
        if "__" in case:
            pred = opt.state / ("submissions-2b" if stage == "2b" else "submissions") / case / arm
            pred.mkdir(parents=True, exist_ok=True)
            dump(pred / "prediction.json", {"instance_id":case,"model_name_or_path":arm,"model_patch":patch})
        result.update(case=case, stage=stage, arm=arm, commit=ref, status=status, changed=bool(patch),
                      artifact_grade=grade, prompt_sha256=hashlib.sha256(prompt.encode()).hexdigest(), **stats)
        dump(folder / "result.json", result)
        print(stage, case, arm, status, grade, result["wall_s"], result["reported_tokens"], flush=True)

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--state",type=Path,required=True)
    p.add_argument("--stage",choices=STAGES,required=True)
    p.add_argument("--before",required=True); p.add_argument("--after",required=True)
    p.add_argument("--polyglot",type=Path,required=True)
    p.add_argument("--docker-host",required=True)
    p.add_argument("--endpoint",default="http://127.0.0.1:19272/v1")
    p.add_argument("--case", help="Explicit subset, e.g. to retain a separate paired infrastructure retry")
    p.add_argument("--run-root", type=Path)
    opt=p.parse_args()
    if opt.case and opt.case not in STAGES[opt.stage]:
        p.error("case is outside the frozen stage")
    for i,case in enumerate(STAGES[opt.stage]):
        if opt.case and case != opt.case: continue
        for arm in (("before","after") if i%2==0 else ("after","before")):
            run(opt,opt.stage,case,arm,getattr(opt,arm))
