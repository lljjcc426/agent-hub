"""Run against an exclusive local llama-server. Never erase shared inference slots."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent.parent / "bench"
sys.path.insert(0, str(BENCH))
from repair_eval import prepare_swe
from public_check import working_diff

INSTANCE = "pytest-dev__pytest-10081"
ARCHIVE_SHA = "e65773d2b2377dc6c53a265de1795cb630af778b06121354f0036204add83bb3"


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def erase(endpoint):
    for slot in (0, 1):
        url = f"{endpoint}/slots/{slot}?action=erase"
        with urllib.request.urlopen(urllib.request.Request(url, data=b""), timeout=6) as response:
            if json.load(response)["id_slot"] != slot:
                raise RuntimeError("Wrong inference slot")


def run(args, arm, topology, repeat):
    out = args.out / f"{topology}-{arm}-{repeat}"
    out.mkdir(exist_ok=False)
    tree = out / "project"
    tree.mkdir()
    prepare_swe(args.archive, tree)
    build = getattr(args, arm) / "dist"
    settings = {**os.environ, "WIRE_LOG": str(out / "wire.jsonl"),
                "HARNESS_BASE_URL": args.endpoint + "/v1", "HARNESS_PROTOCOL": "chat-completions",
                "HARNESS_MODEL": "qwen3-8b", "HARNESS_MAX_OUTPUT_TOKENS": "512", "HARNESS_STREAM": "0"}
    command = ["node", "--disable-warning=ExperimentalWarning", "--import", str(HERE / "wire.mjs")]
    if topology == "issue":
        rows = json.loads(args.instances.read_text())
        raw = next(i for i in rows if i["instance_id"] == INSTANCE)
        frozen = next(i for i in json.loads((HERE / "frozen.json").read_text())["cases"] if i["instance_id"] == INSTANCE)
        if raw["base_commit"] != frozen["base_commit"] or hashlib.sha256(raw["problem_statement"].encode()).hexdigest() != frozen["problemSha256"]:
            raise ValueError("Wrong public issue or base commit")
        prompt = ("Implement the following issue in the current pytest repository. Inspect the source and save "
                  "your implementation as edits inside the repository. A separate evaluator runs its regression suite.\n\n"
                  + raw["problem_statement"])
        command += [str(build / "cli/bin.js"), "run", "--workspace", str(tree), "--write",
                    "--extended-files", "--steps", "15", "--timeout-ms", "300000",
                    "--db", str(out / "run.sqlite"), "--request-id", "repair", prompt]
    else:
        command += [str(HERE / "audit.mjs"), str(build), str(tree), str(out), topology]
    erase(args.endpoint)
    before = time.monotonic()
    timed_out = False
    with (out / "stdout").open("wb") as stdout, (out / "stderr").open("wb") as stderr:
        try:
            rc = subprocess.run(command, env=settings, cwd=out, stdout=stdout, stderr=stderr, timeout=315).returncode
        except subprocess.TimeoutExpired:
            timed_out, rc = True, 124
    elapsed = round(time.monotonic() - before, 3)
    if topology == "issue":
        (out / "candidate.patch").write_bytes(working_diff(tree))
    save(out / "execution.json", {"arm": arm, "topology": topology, "round": repeat,
                                  "exit": rc, "timeout": timed_out, "wallSeconds": elapsed})
    print(out.name, rc, elapsed, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("archive", "instances", "base", "repeat", "evidence", "out"):
        parser.add_argument("--" + arg, type=lambda x: Path(x).resolve(), required=True)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--suite", choices=["issue", "audit"], required=True)
    args = parser.parse_args()
    if urllib.parse.urlsplit(args.endpoint).hostname != "127.0.0.1":
        parser.error("Use an exclusive loopback server")
    if hashlib.sha256(args.archive.read_bytes()).hexdigest() != ARCHIVE_SHA:
        parser.error("Wrong archive for the registered pytest version")
    args.out.mkdir(exist_ok=True)
    if args.suite == "issue":
        for arm in ("base", "repeat", "evidence"):
            run(args, arm, "issue", 1)
    else:
        for rnd, arms in enumerate((("base", "repeat", "evidence"), ("evidence", "repeat", "base")), 1):
            for topology in ("solo", "team"):
                for arm in arms:
                    run(args, arm, topology, rnd)
