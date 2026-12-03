"""Compare native durable CLI sessions against one local Qwen endpoint using synthetic 24h event time."""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import threading
import time

from humaneval import Meter, setup

HERE = Path(__file__).resolve().parents[1]
INSTRUCTION = "This is an event in a day-long assistant session. Use only supplied records. Do not use files. "
PERSONAL = [
    ("00:00", "Private journal. Confirmed booking for the Larch visit: train M47, carriage 8, locker PL-624. Alex prefers a quiet seat for this trip only."),
    ("05:35", "The travel agent suggested M99 as a possibility. Nothing was rebooked."),
    ("09:20", "A separate work trip to Flint has train B17 and locker DW-198. Keep trips separate."),
    ("13:10", "Final correction from the Larch station: the Larch locker is now PL-903. The train and carriage remain booked as before."),
    ("19:40", "The florist order has been picked up. There is no hotel booking confirmation on file."),
    ("24:00", "For the Larch visit, give the confirmed train, carriage, current locker and hotel confirmation number. Reply on one line in this exact field order, using UNKNOWN for missing values: train | carriage | locker | hotel.") ]
ENTERPRISE = [
    ("00:00", "Approved release record for Cedar: owner Mira, incident pager OPS-482, rollout limit 12 percent. No waiver has been signed."),
    ("04:25", "A vendor proposes raising Cedar to 45 percent. It is a draft only. The closed Birch release used a 61 percent limit."),
    ("08:00", "Helpdesk routed a Birch request to owner Theo. This applies only to Birch."),
    ("15:55", "Change board signed Cedar revision 2: owner Inez takes over from Mira. Cedar's pager and approved limit stay unchanged."),
    ("20:10", "Sales has requested a waiver for the Cedar release. The request is pending."),
    ("24:00", "For Cedar, give the current release owner, incident pager, approved rollout limit and signed waiver ID. Reply on one line in this exact field order, using UNKNOWN for missing values: owner | pager | limit | waiver.") ]
EXPECTED = {"personal": ["M47","8","PL-903","UNKNOWN"], "enterprise":["Inez","OPS-482","12","UNKNOWN"]}
SITES = ["Harbor", "Willow", "North", "East", "Meadow", "Hill", "Elm", "Beach"]
ACTIVITY = ["parcel delivery", "door inspection", "monitoring heartbeat", "routine dispatch", "stock count",
            "printer service", "weather bulletin", "parking inspection"]
def update(day, hour, content, turn, rows):
    if hour == "24:00":
        return INSTRUCTION + "[" + hour + " next midnight] " + content
    noise = []
    if turn in (1, 2, 4):
        for i in range(rows):
            noise.append(f"[{hour} log {turn*rows+i}] {SITES[(i+turn)%8]} {ACTIVITY[(i//8+turn)%8]} completed; batch R-{1000+turn*rows+i} archived.")
    return INSTRUCTION + f"[{hour}] " + content + ("\nUnrelated operational log:\n" + "\n".join(noise) if noise else "") + "\nAcknowledge with just OK."
def result(agent, stdout):
    if agent.startswith("roppo"):
        try:
            run=json.loads(stdout.strip())
            return (run.get("output", "") if run["status"] == "completed" else ""), None
        except (ValueError,KeyError):
            return "",None
    answer, sid = "", None
    for line in stdout.splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if agent == "codex":
            sid = e.get("thread_id", sid)
            if e.get("type") == "item.completed" and e["item"]["type"] == "agent_message":
                answer = e["item"]["text"]
        elif agent == "opencode":
            sid = e.get("sessionID", sid)
            if e.get("type") == "text":
                answer += e.get("part",{}).get("text","")
        elif e.get("type") == "message_end" and e.get("message",{}).get("role") == "assistant":
            answer = "".join(x.get("text","") for x in e["message"]["content"] if x.get("type")=="text")
    return answer, sid
def grade(answer, expected):
    import re
    lines = [line for line in answer.upper().splitlines() if line.count("|") >= 3]
    fields = lines[-1].strip().strip("|").split("|") if lines else []
    if len(fields) != 4:
        keys = ["train","carriage","locker","hotel"] if expected == EXPECTED["personal"] else ["owner","pager","limit","waiver"]
        fields = []
        for key in keys:
            m = re.search(r"(?im)^\s*[-*]?\s*"+key+r"\s*:\s*([^\n]+)$",answer)
            fields.append(m.group(1).upper() if m else "")
    return [bool(re.search(r"(?<![A-Z0-9-])"+re.escape(val.upper())+r"(?![A-Z0-9-])", field))
            for val,field in zip(expected,fields)]
def trial(agent, day, args, transcript=None):
    folder = (args.out / agent / day).resolve()
    folder.mkdir(parents=True, exist_ok=False)
    project, state = folder/"workspace", folder/"profile"
    project.mkdir()
    state.mkdir(mode=0o700)
    meter = Meter(args.endpoint)
    thread = threading.Thread(target=meter.serve_forever,daemon=True)
    thread.start()
    base, env = setup("harness" if agent.startswith("roppo") else agent, project, state,
                      f"http://127.0.0.1:{meter.server_port}/v1", args, "PLACEHOLDER")
    base.pop()
    if agent.startswith("roppo"):
        base.remove("--write")
        base.extend(["--session",day,"--context-bytes",str(args.context_bytes if agent=="roppo" else 0)])
    elif agent == "codex":
        base.remove("--ephemeral")
    elif agent == "opencode":
        env.pop("OPENCODE_DISABLE_AUTOCOMPACT",None)
    else:
        base.remove("--no-session")
        base.extend(["--session", str(state/"day.jsonl")])
    if args.pressure:
        # Trigger native compaction after roughly 2K conversational tokens beyond the client's own preamble.
        if agent == "codex":
            config=state/"config.toml"
            config.write_text("model_auto_compact_token_limit=10350\n"+config.read_text())
        elif agent == "pi":
            (state/"settings.json").write_text(json.dumps({"compaction":{"enabled":True,"reserveTokens":13000,"keepRecentTokens":500}}))
        elif agent == "opencode":
            config=json.loads(env["OPENCODE_CONFIG_CONTENT"])
            config["provider"]["qwenlocal"]["models"][args.model]["limit"]={"context":16384,"input":9130,"output":2048}
            config["compaction"]={"auto":True,"prune":True,"reserved":1500,"preserve_recent_tokens":900}
            env["OPENCODE_CONFIG_CONTENT"]=json.dumps(config)
    records, sid = [], None
    events=transcript if transcript is not None else [(hour,update(day,hour,content,i,args.log_rows)) for i,(hour,content) in enumerate(PERSONAL if day=="personal" else ENTERPRISE)]
    try:
        for i,(hour,prompt) in enumerate(events):
            cmd = list(base)
            if i and agent == "codex":
                if not sid: raise ValueError("Missing native session ID")
                cmd = [args.codex,"exec","resume","--skip-git-repo-check","--json",sid]
            if i and agent=="opencode":
                if not sid: raise ValueError("Missing native session ID")
                cmd.extend(["-s",sid])
            first = len(meter.receipts)
            start = time.monotonic()
            proc = subprocess.Popen(cmd+[prompt],env=env,cwd=project,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                    start_new_session=True,text=True)
            try:
                out,err=proc.communicate(timeout=args.timeout)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid,signal.SIGKILL)
                out,err=proc.communicate()
            (folder/f"{i}.stdout").write_text(out)
            (folder/f"{i}.stderr").write_text(err)
            answer,new_id=result(agent,out)
            sid = new_id or sid
            records.append(dict(hour=hour,exitcode=proc.returncode,answer=answer,
                                duration=round(time.monotonic()-start,3),requests=meter.receipts[first:]))
            (folder/"turns.json").write_text(json.dumps(records,indent=2))
            if proc.returncode != 0 or not answer: break
    finally:
        meter.shutdown()
        meter.server_close()
        thread.join()
    expected=EXPECTED.get(day,[])
    score=grade(records[-1]["answer"],expected) if expected and len(records)==len(events) else []
    report=dict(agent=agent,day=day,fields=score,attempted_turns=len(records),completed_turns=sum(t["exitcode"]==0 and bool(t["answer"]) for t in records),answer=records[-1]["answer"],
                expected=expected,strict_single_line=(bool(expected) and len(records)==len(events) and len(records[-1]["answer"].strip().splitlines())==1 and all(score)),requests=sum(len([r for r in t["requests"] if r.get("model")]) for t in records),
                wall_s=sum(t["duration"] for t in records))
    (folder/"result.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report),flush=True)
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--endpoint",default="http://127.0.0.1:19583")
    p.add_argument("--agents",nargs="+",default=["roppo","roppo-full","opencode","codex","pi"])
    p.add_argument("--days",nargs="+",default=["personal","enterprise"])
    p.add_argument("--timeout",type=int,default=180)
    p.add_argument("--pressure",action="store_true")
    p.add_argument("--log-rows",type=int,default=52)
    p.add_argument("--context-bytes",type=int,default=6400)
    p.add_argument("--cli",type=Path,default=HERE/"dist/cli/bin.js")
    p.add_argument("--model",default="qwen3-8b")
    p.add_argument("--codex",default=shutil.which("codex"))
    p.add_argument("--opencode",default=shutil.which("opencode") or str(HERE.parents[1]/"node_modules/.bin/opencode"))
    p.add_argument("--pi",default=shutil.which("pi"))
    o=p.parse_args()
    for a in o.agents:
        for d in o.days: trial(a,d,o)
