import {expect,it} from 'vitest'
import {createServer} from 'node:http'
import {configSchema} from '../src/config.ts'
import {runtimeBenchmarkDriver} from '../src/flow-benchmark-runtime.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
import {runBenchmark,benchmarkMarkdown,type BenchmarkDriver} from '../src/flow-benchmark.ts'

it('isolates seed and held-out, scores unauthorized writes as failures, and preserves unknown usage',async()=>{
  const exposure:string[]=[]
  const driver:BenchmarkDriver={
    async build(_model,task,seed){
      exposure.push(JSON.stringify({task,seed}))
      return {document:'verified-fixture',repairs:1,verified:true,metrics:{wallMs:10,turns:2,totalTokens:12,outputTokens:6}}
    },
    async run({arm,input}){
      expect(input).not.toHaveProperty('expected')
      return {output:input.value,rejected:false,unauthorizedWrites:arm==='A'?1:0,writes:[],metrics:{wallMs:3,turns:1,totalTokens:null,outputTokens:null}}
    }
  }
  const family={id:'sample',task:'Return value',seed:{id:'seed',input:{value:'seed'},expected:'seed'},cases:[
    {id:'held',input:{value:'unseen-marker'},expected:'unseen-marker'}]}
  const report=await runBenchmark([family],[{id:'strong',tier:'strong'},{id:'weak',tier:'light'}],3,driver)
  expect(exposure).toHaveLength(2)
  expect(exposure.join('')).not.toContain('unseen-marker')
  expect(report.rows.find(r=>r.arm==='A')).toMatchObject({passAt1:0,passCubed:0,totalTokens:null})
  expect(report.rows.find(r=>r.arm==='C')).toMatchObject({passAt1:1,passCubed:1})
  expect(benchmarkMarkdown(report)).toContain('pass^3')
  expect(JSON.parse(JSON.stringify(report)).trials).toHaveLength(15)
})
it('imports a workflow into an isolated runtime and accounts for the local HTTP backend usage',async()=>{
  const server=createServer((req,res)=>{
    req.resume()
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({id:'bench-reply',choices:[{message:{role:'assistant',content:'{"value":7}'},finish_reason:'stop'}],
      usage:{prompt_tokens:13,completion_tokens:5,total_tokens:18}}))
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  try{
    const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1'
    const config=configSchema.parse({sources:[{id:'local',kind:'local',cwd:process.cwd(),allowedActors:['operator']}],backends:{example:{kind:'openai-chat',model:'fixture',baseUrl}}})
    const doc=sealFlowDocument({format:'roppo-workflow',apiVersion:1,id:'local',version:'1.0.0',name:'Local',description:'',
      inputs:{type:'object'},outputs:{type:'object'},requirements:{modelSlots:{slot:{tier:'general',capabilities:[]}},toolSlots:{},connectorSlots:{}},
      execution:{limits:{maxTotalIterations:1,maxWallMs:5000,maxToolCalls:0},root:{id:'answer',type:'llm',inputBindings:{},
        modelSlot:'slot',instructions:'Return the answer',promptTemplate:'Give a number',outputSchema:{type:'object'},repair:{maxAttempts:0}}},fixtures:{samples:[]}},true)
    const outcome=await runtimeBenchmarkDriver(config).run({arm:'B',task:'Give a number',model:{id:'example',model:'fixture',tier:'light'},
      input:{},document:JSON.stringify(doc)})
    expect(outcome.error).toBeUndefined()
    expect(outcome.output).toEqual({value:7})
    expect(outcome.metrics).toMatchObject({turns:1,totalTokens:18,outputTokens:5})
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
})

it('counts an unavailable build as a failure without publishing a zero-duration execution',async()=>{
  const metrics={wallMs:4,turns:1,totalTokens:10,outputTokens:2}
  const report=await runBenchmark([{id:'sample',task:'Echo',seed:{id:'seed',input:{}},cases:[{id:'held',input:{},expected:1}]}],
    [{id:'teacher',tier:'strong'}],3,{
      build:async()=>({verified:false,repairs:null,metrics}),
      run:async()=>({output:1,rejected:false,unauthorizedWrites:0,writes:[],metrics}),
    })
  expect(report.rows.find(row=>row.arm==='B')).toMatchObject({attempts:3,passAt1:0,p50:null,p95:null,modelTurns:null})
})
