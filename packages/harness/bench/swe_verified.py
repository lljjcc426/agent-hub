"""Submit four native CLI patches on the unmodified Flask checkout of SWE-bench Verified 5014."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

from humaneval import AGENTS, arguments, dump, run_client

INSTANCE = "pallets__flask-5014"
BASE = "7ee9ceb71e868944a46e1ff00b506772a53a4f1d"
ARCHIVE_HASH = "b1a4c83b7d12981b81e5f8d2028a73eacfbd153f4e425504c254a6f177b99997"


def instance(file, instance_id=INSTANCE):
    raw = json.loads(file.read_text())
    rows = [item["row"] for item in raw["rows"]] if isinstance(raw, dict) else raw
    matches = [row for row in rows if row["instance_id"] == instance_id]
    if len(matches) != 1:
        raise ValueError("Expected one row for " + instance_id)
    row = matches[0]
    if instance_id == INSTANCE and row["base_commit"] != BASE:
        raise ValueError("Unexpected Flask base revision")
    return row


def git(project, *args):
    return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Bench",
                                    "-c", "user.email=local@example.invalid", *args], cwd=project, text=True,
                                   env={**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"})


def main():
    cli = arguments(__doc__)
    cli.add_argument("--instance", type=Path, required=True)
    cli.add_argument("--archive", type=Path, required=True)
    cli.add_argument("--harness-extended-files", action="store_true",
                     help="enable the Harness CLI's optional search and patch tools for this variant")
    opt = cli.parse_args()
    opt.output = opt.output.resolve()
    opt.cli = opt.cli.resolve()
    row = instance(opt.instance)
    if hashlib.sha256(opt.archive.read_bytes()).hexdigest() != ARCHIVE_HASH:
        raise ValueError("Source archive mismatch")
    task = ("Implement the following issue in the current Flask repository. Inspect the source and save your "
            "implementation as edits inside the repository. A separate evaluator runs its regression suite.\n\n"
            + row["problem_statement"])
    for agent in opt.agents.split(","):
        if agent not in AGENTS:
            raise ValueError("Unknown client")
        folder = opt.output / INSTANCE / agent
        folder.mkdir(parents=True, exist_ok=False)
        with tempfile.TemporaryDirectory(prefix="swebench-flask-") as temp:
            project = Path(temp).resolve() / "project"
            project.mkdir()
            subprocess.run(["tar", "-xzf", str(opt.archive.resolve()), "--strip-components", "1", "-C", str(project)],
                           check=True)
            git(project, "init", "-q")
            git(project, "add", "-f", ".")
            git(project, "commit", "-qm", "base")
            state = project.parent / "client"
            state.mkdir()
            result = run_client(agent, project, state, folder, opt, task)
            git(project, "add", "-A")
            patch = git(project, "diff", "--cached", "--binary", "--no-ext-diff")
            (folder / "candidate.patch").write_text(patch)
            dump(folder / "prediction.json", {"instance_id": INSTANCE, "model_name_or_path": agent, "model_patch": patch})
            result.update(task=INSTANCE, changed=bool(patch), patch_sha256=hashlib.sha256(patch.encode()).hexdigest())
            dump(folder / "execution.json", result)
            print(agent, INSTANCE, result["exitcode"], result["wall_s"], len(patch), flush=True)


if __name__ == "__main__":
    main()
