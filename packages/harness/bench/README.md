# Local Qwen coding-agent comparison

These scripts run the standalone Harness, Codex CLI, OpenCode CLI and Pi coding-agent as actual local executables. Each receives a fresh workspace and an isolated client profile. The judge reads the resulting file after the client exits. Raw CLI output, the resulting source, HTTP statistics and the verdict are written into a new trial directory. The Harness also provides its own SQLite ledger.

## Inputs and execution

HumanEval uses the unmodified prompts and assertions from OpenAI's fixed dataset. The agent receives a Python file containing the original function signature and docstring, followed by the same request to implement it on disk. The grader keeps the canonical solution and test code outside the workspace. The default slice is the first eight tasks, numbered 0 through 7. Supply a comma-separated list to select additional tasks. [Official HumanEval release](https://github.com/openai/human-eval/tree/b9453e8f1865df0a0057a1383767caa400acfbcf)

The Aider Polyglot run uses the original Python tree-building project, both instruction files and the public unit tests. The judge executes an independent copy of all 13 tests on the submitted implementation. The optional Harness team variant asks two assistants to review separate files before the parent edits the project. [Official Polyglot exercise](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/tree-building)

Use an existing local GGUF file and a dedicated llama.cpp server supporting both Chat Completions and Responses. The December 2026 run used Apple silicon and the OS-provided sandbox-exec for the independent grader. Its command line is shown below. Set MODEL_PATH to the GGUF path and create a private, empty slot directory first.

```sh
mkdir -m 700 slots
llama-server --model "$MODEL_PATH" --alias qwen3-8b --host 127.0.0.1 --port 19272 \
  --ctx-size 32768 --parallel 2 --temp 0 --seed 42 --jinja --reasoning off \
  --cache-ram 0 --metrics --slot-save-path "$PWD/slots"
```

Build the Harness first with `npm run build` in packages/harness. Install the other three local CLIs. The options `--cli`, `--codex`, `--opencode` and `--pi` can override their executable paths. Run the examples from packages/harness/bench.

```sh
curl -fLsS https://raw.githubusercontent.com/openai/human-eval/b9453e8f1865df0a0057a1383767caa400acfbcf/data/HumanEval.jsonl.gz -o HumanEval.jsonl.gz
python3 -B humaneval.py --dataset HumanEval.jsonl.gz --output results/humaneval --timeout 90
git clone https://github.com/Aider-AI/polyglot-benchmark.git polyglot-benchmark
python3 -B polyglot.py --repo polyglot-benchmark --output results/polyglot \
  --agents harness,codex,opencode,pi,harness-team --timeout 180
python3 summarize.py results/humaneval
```

The driver rotates the client list by task number modulo the number of selected clients. In the December run, the spread sample (20, 40, 60, 80, 100, 120, 140, 160) consequently used the fixed order Harness, Codex, OpenCode, Pi. Hardware temperature and time-of-run effects may affect these timings. The final Harness and the comparison clients on tasks 0–7 were timed in different cohorts. Run the clients sequentially, and reserve the model for the benchmark during a trial. The runner erases both llama.cpp slot caches before each trial and preserves caching within the individual session. A loopback forwarding server records the upstream protocol, declared tool names, model calls, reported token usage and elapsed time of model HTTP requests. It forwards message bodies without editing model or client prompts. No external model credentials are required.

The primary acceptance criterion requires a successful process exit inside the time limit, at least one genuine model request and passing official file tests. The result separately records whether the saved file passed after timeout or a nonzero exit. The judge first verifies the official reference succeeds and the incomplete starter fails. Missing provider usage is omitted, and the number of metered calls accompanies the totals. Wall time includes loading each client but excludes model loading, setup of its empty workspace, cold-cache reset and judging.

These trials measure file editing through local agent clients. HumanEval's published pass@k protocol samples completion strings from language models. Aider's public leaderboard has its own retry, timing and editing protocol. Results on these exercises document the tested local configuration and sample. The same examples and assertions are public and may occur in model training data. [HumanEval methodology](https://github.com/openai/human-eval) · [Aider benchmark methodology](https://aider.chat/2024/12/21/polyglot.html)

## Persistent local model

Run this from the benchmark directory on the machine hosting the weights. Keep the binary and GGUF at stable local paths. The manager records those paths in its private state directory, verifies process identity when stopping, and listens on the loopback interface. It starts on demand and does not register a system startup job.

```sh
python3 -B qwen-local.py start --state "$BENCH_STATE" --server "$LLAMA_SERVER" --model-file "$MODEL_PATH"
python3 -B qwen-local.py status --state "$BENCH_STATE"
curl -fsS http://127.0.0.1:19272/v1/models
python3 -B qwen-local.py stop --state "$BENCH_STATE"
python3 -B qwen-local.py start --state "$BENCH_STATE"
```

## Full HumanEval run

Use `--tasks all` for the 164 official tasks. A range such as `--tasks 8-163` can finish a run whose first eight results are already present in the same directory. Completed result files are protected against overwriting. A fresh trial directory for each task contains its submitted file, judgement, tool and usage receipts, and CLI output. The JSON summary uses the arithmetic median and a nearest-rank P95. It divides the total cost of every attempt, including failures, by the number of accepted submissions. HTTP duration sums time inside individual model requests. Concurrent requests can overlap. Reported input includes cached prompt tokens when the provider includes them.

```sh
python3 -B humaneval.py --dataset HumanEval.jsonl.gz --output results/full \
  --agents harness --tasks all --timeout 90
python3 -B summarize.py results/full --json
```

## SWE-bench Verified repository repair

The selected case is `pallets__flask-5014`. Each client receives the full pinned base checkout and the same original problem statement. The runner saves its git patch. A separate evaluator applies the patch and the official tests inside the pinned Linux image. The published reference patch and a patch changing an unrelated text file serve as positive and negative controls. Both the benchmark test patch and reference solution stay outside the client workspace. The official evaluation checks one FAIL_TO_PASS and 59 PASS_TO_PASS test cases. [Verified dataset](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified) · [SWE-bench evaluation](https://www.swebench.com/SWE-bench/guides/evaluation/) · [Official 3.0.10 grader](https://pypi.org/project/swebench/3.0.10/)

Install the scoring dependencies in a dedicated Python environment. Fetch the immutable source archive, the official evaluation image and the dataset row. The instance evaluator may require a Docker socket URI in DOCKER_HOST when using a nondefault local Docker context.

```sh
python3 -m venv .swe-venv
.swe-venv/bin/pip install 'swebench==3.0.10'
.swe-venv/bin/python - <<'PY'
import json
from pathlib import Path
from datasets import load_dataset
data = load_dataset("princeton-nlp/SWE-bench_Verified", split="test")
row = next(r for r in data if r["instance_id"] == "pallets__flask-5014")
Path("flask-5014.json").write_text(json.dumps([row]))
PY
curl -fLsS https://codeload.github.com/pallets/flask/tar.gz/7ee9ceb71e868944a46e1ff00b506772a53a4f1d -o flask-base.tar.gz
docker pull --platform linux/amd64 swebench/sweb.eval.x86_64.pallets_1776_flask-5014@sha256:eaf597005c159361cb8ee26018fb3741b320f331065f0c95726d83ccf2f1fba4
python3 -B swe_verified.py --instance flask-5014.json --archive flask-base.tar.gz --output results/swe --timeout 180
HF_HUB_OFFLINE=1 .swe-venv/bin/python -B score_swe.py --instance flask-5014.json \
  --submissions results/swe --output results/swe-controls --controls
HF_HUB_OFFLINE=1 .swe-venv/bin/python -B score_swe.py --instance flask-5014.json \
  --submissions results/swe --output results/swe-scores
```

The timing comparison retains each client's tool protocol. Codex uses its native workspace-write execution profile, OpenCode allows its file, glob and grep tools, Pi exposes its read, edit and write tools, and the Harness uses its default writable workspace tools. Pi and OpenCode advertise a 2,048-token output limit. The upstream server settings supply the common sampling defaults. Per-request tool names, explicit client temperature, tokens and cache receipts are preserved where available. [Codex CLI](https://github.com/openai/codex) · [OpenCode CLI](https://opencode.ai/docs/cli/) · [Pi coding agent](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent)

## Two-file coordination trial

Run `node bench/live-team-pairs.mjs /path/to/results` from `packages/harness` with the local two-slot Qwen service reserved exclusively. The script makes three new file pairs containing random acceptance and rejection codes. Each mode receives the same two files. The single agent reads them directly. The team is asked to delegate one file to each of two assistants in one batch. A passing team run requires the exact codes on disk, a verified file-read receipt from each distinct assistant, and correct child and parent outputs. The script records each run's SQLite ledger and a single metrics.json file with timings and metering coverage.

Mode order alternates by pair. Both inference slots are cleared before each run. Observed overlap measures how long both assistants have model requests outstanding, including model-server queuing. This is a small synthetic coordination workload, independent of the public coding benchmarks.

## Paired repair-feedback evaluation

The paired runner compares two immutable Harness CLI builds under the same local model, visible issue, operator-selected public suite, base checkout and deadline. Both arms receive extended file tools. The newer CLI also receives the public suite as a fixed command. The runner alternates version order across cases and archives each workspace's submitted artifacts, SQLite ledger, process exit, elapsed time and HTTP usage. The timed interval includes public tests the agent invokes. Official grading takes place separately.

Prepare a fresh state directory with a plan containing an ordered `swe_instances` list and a `public_modules` mapping from instance ID to visible baseline test path. The first instance provides the Python image used for Aider. Provide the selected official dataset rows in `instances.json`, the base-commit codeload archive as `<instance_id>.tar.gz`, and an `images.json` mapping each instance ID to an object with its complete official image name and digest in `digest`. The agent receives only the issue text and base tree. Keep all grading assets outside its workspace. The Aider checkout must contain the commit pinned in `polyglot.py`. The public runner needs Docker with the pinned Linux images already pulled. The grading environment uses Python 3.12, macOS sandbox-exec for Aider and swebench 3.0.10 for Verified.

```sh
python3 -B repair_eval.py --state "$TRIAL_DIR" --before "$BEFORE_CLI" --after "$AFTER_CLI" \
  --polyglot "$AIDER_REPO" --docker-host "$DOCKER_HOST" --preflight
python3 -B score_swe.py --instance "$TRIAL_DIR/instances.json" --instance-id "$INSTANCE_ID" \
  --image-digest "$IMAGE_DIGEST" --submissions "$TRIAL_DIR/submissions" --output "$TRIAL_DIR/controls/$INSTANCE_ID" --controls
python3 -B repair_eval.py --state "$TRIAL_DIR" --before "$BEFORE_CLI" --after "$AFTER_CLI" \
  --polyglot "$AIDER_REPO" --docker-host "$DOCKER_HOST" --timeout 180
python3 -B score_swe.py --instance "$TRIAL_DIR/instances.json" --instance-id "$INSTANCE_ID" \
  --image-digest "$IMAGE_DIGEST" --submissions "$TRIAL_DIR/submissions" --output "$TRIAL_DIR/scored/$INSTANCE_ID"
```

Run the controls and scoring commands for each instance. `IMAGE_DIGEST` is the `sha256:…` component. In the public run the host restores original visible tests from the base image. In the final run the official grader applies its regression tests in an independent container. An empty submission is recorded as unresolved. Compare final file correctness and clean CLI completion separately. Each wall time covers a single attempt, and usage coverage indicates how many model requests returned token counts.

The paired Qwen measurements, frozen revisions, public suites, image digests and failure traces are recorded in the [repair-feedback comparison](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/2026-12-03-repair-feedback/README.md).

The [four-client Qwen comparison](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/2026-12-03-qwen-clients/README.md) includes the full HumanEval run and normalized HTTP receipts. Both datasets are listed in the [experiment index](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/README.md).

## Deterministic workspace and connector checks

Run from this package after `npm run build`. Each command writes JSON to stdout.
Redirect output to a temporary directory outside the checkout.

```sh
node bench/snapshot.mjs
node bench/proposals.mjs
node bench/connectors.mjs --offline
```

The first measures snapshot reuse. The second checks concurrent proposals,
conflicts, and denied writes. The last compares upstream reads and tool calls
with fixed traces. Offline input token counts are unavailable. To measure
them, point `ROPPO_TOKEN_URL` at a local llama.cpp tokenizer and omit
`--offline`. Adding `--live` also submits model requests.
