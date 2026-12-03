"""Rebuild public tables from paired native runs and independent artifact grades."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
from statistics import median

HERE=Path(__file__).resolve().parent
PLAN=json.loads((HERE/"plan.json").read_text())
SOURCES=json.loads((HERE/"sources.json").read_text())
CASES=PLAN["known"]+PLAN["heldout"]

def render(out,partial):
    records=[]
    for stage in PLAN["stages"]:
        for case in CASES:
            for mode in PLAN["modes"]:
                for rep in range(1,PLAN["trials_per_cell"]+1):
                    for arm in ("before","after"):
                        ident=f"{stage}/{case}/{mode}/{rep}-{arm}"
                        path=out/"runs"/(ident+".json")
                        if not path.exists() and partial:continue
                        r=json.loads(path.read_text())
                        assert (r["trial"],r["stage"],r["case"],r["mode"],r["rep"],r["arm"])==(ident,stage,case,mode,rep,arm)
                        version=stage if arm=="after" else ("baseline" if stage=="empty-search" else "empty-search")
                        assert r["build"]==SOURCES["revisions"][version]
                        artifact=out/"patches"/case/(r["patch_sha256"]+".patch")
                        data=artifact.read_bytes() if r["patch_bytes"] else b""
                        assert len(data)==r["patch_bytes"] and hashlib.sha256(data).hexdigest()==r["patch_sha256"]
                        if case=="tree-building":
                            grade=r["aider"]
                        else:
                            g=out/"grades"/case/(r["patch_sha256"]+".json")
                            if not g.exists() and partial:continue
                            grade=json.loads(g.read_text())
                            if not data: assert not grade["resolved"]
                        req=r["requests"]
                        measured=[v for v in req if "tokens" in v]
                        usage=r["usage"]
                        assert r["cleared_slots"]==2 and len(req)>0 and (len(req),len(measured))==(usage["requests"],usage["covered"])
                        assert sum(x["tokens"][0] for x in measured)==usage["input"] and sum(x["tokens"][1] for x in measured)==usage["output"]
                        assert sum(x.get("cached_input_tokens",0) for x in measured)==usage["cached_input"]
                        assert usage["input"]+usage["output"]<=PLAN["shared_token_cap"]
                        children=sum(1 for role,v in r["roles"].items() if role!="parent" and v.get("model.started",0))
                        steps=sum(role.get("model.started",0) for role in r["roles"].values())
                        assert 0 < steps <= PLAN["shared_step_cap"] and children <= 2
                        if mode=="single":assert not children
                        tools=r["tools"]
                        total=usage["input"]+usage["output"]
                        records.append(dict(stage=stage,case=case,mode=mode,rep=rep,arm=arm,prompt=r["prompt_sha256"],
                            resolved=int(grade["resolved"]),clean=int(r["exit"]==0 and r["status"]=="completed"),
                            seconds=r["seconds"],timeout=int(r["timeout"]),patch_bytes=r["patch_bytes"],
                            aider_tests=grade.get("passed_tests"),children=children,model_steps=steps,requests=len(req),covered=len(measured),
                            input=usage["input"],output=usage["output"],cached=usage["cached_input"],known_tokens=total,
                            complete_tokens=total if len(measured)==len(req) else None,empty_searches=sum(t.get("hits")==0 for t in tools),
                            search_hints=sum(n.get("reason")=="repeated-empty-search" for n in r["notes"]),
                            rejected_edits=sum(t["name"] in ("file_edit","file_patch","apply_artifact") and t["outcome"]=="tool.rejected" for t in tools),
                            public_calls=sum(t["name"]=="run_public_tests" and t["outcome"]=="tool.completed" for t in tools)))
    if not records:return []
    def stats(rs):
        complete=[r["complete_tokens"] for r in rs if r["complete_tokens"] is not None]
        return dict(n=len(rs),resolved=sum(r["resolved"] for r in rs),strict=sum(r["resolved"]*r["clean"] for r in rs),
            seconds_sum=round(sum(r["seconds"] for r in rs),3),seconds_median=round(median(r["seconds"] for r in rs),3),
            input_known=sum(r["input"] for r in rs),output_known=sum(r["output"] for r in rs),cached_known=sum(r["cached"] for r in rs),
            covered=sum(r["covered"] for r in rs),requests=sum(r["requests"] for r in rs),usage_complete_runs=len(complete),
            median_complete_tokens=median(complete) if complete else None,timeouts=sum(r["timeout"] for r in rs),
            empty_searches=sum(r["empty_searches"] for r in rs),search_hints=sum(r["search_hints"] for r in rs),
            rejected_edits=sum(r["rejected_edits"] for r in rs),no_patch=sum(r["patch_bytes"]==0 for r in rs),
            completed_without_patch=sum(r["clean"] and r["patch_bytes"]==0 for r in rs),
            public_test_calls=sum(r["public_calls"] for r in rs),
            two_children=sum(r["children"]==2 for r in rs),
            distinct_cases_resolved=len({r["case"] for r in rs if r["resolved"]}))
    summary={}
    paired={}
    topology={}
    for stage in PLAN["stages"]:
        for mode in PLAN["modes"]:
            for group,cases in {"all":CASES,"heldout":PLAN["heldout"],"known":PLAN["known"],**{c:[c] for c in CASES}}.items():
                sides={}
                for arm in ("before","after"):
                    rs=[r for r in records if r["stage"]==stage and r["mode"]==mode and r["arm"]==arm and r["case"] in cases]
                    if not rs: continue
                    summary["/".join([stage,mode,group,arm])]=stats(rs)
                    sides[arm]={(r["case"],r["rep"]):r for r in rs}
                if len(sides)!=2:continue
                pairs=[(orig,sides["after"][k]) for k,orig in sides["before"].items() if k in sides["after"]]
                if not pairs:continue
                assert all(b["prompt"]==a["prompt"] for b,a in pairs)
                complete=[(b,a) for b,a in pairs if all(z["complete_tokens"] is not None for z in (b,a))]
                paired["/".join([stage,mode,group])]=dict(pairs=len(pairs),wins=sum(a["resolved"]>b["resolved"] for b,a in pairs),
                    losses=sum(a["resolved"]<b["resolved"] for b,a in pairs),
                    median_seconds_delta=round(median(a["seconds"]-b["seconds"] for b,a in pairs),3),
                    median_before_tokens=median(b["complete_tokens"] for b,a in complete) if complete else None,
                    median_after_tokens=median(a["complete_tokens"] for b,a in complete) if complete else None,
                    complete_token_pairs=len(complete),median_tokens_delta=median(a["complete_tokens"]-b["complete_tokens"] for b,a in complete) if complete else None)
        for arm in ("before","after"):
            for group,cases in {"all":CASES,"heldout":PLAN["heldout"],"known":PLAN["known"]}.items():
                rows={(r["case"],r["rep"],r["mode"]):r for r in records if r["stage"]==stage and r["arm"]==arm and r["case"] in cases}
                pairs=[(r,rows[(case,rep,"team")]) for (case,rep,mode),r in rows.items() if mode=="single" and (case,rep,"team") in rows]
                if not pairs:continue
                complete=[(s,t) for s,t in pairs if s["complete_tokens"] is not None and t["complete_tokens"] is not None]
                topology["/".join([stage,arm,group])]=dict(pairs=len(pairs),team_wins=sum(t["resolved"]>s["resolved"] for s,t in pairs),
                    team_losses=sum(t["resolved"]<s["resolved"] for s,t in pairs),
                    median_team_minus_single_seconds=round(median(t["seconds"]-s["seconds"] for s,t in pairs),3),
                    complete_token_pairs=len(complete),median_team_minus_single_tokens=median(t["complete_tokens"]-s["complete_tokens"] for s,t in complete) if complete else None)
    if not partial:
        for c in CASES:
            ctrl=out/"controls"/c
            if c=="tree-building":
                data=json.loads((ctrl/"results.json").read_text())
                assert data["reference"]["resolved"] and not data["starter"]["resolved"]
            else:
                assert json.loads((ctrl/"reference.json").read_text())["resolved"] and not json.loads((ctrl/"starter.json").read_text())["resolved"]
            assert json.loads((ctrl/"public.json").read_text())["exit"]==int(c=="tree-building")
        with (out/"trials.csv").open("w",newline="") as f:
            writer=csv.DictWriter(f,fieldnames=list(records[0]),lineterminator="\n")
            writer.writeheader();writer.writerows(records)
        case_rows = []
        for stage in PLAN["stages"]:
            for case in CASES:
                for mode in PLAN["modes"]:
                    key = "/".join([stage, mode, case])
                    before, after = (summary[key + "/" + arm] for arm in ("before", "after"))
                    pair = paired[key]
                    case_rows.append(dict(stage=stage, case=case, mode=mode, pairs=pair["pairs"],
                        resolved_before=before["resolved"], resolved_after=after["resolved"],
                        median_seconds_before=before["seconds_median"], median_seconds_after=after["seconds_median"],
                        median_seconds_delta=pair["median_seconds_delta"], complete_token_pairs=pair["complete_token_pairs"],
                        median_tokens_before=pair["median_before_tokens"], median_tokens_after=pair["median_after_tokens"],
                        median_tokens_delta=pair["median_tokens_delta"],
                        observed_tokens_before=before["input_known"] + before["output_known"],
                        observed_tokens_after=after["input_known"] + after["output_known"],
                        covered_before=before["covered"], requests_before=before["requests"],
                        covered_after=after["covered"], requests_after=after["requests"]))
        with (out / "case-pairs.csv").open("w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(case_rows[0]), lineterminator="\n")
            writer.writeheader()
            writer.writerows(case_rows)
        (out/"summary.json").write_text(json.dumps({"total":len(records),"groups":summary,"paired":paired,"team_vs_single":topology},indent=2)+"\n")
    return records

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--output",type=Path,default=HERE);p.add_argument("--partial",action="store_true")
    a=p.parse_args();rows=render(a.output,a.partial)
    print(len(rows),"independently graded runs")
