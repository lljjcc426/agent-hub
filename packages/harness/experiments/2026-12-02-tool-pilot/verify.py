"""Recompute pilot medians from paired samples and check the recorded files after conflicts."""
import json
from math import isclose
from pathlib import Path
from statistics import median


RUNS = Path(__file__).resolve().parent / "runs"


def read(name):
    return json.loads((RUNS / name).read_text())


def check_pairs(name, arms, timing, aggregate):
    record = read(name)
    for case in record["results"]:
        pairs = case["samples"]
        if len(pairs) != record["pairCount"]:
            raise ValueError(f"{name}: incomplete pairs")
        values = []
        for arm in arms:
            observed = median(pair[arm][timing] for pair in pairs)
            reported = case.get("summaries", case)[arm][aggregate]
            if not isclose(observed, reported, rel_tol=1e-12):
                raise ValueError(f"{name}: {arm} median {observed} != {reported}")
            values.append(f"{observed:.2f}")
        print(name, case.get("pattern", "literal"), case["n"], " -> ".join(values), "ms")


def main():
    for name in ("snapshot-results.json", "snapshot-pinned-results.json"):
        check_pairs(name, ("independent", "exact-manifest"), "batchMs", "medianBatchMs")
    check_pairs("search-results.json", ("parallel", "batch"), "wallMs", "medianMs")
    expected = {
        "same-file": (["tool.completed", "tool.rejected"], {"a": "writer-0"}),
        "disjoint": (["tool.completed", "tool.completed"], {"a": "writer-0", "b": "writer-1"}),
        "external-update": (["tool.rejected"], {"a": "external"}),
    }
    observed = {s["kind"]: (s["applyEvents"], s["final"]) for s in read("proposal-results.json")["scenarios"]}
    if observed != expected:
        raise ValueError(f"proposal outcomes differ: {observed}")
    print("Three proposal outcomes verified")


if __name__ == "__main__":
    main()
