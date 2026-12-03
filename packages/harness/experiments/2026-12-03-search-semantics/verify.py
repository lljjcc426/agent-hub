"""Audit the published ledgers without the local inference server or private traces."""
from collections import Counter
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read(name):
    return json.loads((HERE / name).read_text())


summary, truth = read("summary.json"), read("truth.json")
assert len(summary) == 25
assert set(p.stem for p in (HERE / "runs").glob("*.json")) == set(summary)
for name, result in summary.items():
    ledger = read("runs/" + name + ".json")
    calls, catalog = ledger["calls"], ledger["sourceCatalog"]
    assert len(calls) == result["requests"] and result["missingUsage"] == 0 and result["providerJournalAgrees"]
    assert [call["seq"] for call in calls] == list(range(1, 1 + len(calls)))
    assert all(call["http"] == 200 and 0 <= call["cachedInput"] <= call["input"] for call in calls)
    for field in ("input", "output", "cachedInput"):
        assert result[field] == sum(call[field] for call in calls)
    assert result["total"] == result["input"] + result["output"]
    assert Counter(call["role"] for call in calls) == result["stepsWithProvider"]
    incidence = Counter(segment for call in calls for segment in call["sources"])
    assert incidence == {s: item["exposures"] for s, item in catalog.items()}
    kinds, repeats = Counter(), Counter()
    for item in catalog.values():
        kinds[item["source"]] += item["tokens"] * item["exposures"]
        repeats[item["source"]] += item["tokens"] * (item["exposures"] - 1)
    assert dict(kinds) == result["payloadBySource"] and dict(repeats) == result["replayedPayloadBySource"]
    assert sum(kinds.values()) + result["templateAndBoundariesResidual"] == result["input"]
    if result["topology"] == "issue":
        assert result["patchBytes"] == 0 and not result["resolved"] and result["requests"] == 15
    if result["topology"] == "flask" and result["arm"] == "receipts":
        assert result["parentDecisions"] == ["certified"] and result["requests"] == 4
        assert json.loads(result["answer"]) == truth["flask"] and result["grade"]["strict"]
    if result["topology"] == "flask" and result["arm"] == "withhold":
        assert result["parentDecisions"] == ["fallback"] and result["stepsWithProvider"]["parent"] == 1
    if result["topology"] == "team":
        assert result["grade"] == {"strict": False, "pathLineFacts": True}
assert (sum(x["requests"] for x in summary.values()), sum(x["input"] for x in summary.values()),
        sum(x["output"] for x in summary.values())) == (133, 236373, 12669)
for repeat in (1, 2):
    a = summary[f"reviewed-flask-model-{repeat}"]
    b = summary[f"reviewed-flask-receipts-{repeat}"]
    assert b["total"] <= 0.9 * a["total"] and not a["grade"]["pathLineFacts"]
assert len(read("controls.json")) == 17
assert len(read("followup/controls.json")) == 21
assert read("followup/direct.json")["answer"] == truth["flask"]
assert read("followup/direct.json")["totalModelTokens"] == 0
print("25 runs, 133 provider calls, exposure counts, independent Flask truth, fallback and cost gates verified")
