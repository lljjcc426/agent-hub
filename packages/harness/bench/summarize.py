"""Summarize saved trials, including the cost of failed and timed-out attempts."""
import argparse
import json
import math
from pathlib import Path
from statistics import median


def summary(cases):
    walls = sorted(r["wall_s"] for r in cases)
    accepted = sum(r["pass"] for r in cases)
    calls = sum(r["model_requests"] for r in cases)
    coverage = sum(r["usage_coverage"] for r in cases)
    received = [r["reported_tokens"] for r in cases if r["reported_tokens"] is not None]
    token_sum = [sum(n) for n in zip(*received)] if received else None
    requests = [q for r in cases for q in r["requests"] if q.get("model")]
    http = [q["elapsed_s"] for q in requests if "elapsed_s" in q]
    return {
        "cases": len(cases),
        "accepted": accepted,
        "tests_passed": sum(r["tests_passed"] for r in cases),
        "timeouts": sum(r["timeout"] for r in cases),
        "unchanged": sum(not r["changed"] for r in cases),
        "wall_s_total": round(sum(walls), 3),
        "wall_s_p50": round(median(walls), 3),
        "wall_s_p95_nearest_rank": walls[math.ceil(0.95 * len(walls)) - 1],
        "wall_s_per_accepted": round(sum(walls) / accepted, 3) if accepted else None,
        "model_requests": calls,
        "model_http_s_total": round(sum(http), 3) if http else None,
        "model_http_duration_coverage": len(http),
        "reported_tokens_input_output": token_sum,
        "usage_coverage": coverage,
        "reported_tokens_per_accepted": round(sum(token_sum) / accepted, 2) if token_sum and accepted else None,
    }


def groups(rows):
    by_agent = {}
    for row in rows:
        by_agent.setdefault(row["agent"], []).append(row)
    return {agent: summary(cases) for agent, cases in by_agent.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--json", action="store_true", help="include aggregate cost, coverage, and P95")
    args = parser.parse_args()
    rows = [json.loads(p.read_text()) for p in sorted(args.root.glob("*/*/result.json"))]
    if not rows:
        parser.error("No trial results in the given directory")
    reports = groups(rows)
    if args.json:
        print(json.dumps(reports, indent=2))
        return
    print("| Client | Accepted | File passes tests | Timed out | Median wall (s) | Calls | "
          "Reported input | Reported output | Usage coverage |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for agent, r in reports.items():
        inp, out = r["reported_tokens_input_output"] or ("–", "–")
        print(f"| {agent} | {r['accepted']}/{r['cases']} | {r['tests_passed']} | {r['timeouts']} | "
              f"{r['wall_s_p50']:.2f} | {r['model_requests']} | {inp} | {out} | "
              f"{r['usage_coverage']}/{r['model_requests']} |")


if __name__ == "__main__":
    main()
