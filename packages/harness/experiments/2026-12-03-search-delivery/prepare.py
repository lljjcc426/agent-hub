"""Prepare the frozen source trees and official x86_64 images outside agent workspaces."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
import pyarrow.parquet as parquet

HERE = Path(__file__).resolve().parent
PLAN = json.loads((HERE / "plan.json").read_text())
def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()

def prepare(state, dataset, local, pull):
    if digest(dataset) != PLAN["dataset_sha256"]:
        raise ValueError("Verified dataset digest mismatch")
    cases = [case for case in PLAN["known"] + PLAN["heldout"] if "__" in case]
    sources = json.loads((HERE / "sources.json").read_text())["instances"]
    rows = parquet.read_table(dataset, filters=[("instance_id", "in", cases)]).to_pylist()
    if set(cases) != {r["instance_id"] for r in rows}:
        raise ValueError("Missing instance")
    state.mkdir(parents=True, exist_ok=True)
    (state / "instances.json").write_text(json.dumps(rows))
    for row in rows:
        name = row["instance_id"]
        if row["base_commit"] != sources[name]["base"]: raise ValueError("Base changed: " + name)
        archive = state / (name + ".tar.gz")
        if not archive.exists():
            if local and (local / archive.name).is_file():
                archive.symlink_to((local / archive.name).resolve())
            else:
                part = archive.with_suffix(".part")
                subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "100", "-o", str(part),
                                "https://codeload.github.com/" + row["repo"] + "/tar.gz/" + row["base_commit"]], check=True)
                part.replace(archive)
        if digest(archive) != sources[name]["archive_sha256"]: raise ValueError("Source archive changed: "+name)
        manifest = state / (name + ".image.json")
        manifest.write_text(json.dumps({key:sources[name][key] for key in ("image","archive_sha256")})+"\n")
        if pull: subprocess.run(["docker","pull","--platform","linux/amd64",sources[name]["image"]],check=True)

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", type=Path, required=True)
    p.add_argument("--dataset", type=Path, required=True)
    p.add_argument("--local", type=Path)
    p.add_argument("--pull",action="store_true",help="Download all pinned official images to the selected Docker daemon")
    a = p.parse_args()
    prepare(a.state.resolve(), a.dataset, a.local, a.pull)
