"""Recalculate the recorded model usage and check the independent task evidence offline."""
import hashlib
import json
from pathlib import Path


STUDY = Path(__file__).resolve().parent
RUNS = STUDY / "runs"
USAGE = {"input": "inputTokens", "output": "outputTokens", "cached": "cachedInputTokens"}


def equal(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label}: {actual!r} != {expected!r}")


def check_result(run):
    if "modelSamples" in run:
        try:
            codes = json.loads(run["run"]["output"])
        except (ValueError, TypeError):
            codes = None
        return run["run"]["status"] == "completed" and run["correctReports"] and codes == run["expected"]
    if "source" in run:
        expected = run["source"].replace("worker_timeout_seconds=20", "worker_timeout_seconds=35")
        equal(expected, run["expected"], "expected file")
        applied = {"actor": "parent", "name": "apply_artifact", "type": "tool.completed"} in run["tools"]
        return run["run"]["status"] == "completed" and run["actual"] == expected and applied
    evidence = hashlib.sha256(run["evidence"].encode()).hexdigest()
    equal(evidence, run["evidenceSha256"], "fixture")
    readers = {op["owner"] for op in run["operations"] if op["name"] == "file_read"}
    direct = run["key"].startswith("direct-")
    fetched = readers == {"parent"} if direct else readers == {"child"} and run["childReportExact"]
    return run["status"] == "completed" and run["output"].strip() == run["expected"] and fetched


def model_usage(run):
    samples = run["modelSamples"] if "modelSamples" in run else run["samples"]
    totals = run["totals"]
    complete = run.get("completeMetering", run.get("complete"))
    for short, full in USAGE.items():
        key = full if full in totals else short
        observed = sum(sample["usage"][full] for sample in samples)
        if complete is False:
            equal(totals[key], None, key + " with missing receipts")
            if "observedTotals" in run:
                equal(run["observedTotals"][key], observed, "partial " + key)
        else:
            equal(totals[key], observed, key)
        if "byRole" in run:
            for role, values in run["byRole"].items():
                own = [s for s in samples if s.get("owner", s.get("role")) == role]
                equal(values[key], sum(s["usage"][full] for s in own), role + " " + key)
    if complete is False:
        return None
    if "attemptedQwenCalls" in run:
        equal(len(samples), run["attemptedQwenCalls"], "attempted calls")
    return sum(s["usage"]["inputTokens"] + s["usage"]["outputTokens"] for s in samples)


def verify():
    builds = json.loads((STUDY / "sources/builds.json").read_text())
    records = {p.stem: json.loads(p.read_text()) for p in sorted(RUNS.glob("*.json"))}
    usage = {}
    for name, run in records.items():
        if "passed" not in run:
            continue
        try:
            arm = run.get("arm", run.get("version"))
            equal(run["build"], builds[arm]["distDigest"], "build")
            equal(check_result(run), run["passed"], "verdict")
            usage[name] = model_usage(run)
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError(f"{name}: {error}") from error

    for name in ("replay", "replay-release", "replay-final", "replay-seek"):
        replay = records[name]
        for pair in replay["calibration"]:
            equal(pair["ours"], pair["reported"], name + " tokenizer calibration")
        for run in replay["results"]:
            equal(sum(s["input"] for s in run["samples"]), run["input"], name + " input")
            for role in ("parent", "child"):
                equal(sum(s["input"] for s in run["samples"] if s["role"] == role), run[role], role)
            equal(run["passed"], True, name + " verdict")
    for name in ("grouped-search", "grouped-search-final"):
        for case in records[name]["scenarios"]:
            for metric, total in case["totals"].items():
                equal(sum(s[metric] for s in case["usage"]), total, name + " " + metric)
    patch = records["two-writer-patch"]
    equal(patch["baseline"]["finalFiles"], patch["candidate"]["finalFiles"], "final files")
    for arm in ("baseline", "candidate"):
        row = patch[arm]
        equal(sum(r["tokens"] for r in row["receipts"]), row["counts"]["allToolReceipts"], "tool receipts")
        equal(sum(r["tokens"] for r in row["mutationArgs"]), row["counts"]["writerMutationArguments"], "patch arguments")
    equal(records["proposal-review"]["losslessFilePages"], True, "proposal reconstruction")

    failed = [name for name in usage if not records[name]["passed"]]
    missing = [name for name, total in usage.items() if total is None]
    print(f"{len(usage)} model runs, {len(failed)} failed strict judging, {len(missing)} unknown totals")
    print("Failed:", ", ".join(failed))
    print("Unknown:", ", ".join(missing))
    for before, after in [
        ("latest-mixed-inline", "latest-mixed-compact"),
        ("final-edit-1", "staged-edit-1"),
        ("baseline-direct-1", "final-direct-1"),
        ("baseline-short-1", "candidate-short-1"),
    ]:
        base, candidate = usage[before], usage[after]
        print(f"{before} -> {after}: {base:,} -> {candidate:,} ({(candidate / base - 1):+.1%})")


if __name__ == "__main__":
    verify()
