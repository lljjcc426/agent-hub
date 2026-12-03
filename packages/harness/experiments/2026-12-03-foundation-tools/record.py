"""Export measurements, tool outcomes and final submissions from the immutable repair trials."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3

CASES = ('pallets__flask-5014', 'pytest-dev__pytest-10081', 'tree-building-team')
def digest(data):
    return hashlib.sha256(data).hexdigest()
def clean(value):
    return re.sub(r'/(?:Users/[^ "\n]+|(?:private/)?var/folders/[^ "\n]+|(?:private/)?tmp/roppo-[^ "\n]+)', '<local-path>', value)
def run(folder, arm, revision, output):
    for case in CASES:
        src = folder / 'after' / case
        result = json.loads((src / 'result.json').read_text())
        db = sqlite3.connect('file:' + str(src / 'ledger.sqlite') + '?mode=ro', uri=True)
        rows = [(task, event, json.loads(data)) for task, event, data in db.execute(
            'select task_id,type,data from events order by sequence')]
        roles = {task: ('parent' if not n else 'assistant-' + str(n))
                 for n, task in enumerate(task for task, kind, data in rows if kind == 'task.started')}
        activity = {}
        calls = []
        for task, name in roles.items():
            events = [(kind,data) for owner,kind,data in rows if owner == task]
            usages = [data['usage'] for kind,data in events if kind == 'model.completed' and data.get('usage')]
            activity[name] = dict(requests=sum(k=='model.started' for k,d in events), coverage=len(usages),
                                  known_input=sum(u['inputTokens'] for u in usages),known_output=sum(u['outputTokens'] for u in usages),
                                  known_cached_input=sum(u.get('cachedInputTokens',0) for u in usages),
                                  failure=[clean(d['error'])[:300] for k,d in events if k=='task.failed' and 'error' in d])
        arguments = {}
        for key,value in db.execute("select key,value from checkpoints where key like 'model/%'"):
            for call in json.loads(value).get('reply',{}).get('calls',[]):
                try: args = json.loads(call['arguments'])
                except (ValueError,TypeError): args = {}
                arguments[(key.split('/')[1],call['id'])] = args
        for owner,kind,data in rows:
            if kind not in ('tool.completed','tool.failed','tool.rejected','tool.unknown'): continue
            args = arguments.get((owner,data['callId']),{})
            retained = {k:v for k,v in args.items() if k in ('path','paths','directory','glob','query','regex',
                        'startLine','lineCount','offset','limit','contextLines')}
            if isinstance(args.get('edits'),list):
                retained['edits']=[{k:(digest(str(v).encode()) if k in ('oldText','newText') else v) for k,v in edit.items()
                                   if k in ('oldText','newText','startLine','endLine')} for edit in args['edits'] if isinstance(edit,dict)]
            if isinstance(args.get('tasks'),list): retained['roles']=[v.get('role') for v in args['tasks'] if isinstance(v,dict)]
            item=dict(role=roles[owner],name=data['name'],outcome=kind,arguments=retained)
            if 'error' in data: item['error']=clean(data['error'])[:260]
            if data.get('output'):
                item['output_sha256']=digest(data['output'].encode())
                if data['name']=='file_search':
                    try:
                        page=json.loads(data['output'])
                        if 'matches' in page:
                            item['hit_count']=sum(len(m.get('hits',[m])) for m in page['matches'])
                    except (ValueError,TypeError): pass
            calls.append(item)
        db.close()
        requests=[{k:v for k,v in req.items() if k in ('http_status','tokens','cached_input_tokens','elapsed_s','request_bytes')}
                  for req in result['requests']]
        known=[req for req in requests if req.get('tokens') is not None]
        inputs=sum(req['tokens'][0] for req in known)
        outputs=sum(req['tokens'][1] for req in known)
        cached=sum(req['cached_input_tokens'] for req in known)
        assert [inputs,outputs]==result['reported_tokens'] and len(known)==result['usage_coverage']
        complete=len(known)==result['model_requests']
        rel='tree_building.py' if result['team'] else 'candidate.patch'
        artifact=(src/rel).read_bytes()
        verdict = {'passed':result['official'],'log':clean(result['judge'])} if result['team'] else json.loads(
            (folder/'scores'/case/(arm+'.json')).read_text())
        totals=dict(requests=result['model_requests'],coverage=len(known),known_input=inputs,known_output=outputs,
                    known_cached_input=cached,known_total=inputs+outputs,known_uncached_total=inputs+outputs-cached,
                    total=inputs+outputs if complete else None,uncached_total=inputs+outputs-cached if complete else None)
        record=dict(case=case, revision=revision,arm=arm,model='qwen3-8b',prompt_sha256=result['prompt_sha256'],
                    cleared_slots=result['cleared_slots'],exitcode=result['exitcode'],timeout=result['timeout'],seconds=result['wall_s'],
                    changed=result['changed'],submission_sha256=digest(artifact),submission_bytes=len(artifact),verdict=verdict,
                    usage=totals,roles=activity,requests=requests,tool_calls=calls)
        dest=output/arm
        dest.mkdir(parents=True,exist_ok=True)
        (dest/(case+'.json')).write_text(json.dumps(record,indent=2,ensure_ascii=False)+'\n')
        if result['changed']: (dest/(case+('.py' if result['team'] else '.patch'))).write_bytes(artifact)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',type=Path); parser.add_argument('arm',choices=('before','pilot','after','integrated','delivery'))
    parser.add_argument('revision');parser.add_argument('output',type=Path)
    run(**vars(parser.parse_args()))
