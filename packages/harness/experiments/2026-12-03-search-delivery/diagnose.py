"""Derive search repetitions, edit retries and terminal states after model execution."""
import argparse
import gzip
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


def journal_evidence(archive):
    # SQLite can leave the latest transactions in its WAL on a hard CLI timeout.
    with tempfile.TemporaryDirectory() as temp:
        db_path = Path(temp) / "record.sqlite"
        db_path.write_bytes(gzip.decompress((archive / "ledger.sqlite.gz").read_bytes()))
        wal = archive / "ledger.sqlite-wal.gz"
        if wal.exists():
            db_path.with_name(db_path.name + "-wal").write_bytes(gzip.decompress(wal.read_bytes()))
        with closing(sqlite3.connect(db_path)) as db:
            calls = {}
            replies = {}
            for key, value in db.execute("select key,value from checkpoints where key like 'model/%'"):
                _, task, turn = key.split("/")
                actions = replies[(task, int(turn))] = []
                for call in json.loads(value).get("reply", {}).get("calls", []):
                    try:
                        args = json.loads(call["arguments"])
                    except (TypeError, ValueError):
                        args = {}
                    if isinstance(args, dict):
                        calls[(task, call["id"])] = (int(turn), args)
                    actions.append((call["name"], args if isinstance(args, dict) else {}))
            events = list(db.execute("select task_id,type,data from events order by sequence"))

    result = []
    pending = {}
    roles = {}
    searches = {}
    hints = []
    for task, event, payload in events:
        if event == "task.started":
            roles.setdefault(task, "parent" if not roles else f"assistant-{len(roles)}")
        if event == "task.progress_hint":
            data = json.loads(payload)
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
        data = json.loads(payload)
        if event == "tool.completed" and data["name"] == "file_search":
            searches[(task, data["operationId"])] = calls.get((task, data["callId"]), (None, {}))
        if data["name"] != "file_patch":
            continue
        turn, args = calls.get((task, data["callId"]), (None, {}))
        edits = args.get("edits")
        if not isinstance(edits, list) or not isinstance(args.get("path"), str) or not isinstance(args.get("revision"), str):
            continue
        for edit in edits:
            if not isinstance(edit, dict) or not isinstance(edit.get("oldText"), str):
                continue
            key = (task, args.get("path"), args.get("revision"), edit["oldText"])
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
        anchor = edits[index].get("oldText")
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
    for path in sorted((out / "runs").rglob("*.json")):
        receipt = json.loads(path.read_text())
        key = receipt["trial"]
        archive = raw / key
        searches = repeat_searches(receipt["tools"])
        stop = root_stop(receipt, archive)
        evidence, hints = journal_evidence(archive)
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
    return {"groups": totals, "trials": trials}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw", required=True, type=Path, help="Retained per-trial compressed journals and stdout")
    parser.add_argument("--output", type=Path, default=HERE)
    opts = parser.parse_args()
    result = summarize(opts.output, opts.raw)
    (opts.output / "diagnostics.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
