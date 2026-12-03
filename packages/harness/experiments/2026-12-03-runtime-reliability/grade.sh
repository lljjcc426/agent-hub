#!/bin/sh
# Run from the experiment directory, with the grading venv active.
set -eu
: "${TRIAL_DIR:?Set the absolute path of the completed run directory}"
: "${DOCKER_HOST:?Set the Docker socket URL}"
: "${AIDER:?Set the path of the pinned Aider benchmark checkout}"
export DOCKER_HOST
export HF_HUB_OFFLINE=1
score_case() {
  instance=$1
  submissions=$2
  scores=$3
  shift 3
  digest=$(python -c 'import json,sys;print(json.load(open("environment.json"))["instances"][sys.argv[1]]["image"].split("@")[1])' "$instance")
  python -B ../../bench/score_swe.py --instance "$TRIAL_DIR/instances.json" --instance-id "$instance" \
    --image-digest "$digest" --submissions "$TRIAL_DIR/$submissions" --output "$TRIAL_DIR/$scores/$instance" "$@"
}
for name in psf__requests-1142 pytest-dev__pytest-10081 pytest-dev__pytest-5262; do
  score_case "$name" submissions scored --controls
  score_case "$name" submissions scored
done
score_case pytest-dev__pytest-10081 submissions-2b scored-2b
python -B exact_trees.py --state "$TRIAL_DIR" --docker-host "$DOCKER_HOST"
python -B collect.py --state "$TRIAL_DIR" --polyglot "$AIDER" --output "$TRIAL_DIR/export"
python -B -c 'import json,sys; from pathlib import Path; from score import summarize; print(json.dumps(summarize(Path(sys.argv[1])),indent=2))' "$TRIAL_DIR/export" > "$TRIAL_DIR/export/summary.json"
