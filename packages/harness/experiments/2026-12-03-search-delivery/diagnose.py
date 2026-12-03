"""Derive search repetitions, edit retries and terminal states after model execution."""
import argparse
import gzip
import hashlib
import json
import sqlite3
import tempfile
from collections import Counter
from contextlib import closing
from pathlib import Path

HERE = Path(__file__).resolve().parent
WRITES = {"file_edit", "file_patch", "file_change", "apply_artifact"}


def search_key(arguments):
    directory = arguments.get("directory") or "."
    paths = arguments.get("paths", [])
    if not isinstance(paths, list) or not all(isinstance(path, str) for path in paths):
        return None
    return (arguments.get("query"), arguments.get("regex") is True,
            "." if directory == "./" else directory, tuple(sorted(set(paths))))


def repeat_searches(events):
    """Use one definition on every build, including the baseline without search fingerprints."""
    history = {}
    later_turn = same_turn = 0
    for item in events:
        role = item["role"]
        seen = history.setdefault(role, {})
        if item["outcome"] != "tool.completed":
            continue
        if item["name"] in WRITES:
            seen.clear()
            continue
        if item["name"] != "file_search" or item.get("offset", 0) != 0:
            continue
        key = search_key(item)
        prior = seen.pop(key, None)
        if item.get("hits") != 0 or item.get("nextOffset") is not None or item["turn"] is None:
            continue
        if prior is not None:
            if prior == item["turn"]:
                same_turn += 1
            elif prior < item["turn"]:
                later_turn += 1
        seen[key] = item["turn"]
    return {"later_turn": later_turn, "same_turn": same_turn}


def root_stop(receipt, archive):
    if receipt["timeout"]:
        return "wall deadline"
    if receipt["status"] == "completed":
        return "completed"
    with gzip.open(archive / "stdout.jsonl.gz", "rt") as stream:
        lines = [line for line in stream if line.strip()]
    if not lines:
        return "no CLI terminal output"
    terminal = json.loads(lines[-1])
    first = str(terminal.get("output", "")).splitlines()
    reason = first[0] if first else "no terminal reason"
    if reason.startswith("Output acceptance failed"):
        return "output acceptance failed"
    return reason[:180]


def diagnostic_arguments(name, args):
    if not isinstance(args, dict):
        return {}
    if name == "file_search":
        return {k: args[k] for k in ("query", "regex", "paths", "directory", "offset") if k in args}
    if name != "file_patch":
        return {}
    result = {k: args[k] for k in ("path", "revision") if k in args}
    if isinstance(args.get("edits"), list):
        result["edits"] = []
        for edit in args["edits"]:
            part = {}
            if isinstance(edit, dict):
                part.update({k: edit[k] for k in ("startLine", "endLine") if k in edit})
                if isinstance(edit.get("oldText"), str):
                    part["anchor_sha256"] = hashlib.sha256(edit["oldText"].encode()).hexdigest()
            result["edits"].append(part)
    return result


def read_journal(archive):
    # SQLite can leave the latest transactions in its WAL on a hard CLI timeout.
    with tempfile.TemporaryDirectory() as temp:
        db_path = Path(temp) / "record.sqlite"
        db_path.write_bytes(gzip.decompress((archive / "ledger.sqlite.gz").read_bytes()))
        wal = archive / "ledger.sqlite-wal.gz"
        if wal.exists():
            db_path.with_name(db_path.name + "-wal").write_bytes(gzip.decompress(wal.read_bytes()))
        with closing(sqlite3.connect(db_path)) as db:
            turns = []
            for key, value in db.execute("select key,value from checkpoints where key like 'model/%' order by key"):
                _, task, turn = key.split("/")
                actions = []
                for call in json.loads(value).get("reply", {}).get("calls", []):
                    try:
                        args = json.loads(call["arguments"])
                    except (TypeError, ValueError):
                        args = {}
                    actions.append([call["name"], call["id"], diagnostic_arguments(call["name"], args)])
                turns.append([task, int(turn), actions])
            events = []
            for task, event, payload in db.execute("select task_id,type,data from events order by sequence"):
                data = json.loads(payload)
                if event == "task.started":
                    events.append([task, event, {}])
                elif event == "task.progress_hint" and data.get("reason") == "repeated-empty-search":
                    events.append([task, event, {"reason": data["reason"], "operationId": data["operationId"]}])
                elif event in ("tool.completed", "tool.rejected", "tool.failed", "tool.unknown") and data.get("name") in ("file_search", "file_patch"):
                    detail = {k: data[k] for k in ("name", "callId", "operationId") if k in data}
                    diag = data.get("diagnostic") or {}
                    if diag.get("reason") == "match-count":
                        detail["diagnostic"] = {k: diag[k] for k in ("reason", "matchCount", "editIndex") if k in diag}
                        detail["diagnostic"]["candidateRanges"] = [
                            {k: item[k] for k in ("startLine", "endLine")} for item in diag.get("candidateRanges", [])
                        ]
                    events.append([task, event, detail])
    return {"turns": turns, "events": events}


def journal_evidence(journal):
    calls = {}
    replies = {}
    for task, turn, actions in journal["turns"]:
        replies[(task, turn)] = [(name, args) for name, _, args in actions]
        for _, call_id, args in actions:
            calls[(task, call_id)] = (turn, args)
    result = []
    pending = {}
    roles = {}
    searches = {}
    hints = []
    for task, event, data in journal["events"]:
        if event == "task.started":
            roles.setdefault(task, "parent" if not roles else f"assistant-{len(roles)}")
        if event == "task.progress_hint":
            if data.get("reason") != "repeated-empty-search":
                continue
            turn, args = searches[(task, data["operationId"])]
            next_turn = min((step for owner, step in replies if owner == task and step > turn), default=None)
            actions = replies.get((task, next_turn), [])
            hints.append({"role": roles[task], "turn": turn, "query": args["query"], "next_saved_turn": next_turn,
                          "next_actions": [name for name, _ in actions],
                          "same_search_next": any(name == "file_search" and a.get("offset", 0) == 0
                                                  and search_key(a) == search_key(args) for name, a in actions)})
        if event not in ("tool.completed", "tool.rejected", "tool.failed", "tool.unknown"):
            continue
        if event == "tool.completed" and data["name"] == "file_search":
            searches[(task, data["operationId"])] = calls.get((task, data["callId"]), (None, {}))
        if data["name"] != "file_patch":
            continue
        turn, args = calls.get((task, data["callId"]), (None, {}))
        edits = args.get("edits")
        if not isinstance(edits, list) or not isinstance(args.get("path"), str) or not isinstance(args.get("revision"), str):
            continue
        for edit in edits:
            if not isinstance(edit.get("anchor_sha256"), str):
                continue
            key = (task, args.get("path"), args.get("revision"), edit["anchor_sha256"])
            # A sibling call emitted in the same model response cannot have seen the rejection.
            for prior in pending.get(key, []):
                if prior["next_same_anchor"] is None and turn is not None and turn > prior["turn"]:
                    bounds = [edit.get("startLine"), edit.get("endLine")]
                    prior["next_same_anchor"] = {"turn": turn, "range": bounds, "outcome": event,
                                                 "used_offered_range": bounds in prior["offered_ranges"]}
        diag = data.get("diagnostic") or {}
        index = diag.get("editIndex")
        if (event != "tool.rejected" or diag.get("reason") != "match-count" or diag.get("matchCount", 0) < 2
                or not isinstance(index, int) or not 0 <= index < len(edits) or not isinstance(edits[index], dict)):
            continue
        anchor = edits[index].get("anchor_sha256")
        if not isinstance(anchor, str):
            continue
        item = {"role": roles.get(task), "turn": turn, "path": args.get("path"), "edit_index": index,
                "matches": diag["matchCount"], "offered_ranges": [
                    [v["startLine"], v["endLine"]] for v in diag.get("candidateRanges", [])
                ], "next_same_anchor": None}
        pending.setdefault((task, args["path"], args["revision"], anchor), []).append(item)
        result.append(item)
    return result, hints


def summarize(out, raw):
    trials = {}
    totals = {}
    evidence_path = out / "diagnostic-events.jsonl.gz"
    journals = {}
    if raw is None:
        with gzip.open(evidence_path, "rt", encoding="utf-8") as stream:
            for line in stream:
                journal = json.loads(line)
                key = journal["trial"]
                if key in journals:
                    raise ValueError(f"Duplicate journal for {key}")
                journals[key] = journal
    for path in sorted((out / "runs").rglob("*.json")):
        receipt = json.loads(path.read_text())
        key = receipt["trial"]
        if raw is not None:
            archive = raw / key
            journals[key] = {"trial": key, "stop": root_stop(receipt, archive), **read_journal(archive)}
        journal = journals[key]
        searches = repeat_searches(receipt["tools"])
        stop = journal["stop"]
        evidence, hints = journal_evidence(journal)
        assert len(hints) == sum(n.get("reason") == "repeated-empty-search" for n in receipt["notes"])
        reports = sum(t["name"] == "task_result" and t["outcome"] == "tool.completed" for t in receipt["tools"])
        trials[key] = {"repeat_searches": searches, "hint_followups": hints, "ambiguous_edits": evidence,
                       "completed_report_reads": reports, "stop": stop}
        group = "/".join((receipt["stage"], receipt["mode"], receipt["arm"]))
        counts = totals.setdefault(group, {"events": Counter(), "stops": Counter()})
        counts["stops"][stop] += 1
        counts["events"].update({"trials": 1, "repeat_empty_later_turn": searches["later_turn"],
                                 "repeat_empty_same_turn": searches["same_turn"], "ambiguous_edits": len(evidence),
                                 "search_hints": len(hints),
                                 "hint_with_next_reply": sum(h["next_saved_turn"] is not None for h in hints),
                                 "same_search_in_next_reply": sum(h["same_search_next"] for h in hints),
                                 "range_offers": sum(bool(e["offered_ranges"]) for e in evidence),
                                 "followed_offers": sum(bool((e["next_same_anchor"] or {}).get("used_offered_range")) for e in evidence),
                                 "completed_report_reads": reports})
    if set(journals) != set(trials):
        raise ValueError("Journal and receipt trial sets differ")
    if raw is not None:
        lines = "".join(json.dumps(row, separators=(",", ":")) + "\n" for row in journals.values())
        evidence_path.write_bytes(gzip.compress(lines.encode(), mtime=0))
    return {"groups": totals, "trials": trials}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw", type=Path, help="Export diagnostic events from the original compressed journals and stdout")
    parser.add_argument("--output", type=Path, default=HERE)
    opts = parser.parse_args()
    result = summarize(opts.output, opts.raw)
    (opts.output / "diagnostics.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
