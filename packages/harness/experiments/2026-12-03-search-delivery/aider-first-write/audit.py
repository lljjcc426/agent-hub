"""Cross-check the historical native receipts, independent HTTP usage and reconstructed inputs."""
import argparse
import csv
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

from reconstruct import original, upstream_sources, write_csv


def check_public_suite(aider, exp, out):
    sources = json.loads((exp/"sources.json").read_text())
    suite = upstream_sources(aider, sources["aider_commit"])
    with tempfile.TemporaryDirectory() as path:
        root = Path(path)
        for name, content in suite.items():
            (root/name).write_bytes(content)
        p = subprocess.run([sys.executable, "-B", "-m", "unittest", "-v", "tree_building_test"], cwd=root,
                           text=True, capture_output=True, timeout=20)
    log = p.stdout + p.stderr
    assert p.returncode == 1 and "Ran 13 tests" in log
    tests = sorted(re.findall(r"^(?:FAIL|ERROR): (test_\w+)", log, flags=re.M))
    text = suite["tree_building_test.py"].decode()
    report = json.loads((out/"public-tests.json").read_text())
    assert len(tests) == report["starter_failed"] == 6
    assert [item["test"] for item in report["failures"]] == tests
    assert hashlib.sha256(text.encode()).hexdigest() == report["test_sha256"]
    for item in report["failures"]:
        block = re.search(r"^    def " + re.escape(item["test"]) + r"\(.*?(?=^    def |\Z)", text, re.M|re.S)
        message = re.search(r"assertEqual\(err.exception.args\[0\],\s*(.+?)\)", block[0], re.S)
        assert text[:block.start()+message.start()].count("\n")+1 == item["expected_message_line"]
        assert (block.start()+message.end() <= report["initial_read_chars"]) == item["fully_inside_initial_file_read"]
    print("Verified the starter score and the six message assertions against the pinned public suite.")


def audit(state, exp, out):
    final = state / "final"
    raw = final / "raw/edit-delivery/tree-building/team"
    release = dict((name, digest) for digest, name in
                   (line.split("  ", 1) for line in (final/"SHA256SUMS").read_text().splitlines()))
    public = dict((name, digest) for digest, name in
                  (line.split("  ", 1) for line in (exp/"SHA256SUMS").read_text().splitlines()))
    evidence = json.loads((out/"evidence.json").read_text())["trials"]
    with (out/"turns.csv").open(newline="") as stream:
        turns = list(csv.DictReader(stream))
    case_rows = []
    for label in sorted(evidence):
        archive = raw / label
        for f in archive.iterdir():
            assert hashlib.sha256(f.read_bytes()).hexdigest() == release[str(f.relative_to(final))]
        record_file = exp/"runs/edit-delivery/tree-building/team"/(label + ".json")
        assert hashlib.sha256(record_file.read_bytes()).hexdigest() == public[str(record_file.relative_to(exp))]
        receipt = json.loads(record_file.read_text())
        native = original(archive)
        rows = [row for row in turns if row["trial"] == label]
        known = [row for row in rows if row["event"] == "model.completed"]
        observed = Counter((int(row["input_tokens"]), int(row["output_tokens"]), int(row["cached_input_tokens"]))
                           for row in known)
        http = Counter((request["tokens"][0], request["tokens"][1], request["cached_input_tokens"])
                       for request in receipt["requests"] if "tokens" in request)
        assert observed == http and len(rows) == len(receipt["requests"])
        assert all(row["input_tokens"] == row["reconstructed_prompt_tokens"] for row in known)
        g = evidence[label]
        q = g["terminal_request"]
        assert g["stop"] == native["stop"] and native["budget"]["tokens"] == g["ledger_final_charge"]
        searches = [t for t in receipt["tools"] if t["role"]=="parent" and t["name"]=="file_search"]
        assert g["workspace_search_calls"] == len(searches)
        assert not (g["root_edit_calls"] or g["root_report_reads"] or g["root_public_tests"])
        assert receipt["patch_bytes"] == 0 and receipt["aider"]["passed_tests"] == 7
        slots = q["live_rejection_replay"]
        if q["sent_in_original"]:
            assert any(r.get("http_status") == 400 for r in receipt["requests"])
            error = slots["error"]
            assert slots["status"] == 400 and error["n_prompt_tokens"] == q["input_tokens"] > error["n_ctx"]
        else:
            assert not slots and g["before_next_request_remaining"] < g["reservation"]
        ps = g["phases"]
        probe = q.get("one_turn_counterfactual") or {}
        case_rows.append(dict(trial=label, stop=g["stop"],
            parent_through_delegation=ps["parent_through_delegation"]["total_tokens"],
            assistants=ps["assistant"]["total_tokens"], parent_after_report=ps["parent_after_report"]["total_tokens"],
            known_total=g["known_tokens"], cached_input=sum(int(r["cached_input_tokens"]) for r in known),
            remaining_before_terminal=g["before_next_request_remaining"], parent_searches=len(searches),
            positive_searches=sum(t["hits"]>0 for t in searches), terminal_sent=int(q["sent_in_original"]),
            terminal_prompt_tokens=q["input_tokens"], exact_repeats=q["identical_complete_positive_results"],
            shortened_prompt_tokens=q["prompt_tokens_with_repeated_responses_replaced"],
            probe_next_action=",".join(c["name"] for c in probe.get("tool_calls", []))))
    assert len(case_rows) == 6 and len(turns) == 132
    write_csv(out/"case-summary.csv", case_rows)
    print("Checked six original receipt hashes, six sets of archived files, all 132 requests and 129 completed token counts.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("state", "exp", "out"):
        parser.add_argument("--"+name, type=Path, required=True)
    parser.add_argument("--aider", type=Path, help="Also rerun and compare the original public exercise tests")
    opts = parser.parse_args()
    audit(opts.state, opts.exp, opts.out)
    if opts.aider:
        check_public_suite(opts.aider, opts.exp, opts.out)
