#!/bin/sh
set -eu

# Roppo runs this in the ticket directory. A resumed ticket keeps its commits and edits.
if [ -d repo/.git ]; then exit 0; fi
stage=$(mktemp -d .prepare-repo.XXXXXX)
trap 'rm -rf "$stage"' EXIT
git clone --no-local --single-branch --no-tags -- "$ROPPO_SOURCE_DIR" "$stage/repo"
git -C "$stage/repo" switch -C "roppo/$(basename "$PWD")"
# This private clone has no access to the user's HOME when the Worker runs.
for key in user.name user.email author.name author.email committer.name committer.email; do
  if value=$(git -C "$ROPPO_SOURCE_DIR" config --get "$key"); then
    git -C "$stage/repo" config --local "$key" "$value"
  fi
done
git -C "$stage/repo" remote remove origin
mv "$stage/repo" .
