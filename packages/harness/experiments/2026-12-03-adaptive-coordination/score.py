"""Recompute strict first-answer and cost metrics from every registered trial."""
import argparse
import json
import math
import statistics
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLAN = json.loads((HERE / "plan.json").read_text())


def token_counts(requests):
    usage = [request.get("usage", {}) for request in requests]
    def total(field, details=False):
        values = [(u.get("prompt_tokens_details") or {}).get(field) if details else u.get(field) for u in usage]
        return sum(values) if values and all(type(v) is int for v in values) else None
    return total("prompt_tokens"), total("completion_tokens"), total("cached_tokens", True)


def totals(records):
    requests = [request for r in records for request in r["requests"]]
    inp, out, cached = token_counts(requests)
    observed = [q for q in requests if all(type(q.get("usage",{}).get(k)) is int for k in ("prompt_tokens","completion_tokens"))]
    known_input,known_output,known_cached = token_counts(observed)
    cost = inp + out if inp is not None and out is not None else None
    n = len(records)
    passed = sum(r["exact"] for r in records)
    times = sorted(r["elapsedMs"] for r in records if r["elapsedMs"] is not None)
    children = [len(r["assistants"]) for r in records]
    tools = [c for r in records for thread in [r["coordinator"], *(a["steps"] for a in r["assistants"])]
             for step in thread for c in step["calls"]]
    return {"trials": n, "correct": passed, "jobs": sum(children), "trialsWithChildren": sum(c > 0 for c in children),
            "parentCalls": sum(q.get("role") == "main" for q in requests),
            "childCalls": sum(q.get("role") == "assistant" for q in requests), "requests": len(requests),
            "usageReceipts": len(observed), "observedInput":known_input, "observedOutput":known_output,
            "observedCachedInput":known_cached,"observedTotal":known_input+known_output if observed else None,
            "requestErrors": sum(bool(q.get("error")) or q.get("status") != 200 for q in requests),
            "input": inp, "output": out, "cachedInput": cached, "totalTokens": cost,
            "tokensAfterSubtractingCachedInput": cost-cached if cost is not None and cached is not None else None,
            "tokensPerCorrect": round(cost/passed, 1) if cost is not None and passed else None,
            "toolCalls":len(tools),"failedTools":dict(sorted(Counter(c["name"] for c in tools if c["ok"] is False).items())),
            "timedTrials":len(times),"medianMs":statistics.median(times) if times else None,
            "p95Ms":times[math.ceil(len(times)*0.95)-1] if times else None, "totalMs":sum(times) if len(times)==n else None}


def score(folder, followup=None, retries=None):
    result = []
    expected = set()
    substitutions = []
    retry_files = {p.name for p in retries.glob("*.json")} if retries else set()
    for case in PLAN["cases"]:
        for arm in PLAN["arms"]:
            for rep in range(1,PLAN["repetitions"]+1):
                name = f"{case['id']}-{arm}-{rep}.json"
                expected.add(name)
                source = followup if followup and arm == "adaptive" else folder
                r = json.loads((source/name).read_text())
                if name in retry_files:
                    if not r.get("error") or r["exact"]:
                        raise ValueError("Diagnostic substitutions require an original infrastructure failure")
                    original = r
                    r = json.loads((retries/name).read_text())
                    if r["revision"] != original["revision"] or r["settings"] != original["settings"]:
                        raise ValueError("Infrastructure retry changed the tested configuration")
                    substitutions.append(name)
                assert (r["case"],r["group"],r["arm"],r["repetition"]) == (case["id"],case["group"],arm,rep)
                assert (r["revision"] != PLAN["base"]) == (arm == "adaptive"), name
                assert r["settings"]["parameters"] == {"temperature":PLAN["temperature"],"seed":PLAN["seed"]}
                actual = [v.strip().casefold() for v in r["answer"].split("|")]
                exact = r.get("state") == "done" and not r.get("error") and actual == [s.casefold() for s in case["answer"]]
                assert exact == r["exact"], name
                result.append(r)
    if set(p.name for p in folder.glob("*.json")) != expected:
        raise ValueError("Unexpected or missing trial file")
    if followup and set(p.name for p in followup.glob("*.json")) != {n for n in expected if "-adaptive-" in n}:
        raise ValueError("Unexpected or missing candidate rerun")
    if set(substitutions) != retry_files:
        raise ValueError("Unmatched infrastructure retry")
    if len({r["revision"] for r in result if r["arm"] == "adaptive"}) != 1:
        raise ValueError("Candidate changed during evaluation")
    by_arm = {}
    for arm in PLAN["arms"]:
        rows = [r for r in result if r["arm"] == arm]
        stats = totals(rows)
        stats["heldOut"] = totals([r for r in rows if r["group"] == "held-out"])["correct"]
        stats["byCase"] = {case["id"]:totals([r for r in rows if r["case"]==case["id"]]) for case in PLAN["cases"]}
        for case in PLAN["cases"]:
            fields = [[s.strip().casefold() for s in r["answer"].split("|")] for r in rows if r["case"]==case["id"]]
            stats["byCase"][case["id"]]["exactFields"] = [sum(len(row)==len(case["answer"]) and row[i]==expected.casefold()
                for row in fields) for i,expected in enumerate(case["answer"])]
        by_arm[arm] = stats
    def ledger_agrees(r):
        inp, out, cached = token_counts(r["requests"])
        steps = [s for row in r["ledger"] for s in row["steps"]]
        return (bool(steps) and len(steps)==len(r["requests"]) and all(isinstance(s.get(k),int) for s in steps for k in ("inputTokens","outputTokens","cachedInputTokens"))
                and [sum(s[k] for s in steps) for k in ("inputTokens","outputTokens","cachedInputTokens")] == [inp,out,cached])
    fixed = [r for r in result if r["arm"] == "fixed"]
    def two_in_one_batch(r):
        return (len(r["assistants"]) == 2 and any(c["ok"] and c["name"]=="direct_delegate" and len(c["args"].get("tasks", []))==2
                for step in r["coordinator"] for c in step["calls"]))
    def scoped_registers(r):
        return two_in_one_batch(r) and sorted(tuple(j["files"]) for j in r["assistants"]) == [("north.txt",),("south.txt",)]
    pending_receipts = [r for r in result if any(c["ok"] and c["name"]=="direct_delegate" and isinstance(c["receipt"],list)
                        and any(j.get("pending") for j in c["receipt"]) for step in r["coordinator"] for c in step["calls"])]
    adaptive_rows = [r for r in result if r["arm"]=="adaptive"]
    legacy, adaptive = by_arm["legacy"], by_arm["adaptive"]
    checks = {"overallQuality":adaptive["correct"]>=legacy["correct"],"heldOutQuality":adaptive["heldOut"]>=legacy["heldOut"],
              "lowerTokensPerCorrect":all(x["tokensPerCorrect"] is not None for x in (legacy,adaptive)) and adaptive["tokensPerCorrect"]<legacy["tokensPerCorrect"],
              "meterCoverage":all(r["requests"] and token_counts(r["requests"])[0] is not None and token_counts(r["requests"])[1] is not None for r in result)}
    return {"arms":by_arm,"diagnosticSubstitutions":substitutions,"ledgerAgreesTrials":sum(ledger_agrees(r) for r in result),"trials":len(result),
            "fixedActuallyUsedTwoInOneBatch":sum(two_in_one_batch(r) for r in fixed),
            "fixedExactWithTwoInOneBatch":sum(two_in_one_batch(r) and r["exact"] for r in fixed),
            "explicitTwoRegisters":{arm:sum(scoped_registers(r) for r in result if r["arm"]==arm and r["case"]=="parallel") for arm in PLAN["arms"]},
            "observedEarlyReceipts":[[r["case"],r["arm"],r["repetition"]] for r in pending_receipts],
            "adaptiveStructuredReports":sum(bool(j["result"].get("evidence")) for r in adaptive_rows for j in r["assistants"] if isinstance(j.get("result"),dict)),
            "directComparisonFullyMetered":all(token_counts(r["requests"])[0] is not None and token_counts(r["requests"])[1] is not None
                                               for r in result if r["arm"] in ("legacy","adaptive")),
            "checks":checks,"passesRegisteredGate":None if retries else all(checks.values())}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("runs",type=Path)
    parser.add_argument("--candidate",type=Path,help="Use all twelve receipts of a separately recorded candidate rerun")
    parser.add_argument("--retries",type=Path,help="Separate sensitivity calculation using explicit infrastructure retries")
    args = parser.parse_args()
    print(json.dumps(score(args.runs,args.candidate,args.retries),indent=2,ensure_ascii=False))
