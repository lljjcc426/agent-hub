"""Audit six frozen Aider traces. Rebuild HTTP bodies with the measured CLI in disposable workspaces."""
import argparse
import ast
import copy
import csv
import gzip
import hashlib
import http.client
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
from contextlib import closing
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def literal(path, name):
    tree = ast.parse(path.read_text())
    return next(ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
                and isinstance(n.targets[0], ast.Name) and n.targets[0].id == name)


def original(archive):
    with tempfile.TemporaryDirectory() as folder:
        db_path = Path(folder) / "ledger.sqlite"
        for suffix in ("", "-wal"):
            source = archive / ("ledger.sqlite" + suffix + ".gz")
            if source.exists():
                (Path(folder) / ("ledger.sqlite" + suffix)).write_bytes(gzip.decompress(source.read_bytes()))
        with closing(sqlite3.connect(db_path)) as db:
            events = [(seq, owner, kind, json.loads(raw)) for seq, owner, kind, raw in db.execute(
                "select sequence,task_id,type,data from events order by sequence")]
            checkpoints = {key: json.loads(v) for key, v in db.execute("select key,value from checkpoints")}
            root = db.execute("select id from runs").fetchone()[0]
    roles = {root: "parent"}
    for key, v in checkpoints.items():
        if key.startswith("task/"):
            roles[key[5:]] = "assistant-" + str(v["plan"]["index"] + 1)
    replies = {role: {} for role in roles.values()}
    names = {}
    for key, v in checkpoints.items():
        if key.startswith("model/"):
            _, owner, turn = key.split("/")
            reply = v["reply"]
            replies[roles[owner]][int(turn)] = reply
            for call in reply["calls"]:
                names[owner, call["id"]] = (int(turn), call)
    handoff = next(call for r in replies["parent"].values() for call in r["calls"] if call["name"] == "delegate")
    delegated = json.loads(handoff["arguments"])["tasks"]
    child_prompts = {job["prompt"]: "assistant-" + str(i + 1) for i, job in enumerate(delegated)}
    actual = {role: {} for role in roles.values()}
    for _, task, kind, data in events:
        if kind == "tool.completed":
            turn, call = names[task, data["callId"]]
            actual[roles[task]][call["id"]] = (turn, call, data["output"])
    stop = next(d["output"] for _, _, k, d in events if k == "run.failed")
    assert not any(k in {"context.compacted", "task.strategy_changed", "task.progress_hint"} for _, _, k, _ in events)
    return dict(events=events, root=root, roles=roles, replies=replies, child_prompts=child_prompts,
                actual=actual, budget=checkpoints["budget"], stop=stop)


def source_tree_digest(root):
    h = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file():
            h.update(path.relative_to(root).as_posix().encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return h.hexdigest()


def upstream_sources(aider, commit):
    prefix = "python/exercises/practice/tree-building/"
    def blob(name):
        return subprocess.check_output(["git", "-C", str(aider), "show", commit + ":" + prefix + name])
    return {"tree_building.py": blob("tree_building.py"), "tree_building_test.py": blob("tree_building_test.py"),
            "INSTRUCTIONS.md": blob(".docs/instructions.md") + b"\n" + blob(".docs/instructions.append.md")}


def completed(reply):
    usage = reply["usage"]
    message = {"role": "assistant", "content": reply["text"] or None}
    if reply["calls"]:
        message["tool_calls"] = [{"id": c["id"], "type": "function", "function": {
            "name": c["name"], "arguments": c["arguments"]}} for c in reply["calls"]]
    assert "providerState" not in reply
    return {"choices": [{"finish_reason": "tool_calls" if reply["calls"] else "stop", "message": message}],
            "usage": {"prompt_tokens": usage["inputTokens"], "completion_tokens": usage["outputTokens"],
                      "total_tokens": usage["totalTokens"],
                      "prompt_tokens_details": {"cached_tokens": usage["cachedInputTokens"]}}}


def restore_identifiers(body, original_run, role):
    # Fresh run IDs only affect the two opaque child IDs in the model-visible delegation receipt.
    # Check every tool call ID and its exact original output. Reinsert only those original child IDs.
    actual = original_run["actual"][role]
    for msg in body["messages"]:
        if msg["role"] != "tool":
            continue
        _, call, raw = actual[msg["tool_call_id"]]
        result = json.loads(raw)
        if call["name"] == "delegate":
            current = json.loads(msg["content"])
            assert len(result) == len(current) == 2
            for old, fresh in zip(result, current):
                fresh["taskId"] = old["taskId"]
                assert fresh == old
            msg["content"] = compact(current)
        if call["name"] == "file_search":
            result.pop("searchedRevision", None)
        assert msg["content"] == compact(result), (role, call["name"], msg["tool_call_id"])


def replay(run, cli, node, fixture, public_runner, prompt, token_cap):
    calls = {role: [] for role in run["replies"]}
    errors = []

    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            try:
                assert self.path == "/v1/chat/completions"
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                goal = next(m["content"] for m in body["messages"] if m["role"] == "user")
                role = "parent" if goal == prompt else run["child_prompts"][goal]
                turn = len(calls[role])
                restore_identifiers(body, run, role)
                calls[role].append(body)
                reply = run["replies"][role].get(turn)
                if reply is None:
                    assert role == "parent"
                    status, result = 400, {"error": {"message": "End of recorded replies"}}
                else:
                    status, result = 200, completed(reply)
            except Exception as exc:
                errors.append(repr(exc))
                status, result = 500, {"error": {"message": "Diagnostic replay did not match the trace"}}
            data = compact(result).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Endpoint) as server:
        thread = threading.Thread(target=lambda: server.serve_forever(poll_interval=0.02))
        thread.start()
        try:
            root = Path(tmp)
            project = root / "workspace"
            project.mkdir()
            for name, source in fixture.items():
                (project / name).write_bytes(source)
            public_file = root / "original_test.py"
            public_file.write_bytes(fixture["tree_building_test.py"])
            opts = ["--delegate", "--extended-files", "--steps", "32", "--max-tokens", str(token_cap),
                    "--max-children", "2", "--depth", "1", "--concurrency", "2",
                    "--public-test-command", json.dumps([sys.executable, "-B", str(public_runner), str(public_file)]),
                    "--workspace", str(project), "--db", str(root/"diagnostic.sqlite"), "--write", prompt]
            env = {"PATH": os.environ["PATH"], "HOME": str(root), "TMPDIR": str(root),
                   "HARNESS_BASE_URL": "http://127.0.0.1:" + str(server.server_port) + "/v1",
                   "HARNESS_MODEL": "qwen3-8b", "HARNESS_CONTEXT_TOKENS": "16384"}
            result = subprocess.run([str(node), str(cli), "run", *opts], cwd=project, env=env,
                                    capture_output=True, text=True, timeout=30)
            if errors:
                raise ValueError(errors)
            rec = json.loads(result.stdout.strip().splitlines()[-1])
            assert result.returncode == 1 and rec["status"] == "failed", rec
            if token_cap == 160000:
                assert rec["output"] == run["stop"], (rec["output"], run["stop"])
            for role, original_replies in run["replies"].items():
                extra = int(role == "parent" and (run["stop"].endswith("400") or token_cap > 160000))
                assert len(calls[role]) == len(original_replies) + extra
        finally:
            server.shutdown()
            thread.join()
    return calls


class Model:
    def __init__(self, port):
        self.client = http.client.HTTPConnection("127.0.0.1", port, timeout=150)

    def request(self, path, body=None):
        method = "GET" if body is None else "POST"
        self.client.request(method, path, body=None if body is None else compact(body).encode(),
                            headers={"Content-Type": "application/json"})
        response = self.client.getresponse()
        return response.status, json.loads(response.read())

    def count(self, body):
        status, formatted = self.request("/apply-template", body)
        assert status == 200, formatted
        status, parsed = self.request("/tokenize", {"content": formatted["prompt"], "add_special": True,
                                                  "parse_special": True})
        assert status == 200, parsed
        return len(parsed["tokens"])


def search_duplicates(body):
    seen = set()
    alternate = copy.deepcopy(body)
    statements = {c["id"]: c["function"] for m in alternate["messages"] for c in m.get("tool_calls", [])}
    duplicates = 0
    for m in alternate["messages"]:
        if m["role"] != "tool":
            continue
        call = statements[m["tool_call_id"]]
        if call["name"] != "file_search":
            continue
        args = json.loads(call["arguments"])
        # Same query, arguments and exact complete result, including every match's file revision.
        signature = (json.dumps(args, sort_keys=True), m["content"])
        page = json.loads(m["content"])
        if signature in seen and page.get("matches") and page.get("nextOffset") is None:
            m["content"] = "Identical results for the same query and file revisions as earlier in this conversation."
            duplicates += 1
        seen.add(signature)
    return duplicates, alternate


def write_csv(path, records):
    with path.open("w", newline="") as dest:
        w = csv.DictWriter(dest, fieldnames=records[0].keys(), lineterminator="\n")
        w.writeheader()
        w.writerows(records)


def record_turns(run, label):
    turns = []
    for _, owner, kind, data in run["events"]:
        if kind not in ("model.completed", "model.failed"):
            continue
        role, turn = run["roles"][owner], data["round"]
        reply = run["replies"][role].get(turn, {})
        uses = reply.get("calls", [])
        usage = data.get("usage", {})
        phase = ("assistant" if role != "parent" else "parent_through_delegation" if turn <= 4
                 else "parent_after_report")
        ts = datetime.fromtimestamp(data["startedAtMs"] / 1000, timezone(timedelta(hours=8)))
        turns.append(dict(trial=label, step=data["step"], role=role, role_turn=turn+1,
                          phase=phase, event=kind, started_at=ts.isoformat(timespec="milliseconds"),
                          duration_ms=data["durationMs"], input_tokens=usage.get("inputTokens"),
                          cached_input_tokens=usage.get("cachedInputTokens"), output_tokens=usage.get("outputTokens"),
                          total_tokens=usage.get("totalTokens"), calls=" | ".join(c["name"] for c in uses),
                          search_terms=" | ".join(json.loads(c["arguments"])["query"] for c in uses
                                                  if c["name"] == "file_search")))
    return sorted(turns, key=lambda r: r["step"])


def main(opt):
    exp = opt.repo / "packages/harness/experiments/2026-12-03-search-delivery"
    bench = exp.parents[1] / "bench"
    sources = json.loads((exp / "sources.json").read_text())
    prompt = literal(bench/"polyglot.py","INSTRUCTION") + literal(exp/"run.py", "TEAM")
    fixture = upstream_sources(opt.aider, sources["aider_commit"])
    model = Model(opt.port)
    status, props = model.request("/props")
    assert status == 200 and props["model_alias"] == "qwen3-8b"
    ctx = props["default_generation_settings"]["n_ctx"]
    assert ctx == 16384
    by_trial = {}
    turns = []
    verified_builds = set()
    for receipt in sorted((exp / "runs/edit-delivery/tree-building/team").glob("*.json")):
        label = receipt.stem
        original_receipt = json.loads(receipt.read_text())
        assert sha(prompt.encode()) == original_receipt["prompt_sha256"]
        build = original_receipt["build"]
        dist = opt.state / "builds" / build["commit"] / "dist"
        if dist not in verified_builds:
            assert source_tree_digest(dist) == build["dist_sha256"]
            verified_builds.add(dist)
        run = original(opt.state/"final/raw"/original_receipt["trial"])
        rows = record_turns(run, label)
        calls = replay(run, dist/"cli/bin.js", opt.node, fixture, exp/"public_aider.py", prompt, 160000)
        status400 = run["stop"].endswith("400")
        if status400:
            terminal = calls["parent"][-1]
        else:
            extended = replay(run, dist/"cli/bin.js", opt.node, fixture, exp/"public_aider.py", prompt, 320000)
            assert extended["parent"][:-1] == calls["parent"]
            terminal = extended["parent"][-1]
        for row in rows:
            body = calls[row["role"]][row["role_turn"]-1]
            count = model.count(body)
            if row["input_tokens"] is not None and count != row["input_tokens"]:
                raise ValueError((label,row["role"],row["role_turn"],count,row["input_tokens"]))
            row["reconstructed_prompt_tokens"] = count
        terminal_tokens = model.count(terminal)
        repeated, alternate = search_duplicates(terminal)
        shorter = model.count(alternate)
        live = None
        next_action = None
        if status400:
            assert terminal_tokens > ctx, (label,terminal_tokens)
            status, answer = model.request("/v1/chat/completions", terminal)
            assert status == 400, (status,answer)
            error = answer["error"]
            assert error["type"] == "exceed_context_size_error" or "context" in error["message"].lower(), error
            assert error.get("n_prompt_tokens") == terminal_tokens and error.get("n_ctx") == ctx, error
            live = {"status": status, "error": error}
            if opt.probe_next_actions:
                assert repeated and shorter < ctx
                # Only run the counterfactual when the original run could admit this invocation.
                assert sum(r["total_tokens"] or 0 for r in rows) + 20480 <= 160000
                begin = monotonic()
                status, continuation = model.request("/v1/chat/completions", alternate)
                elapsed = round(monotonic() - begin, 3)
                assert status == 200, (status, continuation)
                choice = continuation["choices"][0]
                used = continuation["usage"]
                assert used["prompt_tokens"] == shorter
                next_action = {"status":status, "finish":choice["finish_reason"], "usage":used,
                               "probe_wall_seconds":elapsed,
                               "tool_calls":[{"name":c["function"]["name"],"arguments":c["function"]["arguments"]}
                                             for c in choice["message"].get("tool_calls",[])],
                               "text":choice["message"].get("content")}
        known = sum(x["total_tokens"] or 0 for x in rows)
        assert known == original_receipt["usage"]["input"] + original_receipt["usage"]["output"]
        assert run["budget"]["tokens"] == known + (20480 if status400 else 0)
        phases = {}
        for name in ("parent_through_delegation", "assistant", "parent_after_report"):
            group = [row for row in rows if row["phase"] == name]
            phases[name] = {key:sum(r[key] or 0 for r in group) for key in
                            ["input_tokens","output_tokens","cached_input_tokens","total_tokens"]}
        by_trial[label] = {"stop": run["stop"], "phases": phases, "known_tokens": known,
                           "before_next_request_remaining": 160000-known,
                           "ledger_final_charge":run["budget"]["tokens"], "reservation": 20480,
                           "workspace_search_calls":sum(r["calls"]=="file_search" for r in rows if r["role"]=="parent"),
                           "root_edit_calls":sum(c["name"] in ("file_edit","file_patch","apply_artifact")
                                                 for _,c,_ in run["actual"]["parent"].values()),
                           "root_report_reads":sum(c["name"]=="task_result" for _,c,_ in run["actual"]["parent"].values()),
                           "root_public_tests":sum(c["name"]=="run_public_tests" for _,c,_ in run["actual"]["parent"].values()),
                           "terminal_request": {"sent_in_original":status400, "input_tokens":terminal_tokens,
                                          "json_bytes":len(compact(terminal).encode()), "sha256":sha(compact(terminal).encode()),
                                          "live_rejection_replay":live, "identical_complete_positive_results":repeated,
                                          "prompt_tokens_with_repeated_responses_replaced":shorter,
                                          "one_turn_counterfactual":next_action}}
        turns.extend(rows)
        print(label, run["stop"], known, terminal_tokens, repeated, shorter, flush=True)
    (opt.out/"evidence.json").write_text(json.dumps({"context_capacity":ctx, "trials":by_trial},indent=2)+"\n")
    write_csv(opt.out/"turns.csv", turns)
    model.client.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for arg in ("repo","state","aider","node","out"):
        p.add_argument("--"+arg, type=Path, required=True)
    p.add_argument("--port", type=int, default=19272)
    p.add_argument("--probe-next-actions", action="store_true", help="Generate one unexecuted next decision for each of the three overlong historical requests")
    main(p.parse_args())
