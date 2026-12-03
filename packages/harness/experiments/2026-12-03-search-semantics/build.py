"""Rebuild all frozen study arms under a new directory using the repository's installed dependencies."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
meta = json.loads((HERE / "frozen.json").read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
opt = parser.parse_args()
out = opt.output.resolve()
out.mkdir(exist_ok=False)
pkg = Path("packages/harness")
modules = ROOT / pkg / "node_modules"
if not (modules / "typescript/bin/tsc").is_file():
    raise RuntimeError("Install the root workspace dependencies from the lockfile first")
archive = out / "base.tar"
subprocess.run(["git", "-C", str(ROOT), "archive", "-o", str(archive), meta["runtimeBase"],
                str(pkg / "src"), str(pkg / "tsconfig.json"), str(pkg / "package.json")], check=True)
for arm in ("base", "repeat", "evidence"):
    tree = out / arm
    tree.mkdir()
    with tarfile.open(archive) as tar:
        tar.extractall(tree, filter="data")
    if arm != "base":
        subprocess.run(["patch", "--batch", "-p1", "-i", str(HERE / (arm + ".patch"))], cwd=tree, check=True)
    package = tree / pkg
    (package / "node_modules").symlink_to(modules, target_is_directory=True)
    subprocess.run(["node", str(modules / "typescript/bin/tsc"), "-p", "tsconfig.json"], cwd=package, check=True)
    dist = package / "dist"
    h = hashlib.sha256()
    for f in sorted(dist.rglob("*")):
        if f.is_file():
            h.update(f.relative_to(dist).as_posix().encode() + b"\0" + hashlib.sha256(f.read_bytes()).digest())
    if h.hexdigest() != meta["arms"][arm]:
        raise RuntimeError(arm + " compiled digest differs: " + h.hexdigest())
    print(arm, h.hexdigest(), flush=True)
