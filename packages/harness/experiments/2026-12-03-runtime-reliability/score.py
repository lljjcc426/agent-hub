"""Recompute strict grades and paired totals from published per-run evidence."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PLAN = json.loads((ROOT / "plan.json").read_text())

def summarize(root=ROOT):
    stages = {}
    pairs = json.loads((ROOT / "environment.json").read_text())["pairs"]
    cases_by_stage={**PLAN["stages"],"2b":json.loads((ROOT/"followup-plan.json").read_text())["cases"]}
    for stage, cases in cases_by_stage.items():
        arms = {}
        for arm in ("before","after"):
            runs = []
            for case in cases:
                record = json.loads((root / "runs" / stage / case / (arm + ".json")).read_text())
                assert (record["arm"], record["stage"], record["case"]) == (arm, stage, case)
                calls = [c for c in record["requests"] if c.get("model")]
                metered = [c["tokens"] for c in calls if "tokens" in c]
                observed = list(map(sum, zip(*metered))) if metered else None
                assert record["reported_tokens"] == observed
                assert len(calls) == record["model_requests"] and len(metered) == record["usage_coverage"]
                assert record["cleared_slots"] == 2 and len(calls) > 0
                patch_path = root/"runs"/stage/case/(arm+".patch")
                patch = patch_path.read_bytes() if patch_path.is_file() else b""
                assert hashlib.sha256(patch).hexdigest() == record["patch_sha256"] and bool(patch) == record["changed"]
                independent = record["artifact_grade"]
                if case=="aider-team":
                    assert len(record["aider_tests"])==13 and all(record["aider_tests"].values())==independent
                if case=="forward-pages":
                    pages=record["read_markers_in_call_order"]
                    codes=("CROW-2407","KIWI-3402","DOVE-9208")
                    positions=[next((i for i,page in enumerate(pages) if v in page),-1) for v in codes]
                    answer=record["final_excerpt"]
                    assert independent == (positions[0]>=0 and positions[0]<positions[1]<positions[2] and
                        all(v in answer for v in codes) and answer.index(codes[0])<answer.index(codes[1])<answer.index(codes[2]))
                if case in ("role-retry","team-default"):
                    codes=("WREN-4816","IBIS-7903")
                    owners=[{e["task"] for e in record["child_reads"] if e["path"]==p and v in e["codes"]}
                            for p,v in zip(("north.txt","south.txt"),codes)]
                    assert independent == (any(x!=y for x in owners[0] for y in owners[1]) and all(v in record["final_excerpt"] for v in codes))
                if "__" in case:
                    for name,want in (("reference",True),("starter",False)):
                        assert json.loads((root/"controls"/case/(name+".json")).read_text())["resolved"] == want
                    independent = record["official"]["resolved"]
                    if not patch:
                        exact = json.loads((root/"controls"/case/"unchanged-tree.json").read_text())
                        assert stage+"/"+arm in exact["arms"] and exact["resolved"]==independent and exact["tests_status"]["FAIL_TO_PASS"]["failure"]
                assert type(independent) is bool
                clean = record["exitcode"] == 0 and not record["timeout"] and record["status"] == "completed"
                runs.append(dict(case=case, clean=clean, independent=independent, strict=clean and independent,
                                 false_completion=clean and not independent, wall_s=record["wall_s"],
                                 observed_tokens=sum(observed or []), input_tokens=(observed or [0,0])[0],
                                 output_tokens=(observed or [0,0])[1], coverage=len(metered), calls=len(calls)))
            arm_total = {key:sum(r[key] for r in runs) for key in ("strict","false_completion","independent","observed_tokens","input_tokens","output_tokens","coverage","calls")}
            arm_total["wall_s"] = round(sum(r["wall_s"] for r in runs), 3)
            arm_total["total_tokens"] = arm_total["observed_tokens"] if arm_total["coverage"] == arm_total["calls"] else None
            arm_total["cases"] = runs
            arms[arm] = arm_total
        for case in cases:
            pair = [json.loads((root/"runs"/stage/case/(a+".json")).read_text()) for a in arms]
            assert pair[0]["prompt_sha256"] == pair[1]["prompt_sha256"]
            assert [x["commit"] for x in pair] == pairs[stage]
        stages[stage] = arms
    return stages

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--verify", action="store_true")
    a=p.parse_args()
    scores=summarize()
    if a.verify:
        assert scores == json.loads((ROOT/"summary.json").read_text())
        print("Verified 28 paired-arm native CLI records and all six official control verdicts.")
    else:
        print(json.dumps(scores,indent=2))
