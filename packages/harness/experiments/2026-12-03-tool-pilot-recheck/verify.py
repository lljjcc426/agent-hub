"""Compare this independent rerun with the pinned pilot's tool outputs and source hashes."""
import json
from pathlib import Path
from statistics import median


STUDY = Path(__file__).resolve().parent
PREVIOUS = STUDY.parent / "2026-12-02-tool-pilot"


def read(root, name):
    return json.loads((root / "runs" / (name + ".json")).read_text())


def equal(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label}: results differ")


def main():
    for name, keys in [
        ("proposal-results", ("distHash", "scenarios")),
        ("snapshot-pinned-results", ("moduleHashes", "seed", "pairCount", "assertions")),
        ("search-results", ("version", "grepSha256", "managerSha256", "seed", "pairCount", "oracle")),
    ]:
        old, new = read(PREVIOUS, name), read(STUDY, name)
        for key in keys:
            equal(new[key], old[key], name + " " + key)
        if name == "proposal-results":
            continue
        labels = ("n", "pattern") if name.startswith("snapshot") else ("n", "matchingRowsPerChild")
        equal([[r[k] for k in labels] for r in new["results"]],
              [[r[k] for k in labels] for r in old["results"]], name + " cases")
        for case in new["results"]:
            equal(len(case["samples"]), old["pairCount"], name + " pair count")
            if case["n"] == 8 and case.get("pattern", "identical") == "identical":
                snapshot = name.startswith("snapshot")
                arms = ("independent", "exact-manifest") if snapshot else ("parallel", "batch")
                metric = "batchMs" if snapshot else "wallMs"
                for arm in arms:
                    value = median(row[arm][metric] for row in case["samples"])
                    print(name, arm, f"{value:.2f} ms")
    failure = read(STUDY, "clean-build-mismatch")
    pinned = json.loads((PREVIOUS / "sources/build.json").read_text())
    equal(failure["retryDistSha256"], pinned["dist"], "rebuilt distribution")
    retained = {Path(path).relative_to("dist").as_posix(): digest
                for path, digest in pinned["retainedBuildFiles"].items()}
    equal(failure["retainedFiles"], retained, "retained files")
    if failure["observedDistSha256"] == pinned["dist"]:
        raise ValueError("the recorded preflight failure does not have a digest mismatch")


if __name__ == "__main__":
    main()
