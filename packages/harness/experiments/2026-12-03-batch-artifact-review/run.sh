#!/bin/sh
# Use the frozen two-assistant fixture from the previous experiment against the selected checkout.
set -eu
if [ "$#" -ne 3 ]; then
  echo 'Usage: sh run.sh CHECKOUT QWEN_ROOT_URL NEW_OUTPUT_JSON' >&2
  exit 2
fi
study=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
checkout=$(CDPATH='' cd "$1" && pwd -P)
output=$(CDPATH='' cd "$(dirname "$3")" && pwd -P)/$(basename "$3")
scratch=$(mktemp -d "$checkout/packages/harness/experiments/.batch-review.XXXXXX")
trap 'rm -f "$scratch/run.mjs" "$scratch/score.mjs"; rmdir "$scratch"' EXIT
cp "$study/../2026-12-03-direct-file-proposals/run.mjs" "$scratch/run.mjs"
ln -s "$study/score.mjs" "$scratch/score.mjs"
cd "$checkout"
QWEN_REQUEST_TIMEOUT_MS=420000 DIRECT_TURN_TIMEOUT_MS=1200000 \
  node --import tsx/esm "$scratch/run.mjs" "$2" "$output"
