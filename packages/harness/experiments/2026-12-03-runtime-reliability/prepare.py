"""Prepare verified public base archives and host-only grader inputs in a fresh directory."""
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent

def prepare(state, dataset):
    import pyarrow.parquet as pq
    manifest = json.loads((HERE / "environment.json").read_text())
    plan = json.loads((HERE / "plan.json").read_text())
    def sha(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()
    if sha(dataset) != plan["dataset_sha256"]:
        raise ValueError("Unexpected SWE-bench parquet SHA")
    selected = pq.read_table(dataset, filters=[("instance_id", "in", list(manifest["instances"]))]).to_pylist()
    if {row["instance_id"] for row in selected} != set(manifest["instances"]):
        raise ValueError("Missing evaluation instance")
    if state.exists():
        raise FileExistsError(state)
    state.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=state.parent) as tmp:
        root = Path(tmp) / "prepared"
        root.mkdir()
        for row in selected:
            name = row["instance_id"]
            source = manifest["instances"][name]
            assert source["base"] == row["base_commit"]
            with urlopen("https://codeload.github.com/" + row["repo"] + "/tar.gz/" + source["base"],timeout=90) as response:
                archive = root / (name + ".tar.gz")
                with archive.open("wb") as f: shutil.copyfileobj(response,f)
            if sha(archive) != source["archive_sha256"]:
                raise ValueError("Base archive SHA differs: " + name)
        (root / "instances.json").write_text(json.dumps(selected))
        (root / "images.json").write_text(json.dumps({k:{"digest":v["image"]} for k,v in manifest["instances"].items()}))
        root.rename(state)

def build(state, repo):
    manifest = json.loads((HERE/"environment.json").read_text())
    for ref in manifest["builds"]:
        dest = state / "builds" / ref
        dest.parent.mkdir(parents=True,exist_ok=True)
        # A fresh checkout and the package's own lockfile reproduce the CLI used by the runner.
        subprocess.run(["git","-C",str(repo),"worktree","add","--detach",str(dest),ref],check=True)
        pkg = dest / "packages/harness"
        subprocess.run(["npm","ci","--prefix",str(pkg)],check=True)
        subprocess.run(["npm","run","build","--prefix",str(pkg)],check=True)
        (dest / "dist").symlink_to(pkg / "dist",target_is_directory=True)
        h=hashlib.sha256()
        for f in sorted((pkg/"dist").rglob("*")):
            if f.is_file():
                h.update(f.relative_to(pkg/"dist").as_posix().encode()+b"\0"+hashlib.sha256(f.read_bytes()).digest())
        if h.hexdigest() != manifest["builds"][ref]:
            raise ValueError("Compiled distribution SHA differs: " + ref)

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--state",type=Path,required=True)
    p.add_argument("--dataset",type=Path,required=True)
    p.add_argument("--repo",type=Path,help="Also build all frozen revisions")
    a=p.parse_args()
    prepare(a.state.resolve(),a.dataset)
    if a.repo: build(a.state.resolve(),a.repo.resolve())
