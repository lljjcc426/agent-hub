"""Compute costs from provider receipts and grade independently from frozen source bytes."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import urllib.request

HERE = Path(__file__).resolve().parent
PYTEST = (["src/_pytest/config/argparsing.py", "src/_pytest/helpconfig.py",
           "src/_pytest/_io/terminalwriter.py", "src/_pytest/_io/__init__.py"],
          ["argparsing.py", "pytestdebug.log", "terminalwriter.py", "test_repro_skip_class.py"])
FLASK = (["src/flask/signals.py", "src/flask/logging.py", "src/flask/cli.py", "src/flask/__init__.py"],
         ["signals.py", "flask.log", "__init__.py", "routes.py"])


def packed(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def oracle(root, spec):
    files, words = spec
    lines = {p: (root / p).read_bytes().split(b"\n") for p in files}
    answer = {word: {"names": sorted(p for p in files if Path(p).name == word),
                     "refs": sorted(f"{p}:{n}" for p, body in lines.items()
                                    for n, line in enumerate(body, 1) if word.encode() in line)} for word in words}
    return answer, lines


def unique_pairs(pairs):
    if len(pairs) != len(dict(pairs)):
        raise ValueError("Duplicate JSON keys")
    return dict(pairs)


def grade(answer, truth, lines):
    def normalize(raw, annotated):
        value = json.loads(raw, object_pairs_hook=unique_pairs)
        if not isinstance(value, dict) or value.keys() != truth.keys():
            raise ValueError("Missing or extra query")
        normalized = {}
        for key, result in value.items():
            if set(result) != {"names", "refs"} or any(not isinstance(result[k], list) or
                    any(not isinstance(x, str) for x in result[k]) for k in result):
                raise ValueError("Invalid fields")
            refs = []
            for ref in result["refs"]:
                match = re.fullmatch(r"([^:]+):([1-9][0-9]*)(?::(.+))?", ref)
                if not match:
                    raise ValueError("Invalid path and line")
                path, number, snippet = match.groups()
                if snippet is not None and (not annotated or path not in lines or
                        int(number) > len(lines[path]) or snippet.encode() not in lines[path][int(number)-1]):
                    raise ValueError("Extra or unsupported snippet")
                refs.append(f"{path}:{number}")
            normalized[key] = {"names": sorted(result["names"]), "refs": sorted(refs)}
        return normalized
    scores = {}
    for label, allow in (("strict", False), ("pathLineFacts", True)):
        try:
            scores[label] = normalize(answer, allow) == truth
        except (ValueError, TypeError, KeyError):
            scores[label] = False
    return scores


class PayloadMeter:
    def __init__(self, endpoint):
        self.endpoint, self.cache = endpoint, {}

    def count(self, value):
        if not value:
            return 0
        key = digest(value)
        if key not in self.cache:
            body = packed({"content": value, "add_special": False, "parse_special": False}).encode()
            req = urllib.request.Request(self.endpoint + "/tokenize", data=body, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as reply:
                self.cache[key] = len(json.load(reply)["tokens"])
        return self.cache[key]


def sections(request):
    if request.get("tools"):
        yield "schemas", "tools", packed(request["tools"])
    names = {}
    for index, message in enumerate(request["messages"]):
        kind = message["role"]
        origin = str(index)
        if kind == "tool":
            origin = message["tool_call_id"]
            kind = "tool/" + names[origin]
        if message.get("content"):
            yield kind, origin, message["content"]
        if message.get("reasoning_content"):
            yield "assistant/reasoning", origin, message["reasoning_content"]
        if message.get("tool_calls"):
            for call in message["tool_calls"]:
                names[call["id"]] = call["function"]["name"]
            yield "assistant/calls", origin, packed(message["tool_calls"])


def summarize(folder, root, meter):
    run = json.loads((folder / "execution.json").read_text())
    data = sqlite3.connect(folder / "run.sqlite")
    events = [(task, kind, json.loads(raw)) for task, kind, raw in data.execute(
        "select task_id,type,data from events order by sequence")]
    data.close()
    db_usage = []
    task_roles = {}
    tool_events = Counter()
    empty = 0
    for task, kind, item in events:
        if kind == "task.started":
            identity = item.get("provider", "")
            task_roles[task] = identity.split("/")[-1] if identity.startswith("local-qwen/") else "parent"
        if kind == "model.completed" and item.get("usage"):
            u = item["usage"]
            db_usage.append((task_roles[task], u["inputTokens"], u["outputTokens"], u.get("cachedInputTokens")))
        if kind in ("tool.completed", "tool.failed"):
            tool_events[(kind, item["name"])] += 1
            if kind == "tool.completed" and item["name"] == "file_search":
                try:
                    page = json.loads(item["output"])
                    empty += int(page.get("matches") == [] and page.get("nextOffset") is None)
                except (ValueError, KeyError, AttributeError):
                    pass
    calls, catalog, exposures = [], {}, set()
    billed = []
    missing = 0
    for wire in sorted((json.loads(line) for line in (folder / "wire.jsonl").read_text().splitlines()), key=lambda x: x["number"]):
        rep = wire.get("reply") or {}
        u = rep.get("usage") or {}
        role = wire["role"]
        inp, out = u.get("prompt_tokens"), u.get("completion_tokens")
        cached = u.get("prompt_tokens_details", {}).get("cached_tokens")
        ids = []
        for kind, origin, payload in sections(wire["request"]):
            key = digest(packed([role, kind, origin, digest(payload)]))
            if key not in catalog:
                catalog[key] = {"role": role, "source": kind, "payloadSha256": digest(payload),
                                "tokens": meter.count(payload), "exposures": 0}
            catalog[key]["exposures"] += 1
            ids.append(key)
        if inp is None or out is None:
            missing += 1
        else:
            billed.append((role, inp, out, cached))
        msg = (rep.get("choices") or [{}])[0].get("message") or {}
        actions = []
        for c in msg.get("tool_calls", []):
            action = {"name": c["function"]["name"]}
            if action["name"] == "file_search":
                try:
                    args = json.loads(c["function"]["arguments"])
                    action.update({k: args[k] for k in ("query", "offset", "directory", "regex", "paths") if k in args})
                except ValueError:
                    action["invalidJson"] = True
            actions.append(action)
        for msg in wire["request"]["messages"]:
            if msg["role"] == "tool":
                try:
                    content = json.loads(msg["content"])
                    if isinstance(content, dict):
                        for field in ("filenameEvidence", "runtimeHint"):
                            if field in content:
                                exposures.add((field, role, msg["tool_call_id"]))
                except ValueError:
                    pass
        calls.append({"seq": wire["number"], "role": role, "http": wire["status"], "input": inp, "output": out,
                      "cachedInput": cached, "ms": wire["elapsedMs"], "sources": ids, "actions": actions})
    assert Counter(billed) == Counter(db_usage), folder.name + ": provider and journal disagree"
    by_kind, repeated = Counter(), Counter()
    for entry in catalog.values():
        k = entry["source"]
        by_kind[k] += entry["tokens"] * entry["exposures"]
        repeated[k] += entry["tokens"] * (entry["exposures"] - 1)
    result = {**run, "requests": len(calls), "missingUsage": missing, "providerJournalAgrees": True,
              "input": sum(i for _, i, _, _ in billed) if not missing else None,
              "output": sum(o for _, _, o, _ in billed) if not missing else None,
              "cachedInput": sum(c for _, _, _, c in billed) if not missing and all(c is not None for *_, c in billed) else None,
              "stepsWithProvider": dict(Counter(role for role, *_ in billed)), "emptySearches": empty,
              "toolOutcomes": {a + "/" + b: n for (a, b), n in tool_events.items()},
              "distinctToolResultsShownWith": dict(Counter(field for field, _, _ in exposures)),
              "payloadBySource": dict(by_kind), "replayedPayloadBySource": dict(repeated)}
    if not missing:
        result["total"] = result["input"] + result["output"]
        result["templateAndBoundariesResidual"] = result["input"] - sum(by_kind.values())
    if run["topology"] == "issue":
        patch = (folder / "candidate.patch").read_bytes()
        result.update(patchBytes=len(patch), patchSha256=hashlib.sha256(patch).hexdigest(),
                      status=json.loads((folder / "stdout").read_text())["status"])
        if patch:
            raise ValueError("A changed tree requires separate official grading")
        result["resolved"] = False
    else:
        answer = json.loads((folder / "answer.json").read_text())
        truth, lines = oracle(root, FLASK if run["topology"] == "flask" else PYTEST)
        result.update(status=answer["status"], answer=answer["answer"], grade=grade(answer["answer"], truth, lines))
        if "decisions" in answer:
            result["parentDecisions"] = answer["decisions"]
    return result, {"calls": calls, "sourceCatalog": catalog}


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("trials", type=Path)
    cli.add_argument("out", type=Path)
    cli.add_argument("--endpoint", required=True)
    cli.add_argument("--reviewed", type=Path)
    a = cli.parse_args()
    a.out.mkdir(exist_ok=True)
    meter = PayloadMeter(a.endpoint)
    summary = {}
    for prefix, trials in (("", a.trials), ("reviewed-", a.reviewed)):
        if trials is None:
            continue
        for f in sorted(trials.glob("*/execution.json")):
            d = f.parent
            tree = trials / "flask-source" if d.name.startswith("flask-") else d / "project"
            result, ledger = summarize(d, tree, meter)
            summary[prefix + d.name] = result
            write(a.out / (prefix + d.name + ".json"), ledger)
    write(a.out.parent / "summary.json", summary)
    write(a.out.parent / "truth.json", {"pytest": oracle(a.trials / "solo-base-1/project", PYTEST)[0],
                                         "flask": oracle(a.trials / "flask-source", FLASK)[0]})
