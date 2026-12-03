"""Run the independent SWE-bench evaluator. Score identical patch bytes once per base."""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[1] / "bench"
PLAN = json.loads((HERE / "plan.json").read_text())

def grade(state, dest, controls, selected=None):
    for case in [c for c in PLAN["known"] + PLAN["heldout"] if "__" in c]:
        if selected and selected != case: continue
        image = json.loads((state / "inputs" / (case + ".image.json")).read_text())["image"]
        output = state / "grade" / case
        output.mkdir(parents=True, exist_ok=True)
        predictions = state / "predictions"
        command = [sys.executable, "-B", str(BENCH / "score_swe.py"), "--instance", str(state / "inputs/instances.json"),
                   "--instance-id", case, "--image-digest", image.split("@")[1], "--output", str(output),
                   "--submissions", str(predictions)]
        fixture = state / "inputs" / (case + ".httpbin.json")
        if fixture.is_file():
            if json.loads(fixture.read_text())["image"] != image:
                raise ValueError("The test-service descriptor belongs to a different pinned image")
            command[2:3] = [str(HERE / "httpbin_fixture.py"), "score", str(fixture)]
        if controls:
            if not (output / "reference.json").exists() or not (output / "starter.json").exists():
                subprocess.run(command + ["--controls"], check=True)
            reference, starter = [json.loads((output / (k+".json")).read_text()) for k in ("reference","starter")]
            if not reference["resolved"] or starter["resolved"]:
                raise ValueError("Invalid official controls: " + case)
            publish = dest / "controls" / case
            publish.mkdir(parents=True, exist_ok=True)
            for name, record in (("reference",reference),("starter",starter)):
                (publish / (name+".json")).write_text(json.dumps(record, indent=2)+"\n")
        else:
            # Only nonempty unique submissions need official test execution. Already graded files stay out of the input directory.
            import tempfile
            with tempfile.TemporaryDirectory(dir=state) as tmp:
                root = Path(tmp)
                for pred in sorted((predictions / case).glob("*/prediction.json")):
                    name = pred.parent.name
                    if (output / (name+".json")).exists(): continue
                    item = json.loads(pred.read_text())
                    if name != hashlib.sha256(item["model_patch"].encode()).hexdigest(): raise ValueError("Patch digest mismatch")
                    target = root / case / name
                    target.mkdir(parents=True)
                    (target / "prediction.json").symlink_to(pred)
                if (root / case).exists():
                    command[-1] = str(root)
                    subprocess.run(command, check=True)
            target = dest / "grades" / case
            target.mkdir(parents=True, exist_ok=True)
            for f in (predictions / case).glob("*/prediction.json"):
                name = f.parent.name
                (target / (name+".json")).write_bytes((output / (name+".json")).read_bytes())

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", type=Path, required=True)
    p.add_argument("--output", type=Path, default=HERE)
    p.add_argument("--controls", action="store_true")
    p.add_argument("--case",choices=[c for c in PLAN["known"]+PLAN["heldout"] if "__" in c])
    a = p.parse_args()
    grade(a.state.resolve(), a.output.resolve(), a.controls, a.case)
