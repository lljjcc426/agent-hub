"""Compile a specific git tree with the matching installed package lock."""
import argparse
import io
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

def freeze(repo, state, ref):
    pkg = repo / "packages/harness"
    code = subprocess.check_output(["git","-C",str(repo),"rev-parse",ref+"^{commit}"],text=True).strip()
    dest = state / "builds" / code
    dest.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        source = Path(tmp)
        raw = subprocess.check_output(["git","-C",str(repo),"archive",code+":packages/harness","src","tsconfig.json","package.json","package-lock.json"])
        with tarfile.open(fileobj=io.BytesIO(raw)) as archive: archive.extractall(source,filter="data")
        if (pkg/"package-lock.json").read_bytes() != (source/"package-lock.json").read_bytes(): raise RuntimeError("Dependency lock differs")
        (source/"node_modules").symlink_to((pkg/"node_modules").resolve())
        subprocess.run([str(source/"node_modules/.bin/tsc"),"-p",str(source/"tsconfig.json")],cwd=source,check=True)
        dest.mkdir(exist_ok=True)
        if not (dest/"dist").exists(): shutil.copytree(source/"dist",dest/"dist")
        built = {f.relative_to(source/"dist"):f.read_bytes() for f in (source/"dist").rglob("*") if f.is_file()}
        frozen = {f.relative_to(dest/"dist"):f.read_bytes() for f in (dest/"dist").rglob("*") if f.is_file()}
        if built != frozen: raise RuntimeError("Frozen build differs")
        shutil.copyfile(source/"package.json",dest/"package.json")
        if not (dest/"node_modules").exists(): (dest/"node_modules").symlink_to((pkg/"node_modules").resolve())
    print(code,flush=True)

if __name__=="__main__":
    p = argparse.ArgumentParser()
    p.add_argument("repo",type=Path); p.add_argument("state",type=Path); p.add_argument("ref")
    a=p.parse_args()
    freeze(a.repo.resolve(),a.state.resolve(),a.ref)
