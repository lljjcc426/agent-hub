import {expect,it,vi} from 'vitest'
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import * as XLSX from 'xlsx'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Store} from '../src/store.ts'
import {FlowEngine} from '../src/flow-engine.ts'
import {FlowPortability} from '../src/flow-portability.ts'
import {distillWorkflowFromTrial} from '../src/flow-distiller.ts'
import {registerTraceProvider} from '../src/flow-trace-extractor.ts'
import {runShadowReplay} from '../src/flow-replay.ts'
import type {ToolConnections} from '../src/tool-connections.ts'
import type {ModelRequest} from '../src/model.ts'
import {UsageLedger} from '../src/usage-ledger.ts'
import cases from './fixtures/flow-bench-b/repositories.json' with {type:'json'}

it.each([false,true])('distills managed spreadsheet trial evidence and processes unseen CSV/XLSX without shell calls (noise=%s)',async noisy=>{
  const dir=mkdtempSync(join(tmpdir(),'roppo-sheets-'))
  const store=new Store(join(dir,'seed.sqlite')),second=new Store(join(dir,'second.sqlite'))
  try{
    for(const name of ['seed.csv','held.csv'])copyFileSync(new URL('./fixtures/flow-bench-a/'+name,import.meta.url),join(dir,name))
    const book=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet([{item:'ink',amount:8.25},{item:'pens',amount:1.25}]),'Orders')
    writeFileSync(join(dir,'held.xlsx'),XLSX.write(book,{type:'buffer',bookType:'xlsx'}))
    const read=(file:string)=>{
      const workbook=XLSX.read(readFileSync(join(dir,file)))
      return {success:true,rows:XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]!]!)}
    }
    store.put('router-goal','goal',{id:'goal',state:'completed',objective:'seed.csv',taskIds:['sheet-trial']})
    store.put('tool-receipt','read',{ticketId:'sheet-trial',trialEvent:{name:'read_rows',args:{file:'seed.csv'},result:read('seed.csv'),success:true,annotations:{readOnlyHint:true}}})
    store.put('work','sum',{kind:'shell',ticketId:'sheet-trial',state:'completed',command:"jq '.rows[].amount'",result:[12,3]})
    store.put('goal-delivery','delivery',{goalId:'goal',reply:'Total: 15'})
    const calls:string[]=[]
    const toolConnections={flowTool:async(_connection:string,name:string)=>({readOnly:true,call:async(args:{file:string})=>{
      calls.push(name);if(name!=='read_rows')throw Error('unexpected tool');return read(args.file)
    }})} as unknown as ToolConnections
    let turns=0
    const model={run:async(r:ModelRequest)=>{
      turns++
      const broken=noisy&&turns===1
      if(turns>1){expect(r.input).toContain('invalid_script');expect(r.input).toContain('unassigned_reference')}
      r.onUsage?.({id:'test-'+turns,inputTokens:60,outputTokens:25})
      const candidate={id:'sum',version:'1.0.0',name:'Sum amount',description:'',inputs:{type:'object',required:['objective'],properties:{objective:{type:'string'}}},
        outputs:{type:'array',items:{type:'string'}},requirements:{modelSlots:{},connectorSlots:{},toolSlots:{files:{kind:'mcp',tools:['read_rows'],mode:'read'}}},
        execution:{limits:{maxWallMs:2000,maxTotalIterations:10,maxToolCalls:1},root:{id:'main',type:'sequence',steps:[
          {id:'read',type:'tool',toolName:'read_rows',toolSlot:'files',inputBindings:{file:{$ref:'$.inputs.objective'}},outputSchema:{type:'object',required:['rows'],properties:{rows:{type:'array'}}}},
          {id:'sum',type:'code',usesTools:[],inputBindings:{rows:{$ref:'$.steps.read.outputs.'+(broken?'missing':'rows')}},outputSchema:{type:'array'},
            source:broken?'return (':"return ['Total: '+inputs.rows.reduce((sum,row)=>sum+Number(row.amount),0)]"}
        ]}}}
      return {threadId:'test',turnId:String(turns),text:JSON.stringify(candidate)}
    }}
    const usage=new UsageLedger(store),runtime={model,store,usage,toolConnections}
    const built=await distillWorkflowFromTrial({runtime,source:{kind:'router-goal',id:'goal'},nlDescription:'Calculate total amount for the requested sheet.'})
    expect(built.report.repairRounds).toBe(noisy?1:0)
    expect(usage.summary().groups.find(g=>g.purpose==='workflow_distill')?.reportedCalls).toBe(turns)
    const bindings={modelBindings:{},toolBindings:{files:{connection:'reader'}},connectorBindings:{}}
    const replay=await runShadowReplay({runtime,document:built.draft,trace:built.trace,originalInputs:built.trace.inputs,bindings})
    expect(replay.diffs).toEqual([])
    const catalog=async()=>({tools:[{id:'reader',tools:['read_rows'],enabled:true}],models:[],connectors:[]})
    const flows=new FlowEngine(runtime),exporter=new FlowPortability({store,flows},catalog)
    await flows.saveFlow(replay.sealedDocument!)
    const imported=new FlowEngine({store:second,toolConnections}),target=new FlowPortability({flows:imported,store:second},catalog)
    await target.importFlow(exporter.exportFlow('sum'),'import')
    expect((await target.dryRunWithFixtures('sum')).output).toEqual(['Total: 15'])
    await target.bindFlow('sum',bindings,'bind')
    for(const [file,total] of [['held.csv',11.5],['held.xlsx',9.5]]){
      const run=await imported.startRun('sum',{objective:file})
      expect(run.output).toEqual(['Total: '+total])
    }
    expect(calls).toEqual(['read_rows','read_rows','read_rows'])
  }finally{store.close();second.close();rmSync(dir,{recursive:true,force:true})}
})

it.each([false,true])('exports a verified triage flow, dry runs offline and sends held-out summaries only after approval (noise=%s)',async noisy=>{
  const sent:string[]=[],seed=cases[0]!
  const result=(text:string)=>({success:true,contentItems:[{type:'inputText',text}]})
  const lookup=(repo:string)=>result(cases.find(row=>row.repo===repo)!.issue)
  const call=vi.fn(async(name:string,args:Record<string,string>)=>{
    if(name==='list_issues')return lookup(args.repo!)
    sent.push(args.issue!);return result('sent')
  })
  const toolConnections={flowTool:async(_connection:string,name:string)=>({readOnly:name==='list_issues',call:(args:Record<string,string>)=>call(name,args)})} as unknown as ToolConnections
  const packet={type:'object',required:['issue'],properties:{issue:{type:'string'}}}
  const candidate={id:'triage',version:'1.0.0',name:'Triage',description:'',inputs:{type:'object',required:['repo'],properties:{repo:{type:'string'}}},
    outputs:{type:'object'},requirements:{modelSlots:{summary:{tier:'fast',capabilities:[]}},connectorSlots:{},
    toolSlots:{github:{kind:'mcp',mode:'read',tools:['list_issues']},delivery:{kind:'connector',mode:'write',tools:['send']}}},
    execution:{limits:{maxWallMs:3000,maxTotalIterations:5,maxToolCalls:2},root:{id:'main',type:'sequence',steps:[
      {id:'issues',type:'tool',toolSlot:'github',toolName:'list_issues',inputBindings:{repo:{$ref:'$.inputs.repo'}},outputSchema:{type:'object'}},
      {id:'summarize',type:'llm',modelSlot:'summary',inputBindings:{data:{$ref:'$.steps.issues.outputs'}},instructions:'Extract the issue title',promptTemplate:'Summarize',outputSchema:packet,repair:{maxAttempts:1}},
      {id:'deliver',type:'tool',toolSlot:'delivery',toolName:'send',inputBindings:{issue:{$ref:'$.steps.summarize.outputs.issue'}},outputSchema:{type:'object'}}
    ]}}}
  let turn=0
  const model={run:vi.fn(async(r:ModelRequest)=>{
    r.onUsage?.({id:'fixture-'+(++turn),inputTokens:20,outputTokens:5})
    let value:unknown
    if(r.instructions.includes('portable structured workflow'))value=candidate
    else{
      const retry=r.input.startsWith('{"request":')
      const input=retry?JSON.parse(r.input).request:r.input
      value=noisy&&!retry?{}:{issue:JSON.parse(input.split('\n').at(-1)).data.contentItems[0].text}
    }
    return {text:noisy?'\x60\x60\x60json\n'+JSON.stringify(value)+'\n\x60\x60\x60':JSON.stringify(value),threadId:'t',turnId:'r'}
  })}
  const dir=mkdtempSync(join(tmpdir(),'roppo-transfer-'))
  const store=new Store(join(dir,'source.sqlite')),destination=new Store(join(dir,'destination.sqlite'))
  const usage=new UsageLedger(store),runtime={model,store,toolConnections,usage}
  const bindings={toolBindings:{github:{connection:'local'},delivery:{connection:'local'}},modelBindings:{summary:{backendId:'test'}},connectorBindings:{}}
  const catalog=async()=>({tools:[{id:'local',tools:['list_issues','send'],enabled:true}],models:[{id:'test',capabilities:[]}],connectors:[]})
  const remove=registerTraceProvider(runtime,{canExtract:s=>s.kind==='session',extract:async()=>({accepted:true,inputs:{repo:seed.repo},outputs:result('sent'),
    events:[{name:'list_issues',args:{repo:seed.repo},result:lookup(seed.repo),success:true,annotations:{readOnlyHint:true}},
      {name:'send',args:{issue:seed.issue},result:result('sent'),success:true}]})})
  try{
    const baseline:number[]=[]
    for(const row of cases.slice(1)){
      const id='free-'+row.repo
      usage.begin(id,'router')
      const response=await model.run({input:'Summarize\n'+JSON.stringify({data:lookup(row.repo)}),instructions:'Extract the issue title',
        cwd:dir,schema:packet,onUsage:value=>usage.record(id,0,value)})
      usage.finish(id,'completed')
      const output=JSON.parse(response.text.replace(/^\x60{3}json\n|\n\x60{3}$/g,''))
      baseline.push(Number(output.issue===row.issue))
    }
    const {trace,draft}=await distillWorkflowFromTrial({runtime,source:{kind:'session',id:'accepted'},nlDescription:'Read the requested repository and send its issue title after approval.'})
    const replay=await runShadowReplay({runtime,document:draft,trace,originalInputs:trace.inputs,bindings})
    expect(replay.diffs).toEqual([])
    const flows=new FlowEngine(runtime),portable=new FlowPortability({store,flows},catalog)
    await flows.saveFlow(replay.sealedDocument!)
    const imported=new FlowEngine({...runtime,store:destination})
    const target=new FlowPortability({flows:imported,store:destination},catalog)
    expect((await target.importFlow(portable.exportFlow(draft.id),'import')).bindingState).toBe('unbound')
    model.run.mockClear();call.mockClear()
    expect((await target.dryRunWithFixtures(draft.id)).state).toBe('passed')
    expect(model.run).not.toHaveBeenCalled();expect(call).not.toHaveBeenCalled()
    await target.bindFlow(draft.id,bindings,'bind')
    for(const row of cases.slice(1)){
      let run=await imported.startRun(draft.id,{repo:row.repo})
      expect(run.state).toBe('waiting_approval');expect(sent).not.toContain(row.issue)
      while(run.state==='waiting_approval')run=await imported.approveStep(run.approvalId!,true)
      expect(run.state).toBe('passed');expect(sent.at(-1)).toBe(row.issue)
    }
    expect(sent).toEqual(cases.slice(1).map(row=>row.issue))
    expect(baseline.reduce((a,b)=>a+b,0)).toBe(noisy?0:sent.length)
    for(const purpose of ['router','workflow','workflow_distill']){
      const group=usage.summary().groups.find(g=>g.purpose===purpose)
      expect(group?.reportedCalls).toBeGreaterThan(0)
      expect(group?.unknownCalls).toBe(0)
    }
  }finally{remove();store.close();destination.close();rmSync(dir,{recursive:true,force:true})}
})
