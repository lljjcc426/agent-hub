"""Prepare a fresh host-side input directory for the frozen repair_eval.py protocol."""
import argparse
import hashlib
import json
import shutil
import tempfile
from pathlib import Path
from urllib.request import urlopen

SOURCES = Path(__file__).resolve().parent / "sources"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def prepare(dataset, state, archives):
    import pyarrow.parquet as parquet

    plan = json.loads((SOURCES / "plan.json").read_text())
    frozen = json.loads((SOURCES / "frozen.json").read_text())
    if digest(dataset) != plan["parquet_sha256"]:
        raise ValueError("Verified parquet digest differs from the recorded dataset")
    if state.exists():
        raise FileExistsError(f"Choose a fresh state directory: {state}")
    ids = plan["swe_instances"]
    selected = parquet.read_table(dataset, filters=[("instance_id", "in", ids)]).to_pylist()
    by_id = {row["instance_id"]: row for row in selected}
    if len(selected) != len(ids) or set(by_id) != set(ids):
        raise ValueError("Unexpected instance selection")

    state.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="qwen-repair-inputs-", dir=state.parent) as temp:
        staged = Path(temp) / "state"
        staged.mkdir()
        for name in ("plan.json", "images.json"):
            shutil.copyfile(SOURCES / name, staged / name)
        for instance in ids:
            row = by_id[instance]
            base = plan["bases"][instance]
            if row["base_commit"] != base:
                raise ValueError(f"Base commit mismatch for {instance}")
            name = instance + ".tar.gz"
            archive = staged / name
            if archives:
                shutil.copyfile(archives / name, archive)
            else:
                with urlopen(f"https://codeload.github.com/{row['repo']}/tar.gz/{base}", timeout=90) as src, archive.open("wb") as dest:
                    shutil.copyfileobj(src, dest)
            if digest(archive) != frozen["archive_sha256"][name]:
                raise ValueError(f"Base archive digest mismatch for {instance}")
        (staged / "instances.json").write_text(json.dumps([by_id[i] for i in ids]) + "\n")
        staged.rename(state)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dataset", type=Path, help="Pinned Verified parquet file")
    cli.add_argument("state", type=Path, help="New host evaluation directory outside all agent workspaces")
    cli.add_argument("--archives", type=Path, help="Read the four cached .tar.gz files from this directory")
    args = cli.parse_args()
    prepare(args.dataset, args.state, args.archives)
