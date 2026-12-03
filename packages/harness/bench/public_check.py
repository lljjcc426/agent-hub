"""Run the host-selected public test module in a disposable, offline official image.

The private grading inputs never enter the container. The original visible tests
come from the base commit; submission files are represented by a working-tree diff.
"""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import uuid


def working_diff(project):
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index"), "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_CONFIG_NOSYSTEM": "1"}
        args = ["git", "-c", "core.hooksPath=/dev/null", "-C", str(project)]
        for command in (["read-tree", "HEAD"], ["add", "-A"]):
            subprocess.run(args + command, env=env, check=True)
        return subprocess.check_output(args + ["diff", "--cached", "--binary", "--no-ext-diff", "HEAD"], env=env)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--image", required=True)
    cli.add_argument("--docker-host", required=True)
    cli.add_argument("--base")
    cli.add_argument("--run-label", required=True)
    cli.add_argument("--test", required=True)
    cli.add_argument("--unittest-source", type=Path)
    args = cli.parse_args()
    project = Path.cwd()
    name = "roppo-public-" + uuid.uuid4().hex
    docker = ["docker", "--host", args.docker_host]
    cmd = docker + ["run", "--rm", "--name", name, "--platform", "linux/amd64", "--network", "none", "--label", "roppo.public-trial=" + args.run_label, "-i",
                    "--entrypoint", "/bin/bash"]
    if args.unittest_source:
        cmd += ["-v", str(project) + ":/candidate:ro", "-v", str(args.unittest_source) + ":/public:ro",
                args.image, "-c", 'cd /public && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/candidate python -B -m unittest "$1"',
                "public", args.test]
        patch = b""
    else:
        if not args.base:
            cli.error("provide --base for a repository")
        cmd += [args.image, "-c", """
set -eu
cd /testbed
git reset --hard -q "$1"
cat > /tmp/candidate.patch
if test -s /tmp/candidate.patch; then git apply --binary /tmp/candidate.patch; fi
git restore --source=HEAD -- "$2"
export PATH=/opt/miniconda3/envs/testbed/bin:$PATH
export PYTHONPATH=/testbed/src
export PYTHONDONTWRITEBYTECODE=1
python -m pytest -q --tb=short "$3"
""", "public", args.base, args.test.split("::", 1)[0].split("/")[0], args.test]
        patch = working_diff(project)
    try:
        return subprocess.run(cmd, input=patch, timeout=52).returncode
    finally:
        subprocess.run(docker + ["rm", "-f", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)


if __name__ == "__main__":
    raise SystemExit(main())
