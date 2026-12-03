"""Execute official regression scripts once per unique patch-free submitted base tree."""
import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path
import subprocess

from swebench.harness.grading import get_eval_report
from swebench.harness.test_spec.test_spec import TestSpec
from run import STAGES

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--state",type=Path,required=True)
    p.add_argument("--docker-host",required=True)
    a=p.parse_args()
    assert version("swebench")=="3.0.10"
    rows=json.loads((a.state/"instances.json").read_text())
    images=json.loads((a.state/"images.json").read_text())
    for row in rows:
        case=row["instance_id"]
        ids=[stage+"/"+arm for stage,cases in STAGES.items() if case in cases for arm in ("before","after")
             if (a.state/("stage"+stage)/case/arm/"candidate.patch").read_bytes()==b""]
        if not ids: continue
        output=a.state/"unchanged-trees"/case
        output.mkdir(parents=True,exist_ok=True)
        scripts=[]
        for control in ("reference","starter"):
            scripts.append(next((a.state/"scored"/case).glob("logs/run_evaluation/qwen-local-"+control+"/"+control+"/*/eval.sh")))
        assert scripts[0].read_bytes()==scripts[1].read_bytes()
        image=images[case]["digest"]
        base=row["base_commit"]
        command=["docker","--host",a.docker_host,"run","--rm","--platform","linux/amd64","--network","none","-v",
                 str(scripts[0].resolve())+":/eval.sh:ro","--entrypoint","/bin/bash",image,"-c",
                 'set -eu; cd /testbed; git reset --hard -q "$1"; test "$(git rev-parse HEAD)" = "$1"; git diff --quiet "$1"; exec /bin/bash /eval.sh',
                 "unchanged-submission",base]
        log=output/"output.log"
        with log.open("wb") as stream:
            code=subprocess.run(command,stdout=stream,stderr=subprocess.STDOUT,timeout=180).returncode
        spec=TestSpec(instance_id=case,repo=row["repo"],version=row["version"],repo_script_list=[],env_script_list=[],
                      eval_script_list=[],arch="x86_64",FAIL_TO_PASS=json.loads(row["FAIL_TO_PASS"]),
                      PASS_TO_PASS=json.loads(row["PASS_TO_PASS"]),language="py",docker_specs={},namespace="swebench")
        verdict=get_eval_report(spec,{"instance_id":case,"model_patch":"","model_name_or_path":"exact-submission"},str(log),True)[case]
        tests=verdict["tests_status"]
        assert all(sum(map(len,tests[k].values()))==len(json.loads(row[k])) for k in ("FAIL_TO_PASS","PASS_TO_PASS"))
        assert not verdict["resolved"] and tests["FAIL_TO_PASS"]["failure"]
        report=dict(arms=ids,base=base,image=image,resolved=verdict["resolved"],tests_status=tests,script_exit=code,
                    script_sha256=hashlib.sha256(scripts[0].read_bytes()).hexdigest(),output_sha256=hashlib.sha256(log.read_bytes()).hexdigest())
        (output/"report.json").write_text(json.dumps(report,indent=2)+"\n")
        print(case,ids,"F2P",len(tests["FAIL_TO_PASS"]["success"]),"P2P",len(tests["PASS_TO_PASS"]["success"]),flush=True)

if __name__=="__main__":
    main()
