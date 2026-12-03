import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from run import prepare_swe, erase, save

parser = argparse.ArgumentParser()
for field in ("archive", "base", "out"):
    parser.add_argument("--" + field, type=lambda a: Path(a).resolve(), required=True)
parser.add_argument("--endpoint", required=True)
args = parser.parse_args()
if not args.endpoint.startswith("http://127.0.0.1:") or hashlib.sha256(args.archive.read_bytes()).hexdigest() != "b1a4c83b7d12981b81e5f8d2028a73eacfbd153f4e425504c254a6f177b99997":
    parser.error("Requires a private local server and frozen Flask archive")
root = args.out / "flask-source"
root.mkdir(exist_ok=False)
prepare_swe(args.archive, root)
for rnd, arms in ((1, ("model", "receipts")), (2, ("receipts", "model")), (1, ("withhold",))):
    for arm in arms:
        path = args.out / f"flask-{arm}-{rnd}"
        path.mkdir()
        erase(args.endpoint)
        env = {**os.environ, "HARNESS_BASE_URL": args.endpoint + "/v1", "WIRE_LOG": str(path / "wire.jsonl")}
        start = time.monotonic()
        with (path / "stdout").open("wb") as out, (path / "stderr").open("wb") as err:
            try:
                rc = subprocess.run(["node", str(HERE / "team.mjs"), str(args.base), str(root), str(path), arm],
                                    env=env, stdout=out, stderr=err, timeout=315).returncode
            except subprocess.TimeoutExpired:
                rc = 124
        elapsed = round(time.monotonic() - start, 3)
        save(path / "execution.json", {"arm": arm, "topology": "flask", "round": rnd, "exit": rc,
                                      "timeout": rc == 124, "wallSeconds": elapsed})
        print(path.name, rc, elapsed, flush=True)
