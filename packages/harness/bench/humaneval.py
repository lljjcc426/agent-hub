"""Run actual coding-agent CLIs against an immutable OpenAI HumanEval editing slice.

The provided task contains the upstream prompt only. Its official assertions run
after the agent exits in a separate local judge process with a private profile.
"""
from __future__ import annotations

import argparse
import errno
from contextlib import contextmanager
import gzip
import hashlib
import http.client
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

DATA_SHA256 = "b796127e635a67f93fb35c04f4cb03cf06f38c8072ee7cee8833d7bee06979ef"
AGENTS = ("harness", "codex", "opencode", "pi")
PACKAGE = Path(__file__).resolve().parents[1]
PROMPT = ("Read solution.py. Implement its documented Python function, keeping the signature and examples. "
          "Use your file tools to save the complete implementation in solution.py, then finish. "
          "The grader checks the saved file.")
PROFILE = """(version 1)
(allow default)
(deny network*)
(deny process-fork)
(deny file-write*)
(deny file-read*)
(allow file-read-metadata)
(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/Library/Developer")
                  (subpath "/private/var/db/dyld") (subpath "/opt/homebrew") (subpath "/dev")
                  (subpath "/private/etc") (subpath "/etc") (literal "/"))
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger"))
"""


def dump(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def judge_source(source):
    # Restrict the *judge*, independently of each coding client's tools. Never
    # execute generated code on this machine when the judge profile is unavailable.
    judge = shutil.which("sandbox-exec")
    if sys.platform != "darwin" or not judge:
        raise RuntimeError("This local grader requires macOS sandbox-exec")
    prelude = ("import json,sys,resource\n"
               "resource.setrlimit(resource.RLIMIT_CPU,(2,3))\n"
               "resource.setrlimit(resource.RLIMIT_FSIZE,(0,0))\n"
               "exec(compile(sys.stdin.read(),'<submission>','exec'),{})\n")
    try:
        run = subprocess.run([judge, "-p", PROFILE, sys.executable, "-I", "-S", "-B", "-c", prelude],
                             input=source, text=True, capture_output=True, cwd="/",
                             timeout=7, env={"PATH": "/usr/bin:/bin", "LANG": "C"})
    except subprocess.TimeoutExpired:
        return False, "time limit"
    return run.returncode == 0, ("" if run.returncode == 0 else f"judge exit {run.returncode}: " + run.stderr[-1000:])


def grade(code, row):
    return judge_source(code + "\n" + row["test"] + "\ncheck(" + row["entry_point"] + ")\n")


def record_frame(payload, receipt):
    if not isinstance(payload, dict):
        return
    response = payload.get("response", {})
    usage = payload.get("usage") or (response.get("usage") if isinstance(response, dict) else None)
    if isinstance(usage, dict):
        i = usage.get("input_tokens", usage.get("prompt_tokens"))
        o = usage.get("output_tokens", usage.get("completion_tokens"))
        if isinstance(i, int) and isinstance(o, int):
            details = usage.get("input_tokens_details") or usage.get("prompt_tokens_details") or {}
            receipt["tokens"] = [i, o]
            if isinstance(details.get("cached_tokens"), int):
                receipt["cached_input_tokens"] = details["cached_tokens"]
    timing = payload.get("timings")
    if isinstance(timing, dict):
        receipt["llama_timings"] = {k: timing[k] for k in (
            "prompt_n", "prompt_ms", "predicted_n", "predicted_ms", "cache_n"
        ) if k in timing}


class Meter(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, upstream):
        self.upstream = urlsplit(upstream)
        if self.upstream.scheme != "http" or self.upstream.hostname not in {"127.0.0.1", "localhost"}:
            raise ValueError("Supply an HTTP loopback llama.cpp endpoint")
        self.receipts = []
        super().__init__(("127.0.0.1", 0), Forward)


class Forward(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.forward()

    def do_POST(self):
        self.forward()

    def forward(self):
        path = self.path.split("?")[0]
        if path not in {"/v1/models", "/v1/responses", "/v1/chat/completions", "/health"}:
            self.send_error(404)
            return
        n = int(self.headers.get("Content-Length") or 0)
        if n > 16 * 1024 * 1024:
            self.send_error(413)
            return
        body = self.rfile.read(n) if n else None
        params = json.loads(body) if body else {}
        start = time.monotonic()
        receipt = {"path": path, "model": params.get("model"), "stream": params.get("stream", False),
                   "tool_names": [t.get("name") or (t.get("function") or {}).get("name")
                                  or t.get("type") for t in params.get("tools", [])],
                   "request_bytes": n, "temperature": params.get("temperature")}
        self.server.receipts.append(receipt)
        upstream = self.server.upstream
        conn = http.client.HTTPConnection(upstream.hostname, upstream.port, timeout=150)
        frames = bytearray()
        try:
            conn.request(self.command, self.path, body=body, headers={"Content-Type": "application/json",
                                                                      "Accept": self.headers.get("Accept", "*/*")})
            response = conn.getresponse()
            receipt["http_status"] = response.status
            self.send_response(response.status)
            self.send_header("Content-Type", response.getheader("Content-Type", "application/json"))
            self.send_header("Connection", "close")
            self.end_headers()
            while True:
                chunk = response.read1(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
                if len(frames) < 16 * 1024 * 1024:
                    frames.extend(chunk)
        except (OSError, http.client.HTTPException) as err:
            receipt["transport_error"] = str(err)
        finally:
            conn.close()
            receipt["elapsed_s"] = round(time.monotonic() - start, 3)
        for line in frames.splitlines():
            if line.startswith(b"data:"):
                try:
                    record_frame(json.loads(line[5:]), receipt)
                except (TypeError, ValueError):
                    pass
        if not frames.startswith(b"data:"):
            try:
                record_frame(json.loads(frames), receipt)
            except (TypeError, ValueError):
                pass


def setup(agent, project, state, url, options, prompt):
    # Do not load user credentials, extensions, skills, or previous histories.
    env = {"PATH": os.environ["PATH"], "HOME": str(state), "TMPDIR": str(state / "tmp"),
           "LANG": "en_US.UTF-8", "CI": "1", "NO_COLOR": "1",
           "XDG_DATA_HOME": str(state / "data"), "XDG_CACHE_HOME": str(state / "cache"),
           "XDG_CONFIG_HOME": str(state / "config"), "XDG_STATE_HOME": str(state / "state")}
    (state / "tmp").mkdir()
    model = options.model
    if agent in {"harness", "harness-team"}:
        env.update(HARNESS_BASE_URL=url, HARNESS_MODEL=model)
        if getattr(options, "harness_context_tokens", None):
            env["HARNESS_CONTEXT_TOKENS"] = str(options.harness_context_tokens)
        delegation = ["--delegate"] if agent == "harness-team" else []
        extra = ["--extended-files"] if getattr(options, "harness_extended_files", False) else []
        public = getattr(options, "public_test_command", None)
        extra.extend(getattr(options, "harness_args", []))
        if public:
            extra += ["--public-test-command", json.dumps(public)]
        return [shutil.which("node"), str(options.cli), "run", *delegation, *extra, "--workspace", str(project),
                "--db", str(state / "ledger.sqlite"), "--write", prompt], env
    if agent == "codex":
        env["CODEX_HOME"] = str(state)
        (state / "config.toml").write_text(
            'model_provider="qwenlocal"\nmodel=' + json.dumps(model) +
            '\nmodel_context_window=16384\nmodel_reasoning_effort="none"\nweb_search="disabled"\n'
            '[model_providers.qwenlocal]\nname="Local Qwen"\nbase_url=' + json.dumps(url) +
            '\nwire_api="responses"\nsupports_websockets=false\nrequires_openai_auth=false\n'
            '[features]\nshell_snapshot=false\n[analytics]\nenabled=false\n')
        return [options.codex, "exec", "--skip-git-repo-check", "--ephemeral", "--json",
                "-s", "workspace-write", "-C", str(project), prompt], env
    if agent == "opencode":
        config = {"enabled_providers": ["qwenlocal"], "model": "qwenlocal/" + model,
                  "small_model": "qwenlocal/" + model,
                  "provider": {"qwenlocal": {"npm": "@ai-sdk/openai-compatible", "name": "Local Qwen",
                                "options": {"baseURL": url, "apiKey": "local"},
                                "models": {model: {"name": model, "limit": {"context": 16384, "output": 2048}}}}},
                  "permission": {"*": "deny", "read": "allow", "edit": "allow", "write": "allow",
                                 "glob": "allow", "grep": "allow"}}
        env.update(OPENCODE_CONFIG_CONTENT=json.dumps(config), OPENCODE_DISABLE_MODELS_FETCH="1",
                   OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_LSP_DOWNLOAD="1",
                   OPENCODE_DISABLE_AUTOCOMPACT="1")
        return [options.opencode, "run", "--pure", "--format", "json", "-m", "qwenlocal/" + model,
                "--dir", str(project), prompt], env
    env.update(PI_CODING_AGENT_DIR=str(state), PI_OFFLINE="1")
    dump(state / "models.json", {"providers": {"qwenlocal": {"baseUrl": url, "api": "openai-completions",
         "apiKey": "local", "models": [{"id": model, "name": model, "reasoning": False,
         "contextWindow": 16384, "maxTokens": 2048, "compat": {"supportsDeveloperRole": False}}]}}})
    return [options.pi, "-p", "--offline", "--no-session", "--mode", "json", "--no-extensions",
            "--no-skills", "--no-prompt-templates", "--no-themes", "--tools", "read,edit,write",
            "--provider", "qwenlocal", "--model", model, prompt], env


def clear_slots(endpoint):
    upstream = urlsplit(endpoint)
    if upstream.scheme != "http" or upstream.hostname not in {"localhost", "127.0.0.1"}:
        raise ValueError("Expected a dedicated loopback server")
    conn = http.client.HTTPConnection(upstream.hostname, upstream.port, timeout=5)
    try:
        conn.request("GET", "/slots")
        res = conn.getresponse()
        slots = json.loads(res.read())
        if res.status != 200 or not isinstance(slots, list) or not slots:
            raise RuntimeError("A llama.cpp server with slot management is required")
        if any(slot.get("is_processing", True) for slot in slots):
            raise RuntimeError("A client is still using the benchmark server")
        for slot in slots:
            conn.request("POST", "/slots/" + str(int(slot["id"])) + "?action=erase", body=b"")
            res = conn.getresponse()
            reply = res.read()
            if res.status != 200:
                raise RuntimeError("Could not reset cache before trial: " + str(reply[:200]))
        return len(slots)
    finally:
        conn.close()


def run_client(agent, project, state, folder, options, prompt):
    slots = clear_slots(options.endpoint)
    meter = Meter(options.endpoint)
    thread = threading.Thread(target=meter.serve_forever, daemon=True)
    thread.start()
    cmd, env = setup(agent, project, state, f"http://127.0.0.1:{meter.server_port}/v1", options, prompt)
    with (folder / "stdout.jsonl").open("wb") as out, (folder / "stderr.log").open("wb") as err:
        start = time.monotonic()
        proc = subprocess.Popen(cmd, cwd=project, env=env, stdout=out, stderr=err, start_new_session=True)
        try:
            exitcode = proc.wait(options.timeout)
            timed_out = False
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            exitcode = proc.wait()
            timed_out = True
        elapsed = time.monotonic() - start
        # Capture elapsed time at native exit, then reclaim the dedicated
        # session group before grading the submitted file or deleting its profile.
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            time.sleep(0.15)
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    meter.shutdown()
    meter.server_close()
    thread.join()
    ledger = state / "ledger.sqlite"
    if ledger.exists():
        # The native client is stopped. Copy the main DB and any uncheckpointed
        # WAL together, including after a forced timeout. The shared-memory index
        # is transient; SQLite reconstructs it when opening this captured pair.
        shutil.copyfile(ledger, folder / "ledger.sqlite")
        wal = Path(str(ledger) + "-wal")
        if wal.exists() and wal.stat().st_size:
            shutil.copyfile(wal, folder / "ledger.sqlite-wal")
    requests = [e for e in meter.receipts if e["model"]]
    usage = [e["tokens"] for e in requests if "tokens" in e]
    return {"agent": agent, "exitcode": exitcode, "timeout": timed_out, "wall_s": round(elapsed, 3),
            "model_requests": len(requests), "usage_coverage": len(usage), "cleared_slots": slots,
            "reported_tokens": list(map(sum, zip(*usage))) if usage else None, "requests": meter.receipts}


@contextmanager
def trial_directory():
    root = Path(tempfile.mkdtemp(prefix="harness-humaneval-")).resolve()
    try:
        yield root
    finally:
        # A native client may leave registry helpers updating its temporary
        # profile after reporting its result. Retry deletion of this trial only.
        for attempt in range(5):
            try:
                shutil.rmtree(root)
                break
            except FileNotFoundError:
                if not root.exists():
                    break
            except OSError as exc:
                if exc.errno not in (errno.ENOTEMPTY, errno.EBUSY):
                    raise
            time.sleep(0.1 * 2 ** attempt)
        else:
            print(f"Retained busy trial directory: {root}", file=sys.stderr, flush=True)


def trial(agent, row, options, judge=grade):
    folder = options.output / row["task_id"].replace("/", "-") / agent
    if (folder / "result.json").exists():
        raise ValueError("Output already contains this trial: " + str(folder))
    folder.mkdir(parents=True, exist_ok=True)
    with trial_directory() as root:
        project, state = root / "project", root / "client"
        project.mkdir()
        state.mkdir()
        target = project / row.get("filename", "solution.py")
        target.write_text(row["prompt"])
        for name, text in row.get("extra_files", {}).items():
            (project / name).write_text(text)
        result = run_client(agent, project, state, folder, options, row.get("instruction", PROMPT))
        code = target.read_text() if not target.is_symlink() and target.is_file() and target.stat().st_size < 65536 else ""
        (folder / target.name).write_text(code)
        passed, cause = judge(code, row)
        result.update(task=row["task_id"], tests_passed=passed, changed=code != row["prompt"], judge=cause)
        result["pass"] = passed and result["exitcode"] == 0 and not result["timeout"] and bool(result["model_requests"])
        dump(folder / "result.json", result)
        print(agent, row["task_id"], passed, result["wall_s"], result["model_requests"], flush=True)


def arguments(description=__doc__):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--agents", default=",".join(AGENTS))
    parser.add_argument("--model", default="qwen3-8b")
    parser.add_argument("--endpoint", default="http://127.0.0.1:19272")
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--cli", type=Path, default=PACKAGE / "dist/cli/bin.js")
    parser.add_argument("--codex", default=shutil.which("codex"))
    parser.add_argument("--pi", default=shutil.which("pi"))
    parser.add_argument("--opencode", default=str(PACKAGE.parents[1] / "node_modules/.bin/opencode"))
    return parser


def main():
    parser = arguments()
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--tasks", default="0,1,2,3,4,5,6,7")
    opt = parser.parse_args()
    blob = opt.dataset.read_bytes()
    if hashlib.sha256(blob).hexdigest() != DATA_SHA256:
        raise ValueError("Official dataset checksum mismatch")
    rows = {r["task_id"]: r for r in map(json.loads, gzip.decompress(blob).splitlines())}
    if opt.tasks == "all":
        chosen = list(rows.values())
    else:
        numbers = []
        for value in opt.tasks.split(","):
            bounds = value.split("-")
            if len(bounds) == 1:
                numbers.append(int(value))
            elif len(bounds) == 2 and int(bounds[0]) <= int(bounds[1]):
                numbers.extend(range(int(bounds[0]), int(bounds[1]) + 1))
            else:
                raise ValueError("Invalid task range")
        if len(numbers) != len(set(numbers)):
            raise ValueError("Repeated task")
        chosen = [rows["HumanEval/" + str(n)] for n in numbers]
    agents = opt.agents.split(",")
    if any(a not in AGENTS for a in agents):
        raise ValueError("Unrecognized agent")
    opt.output = opt.output.resolve()
    opt.cli = opt.cli.resolve()
    for row in chosen:
        passed, cause = grade(row["prompt"] + row["canonical_solution"], row)
        if not passed or grade(row["prompt"], row)[0]:
            raise RuntimeError("Judge control failed: " + cause)
        offset = int(row["task_id"].split("/")[-1]) % len(agents)
        for agent in agents[offset:] + agents[:offset]:
            trial(agent, row, opt)


if __name__ == "__main__":
    main()
