import {appendFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {z} from 'zod'
import {randomUUID} from 'node:crypto'
import {readFlowDocument} from './flow-contract.ts'
import {compileFlowDocument} from './flow-compiler.ts'

export async function workflowCommand(argv:string[]){
  const [action,target]=argv
  const flag=(name:string)=>{const i=argv.indexOf('--'+name);return i<0?undefined:argv[i+1]}
  if(action==='benchmark'){
    const file=flag('config'),out=flag('out')
    if(!file||!out)throw Error('workflow benchmark --config <matrix.json> --repeats 3 --out <report.json>')
    if(!out.endsWith('.json'))throw Error('Report path must end in .json')
    const config=z.strictObject({runtimeConfig:z.string(),models:z.array(z.strictObject({
      id:z.string().min(1),tier:z.enum(['strong','light']),backend:z.string().min(1),model:z.string().min(1)
    })).min(1)}).parse(JSON.parse(readFileSync(file,'utf8')))
    const {loadConfig}=await import('./config.ts'),{runBenchmark,benchmarkMarkdown}=await import('./flow-benchmark.ts')
    const {runtimeBenchmarkDriver}=await import('./flow-benchmark-runtime.ts')
    const base=loadConfig(resolve(dirname(file),config.runtimeConfig))
    if(new Set(config.models.map(m=>m.id)).size!==config.models.length)throw Error('Model IDs must be unique')
    for(const m of config.models)if(!base.backends[m.backend]&&m.backend!=='codex')throw Error('Unknown benchmark backend '+m.backend)
    const suite=JSON.parse(readFileSync(new URL('../tests/benchmarks/suite-v1.json',import.meta.url),'utf8'))
    mkdirSync(dirname(out),{recursive:true})
    const progress=out.slice(0,-5)+'.jsonl'
    writeFileSync(progress,'')
    const report=await runBenchmark(suite,config.models,Number(flag('repeats')??3),runtimeBenchmarkDriver(base),
      event=>appendFileSync(progress,JSON.stringify(event)+'\n'))
    writeFileSync(out,JSON.stringify(report,null,2))
    const markdown=out.slice(0,-5)+'.md'
    writeFileSync(markdown,benchmarkMarkdown(report))
    return {json:out,markdown,attempts:report.trials.length,passed:report.trials.filter(t=>t.passed).length}
  }
  if(action==='validate'){
    if(!target)throw Error('workflow validate <file.roppo-workflow.json>')
    const result=await compileFlowDocument(readFlowDocument(readFileSync(target,'utf8')))
    if(!result.ok)process.exitCode=1
    return result
  }
  const url=new URL(flag('host')??'http://127.0.0.1:8787'),tokenFile=flag('token-file')
  if(!tokenFile)throw Error('Provide --token-file and --host for the running Roppo instance')
  if(url.protocol!=='https:' && !(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error('Use HTTPS or a loopback host')
  const headers={authorization:'Bearer '+readFileSync(tokenFile,'utf8').trim(),'content-type':'application/json'}
  const requestId=flag('request-id')??randomUUID()
  let path='',body:unknown
  const file=(name:string|undefined)=>{if(!name)throw Error('File path required');return readFileSync(name,'utf8')}
  const flow=encodeURIComponent(target??'')
  switch(action){
    case 'list':break
    case 'import':path='/import';body={raw:file(target),requestId};break
    case 'export':path='/'+flow+'/export';break
    case 'inspect':path='/'+flow;break
    case 'bind':path='/'+flow+'/bind';body={requestId,scopeId:flag('scope'),bindings:JSON.parse(file(flag('bindings')))};break
    case 'run':path='/'+flow+'/run';body={inputs:JSON.parse(flag('input-json')??'{}')};break
    case 'dry-run':path='/'+flow+'/dry-run';body={sampleId:flag('sample')};break
    case 'approve':case 'decline':path='/approvals/'+flow+'/decide';body={approve:action==='approve'};break
    case 'resume':path='/runs/'+flow+'/resume';body={};break
    case 'build':case 'distill':{
      if(!target)throw Error('Provide a natural language description')
      path='/distill';body={source:flag('goal')?{kind:'router-goal',id:flag('goal')}:undefined,nlDescription:target,backendId:flag('backend'),model:flag('model')};break
    }
    default:throw Error('Unknown workflow command')
  }
  const response=await fetch(new URL('/api/flows'+path,url),{method:body===undefined?'GET':'POST',headers,
    redirect:'error',body:body===undefined?undefined:JSON.stringify(body)})
  const value=await response.json()
  if(!response.ok)throw Error(JSON.stringify(value))
  return value
}
