"""Extract the five archived Qwen edit attempts and replay each explicit candidate on a disposable string."""
import argparse
import ast
import hashlib
import json
import sqlite3
import subprocess
from pathlib import Path

NODE = r"""
import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'
const {planTextReplacements,applyTextReplacements} = await import(pathToFileURL(process.argv[1]).href)
const {source, args} = JSON.parse(readFileSync(0,'utf8'))
try { planTextReplacements(source,args.edits,args.revision); throw Error('Expected ambiguous edit') }
catch (e) {
  if (e.details?.matchCount !== 2) throw e
  const {editIndex,candidateRanges} = e.details
  console.log(JSON.stringify(candidateRanges.map(range => {
    const edits = args.edits.map((edit,i) => i===editIndex ? {...edit,...range} : edit)
    try { return {range, source: applyTextReplacements(source,planTextReplacements(source,edits,args.revision))} }
    catch (err) { return {range,rejection:err.details?.reason ?? err.message} }
  })))
}
"""
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--ledger",type=Path,required=True);p.add_argument("--source",type=Path,required=True)
    p.add_argument("--sdk",type=Path,required=True);p.add_argument("--out",type=Path,required=True)
    a=p.parse_args()
    db=sqlite3.connect(a.ledger.resolve().as_uri()+"?mode=ro",uri=True)
    text=a.source.read_text()
    statements={}
    for key,data in db.execute("select key,value from checkpoints where key like 'model/%'"):
        _,task,turn=key.split("/")
        for call in json.loads(data).get("reply",{}).get("calls",[]):
            if call["name"]=="file_patch":
                statements[(task,call["id"])]=(int(turn),json.loads(call["arguments"]))
    attempts=[]
    for task,data in db.execute("select task_id,data from events where type='tool.rejected' order by sequence"):
        event=json.loads(data)
        if event["name"]!="file_patch":continue
        turn,args=statements[task,event["callId"]]
        diag=event["diagnostic"]
        raw=subprocess.check_output(["node","--input-type=module","-e",NODE,str(a.sdk.resolve())],
                input=json.dumps({"source":text,"args":args}),text=True)
        alternatives=[]
        for variant in json.loads(raw):
            if "source" in variant:
                candidate=variant.pop("source")
                variant["source_sha256"]=hashlib.sha256(candidate.encode()).hexdigest()
                try: ast.parse(candidate); variant["python_syntax"]="valid"
                except SyntaxError as e: variant.update(python_syntax="invalid",syntax_error=e.msg,syntax_error_line=e.lineno)
            alternatives.append(variant)
        attempts.append({"turn":turn,"path":args["path"],"revision":args["revision"],"edits":args["edits"],
                  "rejected_index":diag["editIndex"],"match_count":diag["matchCount"],"reason":diag["reason"],
                  "focus_lines":[e["focusLine"] for e in diag["excerpts"]],"alternatives":alternatives})
    db.close()
    if len(attempts)!=5:raise ValueError("Unexpected archived rejection count")
    a.out.write_text(json.dumps({"submitted_source_sha256":hashlib.sha256(text.encode()).hexdigest(),
         "note":"Historical run. The alternative ranges are diagnostic replays, not autonomous completions.",
         "attempts":attempts},indent=2)+"\n")
if __name__=="__main__": main()
