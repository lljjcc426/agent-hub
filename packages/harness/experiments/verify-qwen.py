"""Recompute the two December 3 Qwen archives using the Python standard library."""
import csv
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CLIENTS = ROOT / "2026-12-03-qwen-clients"
REPAIR = ROOT / "2026-12-03-repair-feedback"


def read(path):
    return json.loads(path.read_text())


def csv_rows(archive):
    with (archive / "runs/trials.csv").open(newline="") as stream:
        return list(csv.DictReader(stream))


def verify_files(archive):
    recorded = {}
    for line in (archive / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split("  ", 1)
        assert name not in recorded, name
        recorded[name] = digest
    actual = {p.relative_to(archive).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in archive.rglob("*") if p.is_file() and p.name != "SHA256SUMS"}
    assert recorded == actual, f"Archive contents differ from {archive.name}/SHA256SUMS"


def verify_usage(receipt, calls, metered):
    requests = receipt["requests"]
    observed = [q["tokens"] for q in requests if "tokens" in q]
    assert (len(requests), len(observed)) == (calls, metered)
    totals = [sum(tokens[i] for tokens in observed) for i in (0, 1)] if observed else None
    assert receipt["observed_tokens"] == totals
    assert receipt["complete_tokens"] == (totals if calls == metered else None)
    return totals


def verify_clients():
    rows = csv_rows(CLIENTS)
    with (CLIENTS / "runs/receipts.jsonl").open() as stream:
        records = [json.loads(line) for line in stream]
    receipts = {x["receipt"]: x for x in records}
    assert len(rows) == 278 and len(records) == len(receipts) == 262
    assert set(receipts) == {r["receipt"] for r in rows}
    for r in rows:
        x = receipts[r["receipt"]]
        calls, metered = int(r["model_requests"]), int(r["metered_requests"])
        assert (x["model_requests"], x["usage_coverage"]) == (calls, metered)
        assert verify_usage(x, calls, metered) == [int(r["input_tokens"]), int(r["output_tokens"])]
        assert (x["task"], x["agent"]) == (r["task"], r["client"])
        assert [int(x[k]) for k in ("pass", "tests_passed", "changed", "timeout")] == [
            int(r[k]) for k in ("accepted", "official_assertions_passed", "changed", "timeout")]
        assert x["wall_s"] == float(r["wall_s"])
        assert round(sum(q.get("elapsed_s", 0) for q in x["requests"]), 3) == float(r["model_http_s"])
        assert x.get("child_tasks") == (int(r["child_tasks"]) if r["child_tasks"] else None)
    full = [r for r in rows if r["group"] == "HumanEval-all"]
    assert len({r["task"] for r in full}) == len(full) == 164
    assert sum(int(r["accepted"]) for r in full) == read(CLIENTS / "setup.json")["regrade"]["accepted"] == 126
    assisted = read(CLIENTS / "runs/assisted-anchor-replay.json")
    assert assisted["original_trial"]["verdict"] == "unresolved" and assisted["diagnostic_resolved"]
    print("Qwen clients: 278 indexed rows from 262 executions; HumanEval 126/164")


def verify_repair():
    rows = csv_rows(REPAIR)
    plan = read(REPAIR / "sources/plan.json")
    grades = read(REPAIR / "controls/swe.json")
    expected = {*plan["swe_instances"], "tree-building", "tree-building-team"}
    assert len(rows) == 2 * len(expected)
    assert {(r["arm"], r["case"]) for r in rows} == {(arm, case) for arm in ["before", "after"] for case in expected}
    prompts = {}
    for r in rows:
        case, arm = r["case"], r["arm"]
        x = read(REPAIR / "runs" / arm / (case + ".json"))
        m = x["metrics"]
        assert all(("" if m[k] is None else str(m[k])) == v for k, v in r.items())
        assert (x["case"], x["arm"]) == (case, arm)
        assert verify_usage(x, m["model_calls"], m["usage_calls"]) == [m["input_tokens"], m["output_tokens"]]
        assert x["prompt_sha256"] == prompts.setdefault(case, x["prompt_sha256"])
        tests = [t["passed"] for t in x["tools"] if t["name"] == "run_public_tests" and t["status"] == "completed"]
        assert (tests.count(True), tests.count(False)) == (m["public_pass"], m["public_fail"])
        assert sum("diagnostic" in t for t in x["tools"]) == m["patch_diagnostics"]
        children = [v for role, v in x["role_activity"].items() if role != "root"]
        assert sum(bool(v["started"]) for v in children) == m["child_tasks"]
        assert sum(v["model_started"] > 0 for v in children) == m["children_with_model_requests"]
        assert sum(v["model_started"] for v in children) == m["child_model_calls"]
        for role, activity in x["role_activity"].items():
            assert sum(s["role"] == role for s in x["model_steps"]) == activity["model_completed"]
        if case == "tree-building-team":
            selected = x["delegation_requests"]
            assert len(selected) == 1 and len(selected[0]) == len(children) == 2
            if arm == "after":
                assert all(plan["role"] == "assistant" for plan in selected[0])
                assert all(v["status"] == "failed" and v["error"] == "Unknown task role" and v["model_started"] == 0 for v in children)
            else:
                assert all(plan["role"] is None for plan in selected[0])
                assert all(v["status"] == "completed" and v["model_started"] == 2 for v in children)
        if case in grades:
            g = grades[case]
            assert g["reference"]["resolved"] and not g["starter"]["resolved"]
            assert x["artifact"]["bytes"] == g["git_diff_bytes"] == 0
            assert x["artifact"]["sha256"] == hashlib.sha256(b"").hexdigest()
            assert not m["resolved"] and not g["unchanged"]["resolved"] and arm in g["unchanged_arms"]
            for group, prefix in (("FAIL_TO_PASS", "fail_to_pass"), ("PASS_TO_PASS", "pass_to_pass")):
                counts = g["unchanged"][group]
                assert (counts["success"], sum(counts.values())) == (m[prefix + "_passed"], m[prefix + "_total"])
        else:
            tests = x["aider_tests"]
            assert (sum(tests.values()), len(tests)) == (m["tests_passed"], m["tests_total"])
            assert all(tests.values()) == m["resolved"]
        assert m["strict_pass"] == bool(m["resolved"] and m["exit_code"] == 0 and not m["timed_out"] and m["model_calls"])
    control = read(REPAIR / "controls/quota.json")
    verify_usage(control, control["model_requests"], control["usage_coverage"])
    assert control["timeout"] and not control["independent_pass"]
    assert control["scripted_sdk_control"]["publicTests"] == [False, True]
    print("Repair feedback: 12 paired executions, 4 official positive/negative controls and all 4 unchanged trees verified")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O so evidence checks are active")
    for directory in (CLIENTS, REPAIR):
        verify_files(directory)
    verify_clients()
    verify_repair()
