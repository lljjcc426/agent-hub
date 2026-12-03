"""Score pinned Verified submissions with the unmodified official SWE-bench 3.0.10 evaluator."""
import argparse
import json
import os
from importlib.metadata import version
from pathlib import Path

import docker
from swebench.harness.run_evaluation import run_instance
from swebench.harness.constants import MAP_REPO_TO_EXT, MAP_REPO_VERSION_TO_SPECS
from swebench.harness.test_spec.create_scripts import make_eval_script_list
from swebench.harness.test_spec.test_spec import TestSpec

from swe_verified import INSTANCE, instance

DIGEST = "sha256:eaf597005c159361cb8ee26018fb3741b320f331065f0c95726d83ccf2f1fba4"
CONTROL = """diff --git a/bench-control.txt b/bench-control.txt
new file mode 100644
--- /dev/null
+++ b/bench-control.txt
@@ -0,0 +1 @@
+Negative control: source is unchanged.
"""


def main(client=None):
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--instance", required=True, type=Path)
    cli.add_argument("--instance-id", default=INSTANCE)
    cli.add_argument("--image-digest", help="pinned sha256 digest for this official instance image")
    cli.add_argument("--submissions", required=True, type=Path)
    cli.add_argument("--output", required=True, type=Path)
    cli.add_argument("--controls", action="store_true")
    args = cli.parse_args()
    if version("swebench") != "3.0.10":
        raise RuntimeError("Install swebench==3.0.10 in a separate environment")
    row = instance(args.instance, args.instance_id)
    instance_id = row["instance_id"]
    image = "swebench/sweb.eval.x86_64." + instance_id.lower().replace("__", "_1776_")
    digest = args.image_digest or (DIGEST if instance_id == INSTANCE else None)
    if not digest or not digest.startswith("sha256:") or len(digest) != 71:
        raise ValueError("Provide the pinned official image digest")
    root = args.submissions.resolve()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    os.chdir(out)
    if client is None:
        client = docker.from_env(timeout=120)
    verified = client.images.get(image + "@" + digest)
    # Select the official x86_64 image pulled by digest, including on Apple
    # silicon. The upstream runner uses a tag to identify its prebuilt image.
    tag = "local-verified-" + digest[7:19]
    verified.tag(image, tag=tag)
    # The official image already contains the interpreter, dependencies and
    # base checkout. Build-only repo/env scripts need no generation or network.
    settings = MAP_REPO_VERSION_TO_SPECS[row["repo"]][row["version"]]
    eval_script = make_eval_script_list(row, settings, "testbed", "/testbed", row["base_commit"], row["test_patch"])
    spec = TestSpec(instance_id=instance_id, repo=row["repo"], version=row["version"], arch="x86_64",
                    repo_script_list=[], env_script_list=[], eval_script_list=eval_script,
                    FAIL_TO_PASS=json.loads(row["FAIL_TO_PASS"]), PASS_TO_PASS=json.loads(row["PASS_TO_PASS"]),
                    language=MAP_REPO_TO_EXT[row["repo"]], docker_specs=settings.get("docker_specs", {}),
                    namespace="swebench", instance_image_tag=tag)
    assert client.images.get(spec.instance_image_key).id == verified.id
    predictions = []
    if args.controls:
        for name, patch, expected in [("reference", row["patch"], True), ("starter", CONTROL, False)]:
            predictions.append((name, patch, expected))
    else:
        for f in sorted(root.glob(instance_id + "/*/prediction.json")):
            pred = json.loads(f.read_text())
            predictions.append((pred["model_name_or_path"], pred["model_patch"], None))
        if not predictions:
            raise RuntimeError("No submissions")
    for name, patch, expected in predictions:
        if not patch.strip():
            outcome = {"resolved": False, "reason": "empty submission"}
        else:
            pred = {"instance_id": instance_id, "model_name_or_path": name, "model_patch": patch}
            run_instance(spec, pred, False, False, client, "qwen-local-" + name, timeout=180)
            path = Path("logs/run_evaluation") / ("qwen-local-" + name) / name / instance_id / "report.json"
            if not path.exists():
                raise RuntimeError("Official evaluator did not emit " + str(path))
            outcome = json.loads(path.read_text())[instance_id]
        (out / (name + ".json")).write_text(json.dumps(outcome, indent=2) + "\n")
        if expected is not None and outcome["resolved"] != expected:
            raise RuntimeError("Unexpected official control result: " + name)
        print(name, "resolved =", outcome["resolved"], flush=True)


if __name__ == "__main__":
    main()
