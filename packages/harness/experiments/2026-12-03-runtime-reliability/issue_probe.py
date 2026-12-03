"""Task-specific, public issue reproductions for the benchmark host. No official grader inputs."""
import argparse
from pathlib import Path
import subprocess
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from public_check import working_diff

# Each observation prints a marker before the host interprets it. A broken checkout
# or a missing test dependency is an infrastructure error, not a reproduced bug.
PROBES = {
    "psf__requests-1142": """
from requests import Request
headers = Request(method='GET', url='http://localhost/example').prepare().headers
print('OBSERVED_REQUEST_HEADER=' + str('Content-Length' in headers))
""",
    "pytest-dev__pytest-5262": """
import os, sys
def test_capture_stream():
    with open('/tmp/roppo-stream-observation', 'w') as out:
        out.write('OBSERVED_CAPTURE_BINARY=' + str('b' in sys.stdout.mode))
""",
}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    for k in ("case","base","image","docker-host","label"):
        p.add_argument("--" + k, required=True)
    a = p.parse_args()
    name = "roppo-issue-" + uuid.uuid4().hex
    docker = ["docker", "--host", a.docker_host]
    script = """
set -eu
cd /testbed
git reset --hard -q "$1"
cat > /tmp/candidate.patch
if test -s /tmp/candidate.patch; then git apply --binary /tmp/candidate.patch; fi
export PATH=/opt/miniconda3/envs/testbed/bin:$PATH
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH=/testbed:/testbed/src
if test "$2" = psf__requests-1142; then
    python -c "$3"
else
    printf '%s' "$3" > /tmp/test_roppo_stream_mode.py
    python -m pytest -q --capture=fd /tmp/test_roppo_stream_mode.py
    cat /tmp/roppo-stream-observation
fi
"""
    try:
        proc = subprocess.run(docker + ["run","--rm","--name",name,"--platform","linux/amd64","--network","none",
                              "--label","roppo.public-trial="+a.label,"-i","--entrypoint","/bin/bash",a.image,"-c",
                              script,"probe",a.base,a.case,PROBES[a.case]], input=working_diff(Path.cwd()),
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=45)
    finally:
        subprocess.run(docker + ["rm","-f",name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
    output = proc.stdout.decode(errors="replace")
    print(output[-3000:])
    marker = "OBSERVED_REQUEST_HEADER=" if a.case == "psf__requests-1142" else "OBSERVED_CAPTURE_BINARY="
    observations = [line for line in output.splitlines() if line in (marker + "True", marker + "False")]
    if proc.returncode or len(observations) != 1:
        return 2
    return 0 if observations[0].endswith("False") else 1

if __name__ == "__main__":
    raise SystemExit(main())
