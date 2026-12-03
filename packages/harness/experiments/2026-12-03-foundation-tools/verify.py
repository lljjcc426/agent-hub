"""Recompute repair usage and regrade the archived Direct file changes offline."""
import hashlib
import json
from pathlib import Path
import subprocess


study = Path(__file__).resolve().parent
runs = study / "runs"


def load(path):
    return json.loads(path.read_text())


def verify_repairs():
    sources = load(study / "sources.json")
    cases = ("pallets__flask-5014", "pytest-dev__pytest-10081", "tree-building-team")
    for case in cases:
        prompt_hashes = set()
        for arm, source in sources["cli_builds"].items():
            row = load(runs / arm / (case + ".json"))
            assert (row["case"], row["arm"], row["revision"]) == (case, arm, source["commit"])
            prompt_hashes.add(row["prompt_sha256"])

            requests = row["requests"]
            observed = [request for request in requests if request.get("tokens") is not None]
            usage = row["usage"]
            assert (usage["coverage"], usage["requests"]) == (len(observed), len(requests))
            inputs = sum(request["tokens"][0] for request in observed)
            outputs = sum(request["tokens"][1] for request in observed)
            cached = sum(request["cached_input_tokens"] for request in observed)
            assert (inputs, outputs, cached) == (
                usage["known_input"], usage["known_output"], usage["known_cached_input"]
            )
            total = inputs + outputs
            uncached = total - cached
            assert (total, uncached) == (usage["known_total"], usage["known_uncached_total"])
            expected = (total, uncached) if len(observed) == len(requests) else (None, None)
            assert (usage["total"], usage["uncached_total"]) == expected
            assert sum(role["requests"] for role in row["roles"].values()) == len(requests)

            if row["changed"]:
                suffix = ".py" if case == "tree-building-team" else ".patch"
                artifact = (runs / arm / (case + suffix)).read_bytes()
                assert (len(artifact), hashlib.sha256(artifact).hexdigest()) == (
                    row["submission_bytes"], row["submission_sha256"]
                )
            elif case != "tree-building-team":
                assert (row["submission_bytes"], row["submission_sha256"]) == (0, hashlib.sha256(b"").hexdigest())
            verdict = row["verdict"]
            passed = verdict.get("passed", verdict.get("resolved"))
            print(f"{arm} {case}: measured {len(observed)}/{len(requests)}, "
                  f"known total {total}, known uncached {uncached}, passed {passed}")
        assert len(prompt_hashes) == 1, f"Prompt changed between arms for {case}"


def verify_direct():
    scorer = study.parent / "2026-12-03-batch-artifact-review/score.mjs"
    records = sorted((runs / "direct").glob("*.json"))
    subprocess.run(["node", str(scorer), *map(str, records)], check=True)
    for arm, expected in (("before", [True, False]), ("delivery", [True, True])):
        results = [load(path)["grade"]["passed"] for path in sorted((runs / "direct").glob(arm + "-*.json"))]
        assert results == expected, (arm, results)


def verify_review_fixture():
    fixture = load(runs / "review-token-counts.json")
    values = ("proposed_cache", "accepted_cache", "proposed_queue", "accepted_queue")
    for arm, expected_calls, expected_tokens in (("before", 2, 470), ("after", 1, 235)):
        calls = fixture[arm]["calls"]
        assert len(calls) == expected_calls
        measured = sum(call["argument_tokens"] + call["receipt_tokens"] for call in calls)
        assert fixture[arm]["token_sum"] == measured == expected_tokens
        visible = json.dumps([call["receipt"] for call in calls])
        assert all(value in visible for value in values)


if __name__ == "__main__":
    verify_repairs()
    verify_direct()
    verify_review_fixture()
