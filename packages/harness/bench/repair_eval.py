"""Paired, native CLI evaluation of repair changes on a frozen manifest.

Inputs are a local patch-free base archive per SWE instance, immutable public
suite paths, two built CLIs, and separate official grading assets in the host.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import uuid

from humaneval import dump, run_client
from polyglot import INSTRUCTION, blob, grade_tree
from swe_verified import git
from public_check import working_diff

BENCH = Path(__file__).resolve().parent


def prepare_swe(archive, project):
    with tarfile.open(archive) as src:
        for member in src:
            _, _, relative = member.name.partition("/")
            if not relative:
                continue
            member.name = relative
            src.extract(member, project, filter="data")
    git(project, "init", "-q")
    git(project, "add", "-f", ".")
    git(project, "commit", "-qm", "base")


def exercise(repo):
    test = blob(repo, "tree_building_test.py")
    return {"task_id": "polyglot/python-tree-building", "prompt": blob(repo, "tree_building.py"),
            "test": test, "count": sum(s.startswith("    def test_") for s in test.splitlines()),
            "instructions": blob(repo, ".docs/instructions.md") + "\n" + blob(repo, ".docs/instructions.append.md")}


def execute(opt, inputs, images, public, label, arm, team=False, preflight=False):
    is_exercise = label == "tree-building"
    identifier = label + ("-team" if team else "")
    folder = opt.state / ("preflight" if preflight else arm) / identifier
    receipt = folder / "result.json"
    if not preflight and receipt.is_file():
        done = json.loads(receipt.read_text())
        if (done["case"], done["arm"], done["team"]) != (label, arm, team):
            raise ValueError("Mismatched receipt: " + str(receipt))
        print("already recorded", arm, identifier, flush=True)
        return
    folder.mkdir(parents=True, exist_ok=False)
    proc_label = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix="roppo-repair-") as temporary:
        root = Path(temporary).resolve()
        project, state = root / "project", root / "client"
        project.mkdir()
        state.mkdir()
        public_command = [sys.executable, "-B", str(BENCH / "public_check.py"), "--docker-host", opt.docker_host,
                          "--run-label", proc_label]
        if is_exercise:
            row = exercise(opt.polyglot)
            (project / "tree_building.py").write_text(row["prompt"])
            (project / "INSTRUCTIONS.md").write_text(row["instructions"])
            (project / "tree_building_test.py").write_text(row["test"])
            pristine = root / "public"
            pristine.mkdir()
            (pristine / "tree_building_test.py").write_text(row["test"])
            public_command += ["--image", images[opt.python_image_case]["digest"], "--test", "tree_building_test",
                               "--unittest-source", str(pristine)]
            prompt = INSTRUCTION
            if team:
                prompt += (" Use the delegate tool first. In one batch ask two read-only assistants for a "
                           "short review: one gets tree_building.py, the other gets INSTRUCTIONS.md and "
                           "tree_building_test.py. Use their findings to complete the edit yourself.")
        else:
            row = inputs[label]
            prepare_swe(opt.state / (label + ".tar.gz"), project)
            public_command += ["--image", images[label]["digest"], "--base", row["base_commit"],
                               "--test", public[label]]
            prompt = ("Implement the following issue in the current " + row["repo"].split("/")[-1] +
                      " repository. Inspect the source and save your implementation as edits inside the repository. "
                      "A separate evaluator runs its regression suite.\n\n" + row["problem_statement"])
        if preflight:
            run = subprocess.run(public_command, cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=65)
            (folder / "public.log").write_bytes(run.stdout)
            dump(folder / "status.json", {"exit": run.returncode, "suite": public.get(label, "tree_building_test")})
            print("public starter", identifier, run.returncode, flush=True)
            return
        opt.cli = opt.before if arm == "before" else opt.after
        opt.public_test_command = public_command if arm == "after" else None
        try:
            result = run_client("harness-team" if team else "harness", project, state, folder, opt, prompt)
        finally:
            # After a hard CLI timeout, reclaim only this trial's offline test container.
            docker = ["docker", "--host", opt.docker_host]
            ids = subprocess.check_output(docker + ["ps", "-aq", "--filter", "label=roppo.public-trial=" + proc_label],
                                          text=True).split()
            if ids:
                subprocess.run(docker + ["rm", "-f", *ids], check=True)
        result.update(case=label, arm=arm, team=team, prompt_sha256=hashlib.sha256(prompt.encode()).hexdigest())
        if is_exercise:
            target = project / "tree_building.py"
            code = target.read_text() if target.is_file() and not target.is_symlink() else ""
            (folder / "tree_building.py").write_text(code)
            passed, judge = grade_tree(code, row)
            result.update(official=passed, judge=judge, changed=code != row["prompt"])
        else:
            patch = working_diff(project).decode()
            (folder / "candidate.patch").write_text(patch)
            pred = opt.state / "submissions" / label / arm
            pred.mkdir(parents=True, exist_ok=False)
            dump(pred / "prediction.json", {"instance_id": label, "model_name_or_path": arm, "model_patch": patch})
            result.update(changed=bool(patch))
        dump(folder / "result.json", result)
        print(arm, identifier, "exit", result["exitcode"], "changed", result["changed"],
              "seconds", result["wall_s"], "tokens", result["reported_tokens"], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["state", "before", "after", "polyglot"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--docker-host", required=True)
    parser.add_argument("--endpoint", default="http://127.0.0.1:19272/v1")
    parser.add_argument("--model", default="qwen3-8b")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args()
    args.state, args.before, args.after = args.state.resolve(), args.before.resolve(), args.after.resolve()
    args.harness_extended_files = True
    plan = json.loads((args.state / "plan.json").read_text())
    cases = [(case, False) for case in plan["swe_instances"]]
    cases[1:1] = [("tree-building", False), ("tree-building", True)]
    inputs = {r["instance_id"]: r for r in json.loads((args.state / "instances.json").read_text())}
    images = json.loads((args.state / "images.json").read_text())
    args.python_image_case = plan["swe_instances"][0]
    for i, (label, team) in enumerate(cases):
        if args.preflight:
            if not team:
                execute(args, inputs, images, plan["public_modules"], label, "before", preflight=True)
            continue
        for arm in (["before", "after"] if i % 2 == 0 else ["after", "before"]):
            execute(args, inputs, images, plan["public_modules"], label, arm, team)


if __name__ == "__main__":
    main()
