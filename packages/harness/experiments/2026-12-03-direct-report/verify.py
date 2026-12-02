"""Recalculate verdicts and usage from the four captured Direct turns."""
import json
from pathlib import Path

runs = Path(__file__).resolve().parent / "runs"
code = "K7V9R2"
fixture = None
for name in ("baseline-01", "candidate-01", "baseline-fixed-01", "candidate-fixed-01"):
    run = json.loads((runs / (name + ".json")).read_text())
    if fixture is None:
        fixture = run["fixtureSha256"]
    if run["fixtureSha256"] != fixture or not run["childRead"] or code in run["initialReceipt"]:
        raise ValueError(name + ": invalid fixture or prematurely disclosed code")
    observed = any("RELEASE_CODE=" + code in read["receipt"] for read in run["reads"])
    passed = not run.get("error") and observed and run.get("answer", "").strip() == code
    rows = [sample["usage"] for sample in run["samples"]]
    totals = {"input": sum(row["prompt_tokens"] for row in rows),
              "output": sum(row["completion_tokens"] for row in rows)}
    if run["passed"] != passed or totals != run["totals"]:
        raise ValueError(name + ": verdict or accounting mismatch")
    print(name, "PASS" if passed else "FAIL", len(run["reads"]), "reads,", sum(totals.values()), "tokens")
