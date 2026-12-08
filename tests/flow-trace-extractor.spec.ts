import {expect,it} from 'vitest'
import {normalizeTrialTrace,classifyShellCommand,registerTraceProvider,extractTrialTrace} from '../src/flow-trace-extractor.ts'
const shell={name:'superagent_shell',args:{command:'python3 -c "import csv; print(sum(int(r[0]) for r in csv.reader(data)))"'},result:12,success:true}
const trace={accepted:true,inputs:{file:'trial.csv'},outputs:12,events:[
  ...Array.from({length:3},()=>({...shell,success:false})),{...shell,name:'chat_opening'},shell,
  {name:'send',args:{total:12},result:{sent:true},success:true},
]}
it('normalizes equivalent sources and prunes superseded failures',async()=>{
  const expected=normalizeTrialTrace(trace)
  expect(expected.steps).toHaveLength(2)
  expect(expected.steps[0]?.transpilableToQuickJS).toBe(true)
  const host={}
  const remove=registerTraceProvider(host,{canExtract:s=>s.kind==='session',extract:async()=>trace})
  try{expect(await extractTrialTrace(host,{kind:'session',id:'s'})).toEqual(expected)}finally{remove()}
})
it('classifies external commands and browser operations conservatively',()=>{
  expect(classifyShellCommand('git push')).toBe('external')
  expect(classifyShellCommand('python3 -c "import subprocess; subprocess.run(args)"')).toBe('external')
  expect(normalizeTrialTrace({...trace,events:[{...shell,name:'superagent_browser'}]}).steps[0]?.highRiskCandidate).toBe(true)
})
it('rejects unaccepted trials',()=>expect(()=>normalizeTrialTrace({...trace,accepted:false})).toThrow(/accepted/i))
