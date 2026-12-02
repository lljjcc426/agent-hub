import {useCallback,useEffect,useRef,useState} from 'react'
import {Save,Download,Play,StepForward,Upload} from 'lucide-react'
import {useWorkspaceTransport} from '../workspace-context.tsx'
import type {FlowDocument,FlowBlock} from '../../../src/flow-contract.ts'
import type {CanvasNode,CanvasEdge} from '../../../src/flow-graph-shared.ts'
import {FlowCanvas,initialGraph} from './FlowCanvas.tsx'
import {editedFlow,newBlock} from './editor.ts'
import {FlowImportWizard,type BindingChoices} from './FlowImportWizard.tsx'
import {astToCanvasGraph} from '../../../src/flow-graph-shared.ts'
import './workflows.css'
import {FlowInputs,FlowInspector} from './FlowInspector.tsx'

interface Run {runId:string;state:string;output?:unknown;error?:string;approvalId?:string;steps?:{nodeId:string;state:string;inputs?:unknown;output?:unknown}[]}
export default function FlowsWorkspace({L,selected}:{L:(en:string,zh:string)=>string;selected?:string}){
  const workspace=useWorkspaceTransport(),api=workspace.binding
  const [list,setList]=useState<{id:string;name:string}[]>([]),[doc,setDoc]=useState<FlowDocument>(),[nodes,setNodes]=useState<CanvasNode[]>([]),[edges,setEdges]=useState<CanvasEdge[]>([])
  const [picked,pick]=useState(''),[raw,setRaw]=useState(''),[input,setInput]=useState('{}'),[error,setError]=useState(''),[run,setRun]=useState<Run>()
  const emptyBindings:BindingChoices={modelBindings:{},toolBindings:{},connectorBindings:{}}
  const [preview,setPreview]=useState<{document:FlowDocument;risks:string[];suggestions:{models:Record<string,string[]>;tools:Record<string,string[]>;connectors:Record<string,string[]>}}>(),[mapping,map]=useState<BindingChoices>(emptyBindings),[scope,setScope]=useState('')
  const [goal,setGoal]=useState(''),[requirement,describe]=useState('')
  const request=<T,>(path:string,body?:unknown)=>api.request<T>('/api/flows'+path,body)
  const inputForm=useRef<HTMLFormElement>(null)
  const importPanel=useRef<HTMLDetailsElement>(null)
  const validateSource=useCallback((source:string)=>api.request<{error?:{message:string;line:number}}>('/api/flows/validate/source',{source}),[api])
  const refresh=async()=>setList(await request(''))
  function load(d:FlowDocument){
    const graph=initialGraph(d);setDoc(d);setNodes(graph.nodes);setEdges(graph.edges);pick('');setRun(undefined)
    setInput(JSON.stringify(d.fixtures.samples[0]?.inputs??{},null,2))
  }
  useEffect(()=>{let current=true;setDoc(undefined);setError('')
    void request<{id:string;name:string}[]>('').then(async items=>{
      if(!current)return;setList(items)
      const id=selected??items[0]?.id
      if(id){const d=await request<FlowDocument>('/'+encodeURIComponent(id));if(current)load(d)}
    }).catch(e=>{if(current)setError(String(e))});return()=>{current=false}
  },[selected,workspace.contextKey])
  const action=(f:()=>Promise<void>)=>{setError('');void f().catch(e=>setError(String(e)))}
  const graph=doc?editedFlow(doc,nodes,edges):undefined
  const selectedBlock=nodes.find(n=>n.id===picked)?.data.block
  const showRun=async(r:Run)=>setRun(await request<Run>('/runs/'+r.runId))
  const path='/'+doc?.id
  const save=async()=>{if(graph?.document)load(await request<FlowDocument>('/save',{raw:JSON.stringify(graph.document)}))}
  const download=async()=>{const raw=await request<string>(path+'/export'),url=URL.createObjectURL(new Blob([raw],{type:'application/json'}))
    const a=document.createElement('a');a.href=url;a.download=doc!.id+'.roppo-workflow.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
  return <section className="flows-workspace"><header><h1>{L('Workflows','工作流')}</h1><select aria-label={L('Workflow','工作流')} value={doc?.id??''} onChange={e=>location.hash='workflows/'+e.target.value}>
    {!doc&&<option value="">—</option>}{list.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></header>
    {error&&<p role="alert">{error}</p>}
    <details><summary>{L('Build a workflow','创建工作流')}</summary><input aria-label={L('Accepted goal ID (optional)','已验收目标 ID（可选）')} placeholder={L('Accepted goal ID (optional)','已验收目标 ID（可选）')} value={goal} onChange={e=>setGoal(e.target.value)}/>
      <textarea aria-label={L('Requirements','需求')} value={requirement} onChange={e=>describe(e.target.value)}/><button disabled={!requirement.trim()} onClick={()=>action(async()=>{
        const built=await request<{draft:FlowDocument}>('/distill',{nlDescription:requirement,source:goal?{kind:'router-goal',id:goal}:undefined});load(built.draft)
      })}>{L('Build draft','生成草稿')}</button></details>
    <details ref={importPanel}><summary>{L('Import and bind','导入与绑定')}</summary>
      <input type="file" accept=".json" onChange={e=>{const f=e.target.files?.[0];if(f)action(async()=>{setRaw(await f.text());setPreview(undefined)})}}/>
      <textarea aria-label="JSON" value={raw} onChange={e=>{setRaw(e.target.value);setPreview(undefined)}}/>
      <button disabled={!raw} onClick={()=>action(async()=>{const p=await request<NonNullable<typeof preview>>('/import/preview',{raw});setPreview(p)
        map(emptyBindings)})}>{L('Preview','预览')}</button>
      {preview&&<><pre>{JSON.stringify({status:preview.document.status,risks:preview.risks,suggestions:preview.suggestions},null,2)}</pre>
        <button onClick={()=>action(async()=>{await request('/import',{raw,requestId:crypto.randomUUID()});await refresh();load(preview.document)})}><Upload/>{L('Import','导入')}</button>
        <FlowImportWizard suggestions={preview.suggestions} value={mapping} change={map} L={L}/>
        <input value={scope} onChange={e=>setScope(e.target.value)} placeholder={L('Scope ID (optional)','作用域 ID（可选）')}/>
        <button onClick={()=>action(async()=>{await request('/'+preview.document.id+'/bind',{requestId:crypto.randomUUID(),scopeId:scope||undefined,bindings:mapping});await refresh()})}>{L('Bind','绑定')}</button></>}
    </details>
    {doc&&<><div className="flow-toolbar"><strong>{doc.name}</strong><span>{graph?.document?.status??L('Invalid','无效')}</span>
      <button title={L('Save','保存')} disabled={!graph?.document} onClick={()=>action(save)}><Save/></button>
      <button title={L('Export saved version','导出已保存版本')} onClick={()=>action(download)}><Download/></button>
      <button onClick={()=>action(async()=>{
        const saved=await request<string>(path+'/export')
        const next=await request<NonNullable<typeof preview>>('/import/preview',{raw:saved})
        setRaw(saved);setPreview(next);map(emptyBindings)
        if(importPanel.current){importPanel.current.open=true;importPanel.current.scrollIntoView()}
      })}>{L('Bind saved version','绑定已保存版本')}</button>
      <button onClick={()=>action(async()=>{const r=await request<{verified:boolean;sealedDocument?:FlowDocument;diffs:unknown}>(path+'/replay',{source:{kind:'router-goal',id:goal}})
        if(r.sealedDocument)load(r.sealedDocument);else setError(JSON.stringify(r.diffs))})} disabled={!goal}>{L('Verify saved version','复验已保存版本')}</button>
    </div><div className="flow-toolbar">{(['tool','code','llm','approval','branch','forEach','parallel','tryCatch'] as const).map(type=><button key={type} draggable onDragStart={e=>e.dataTransfer.setData('application/x-roppo-node',type)}
      onClick={()=>{const g=astToCanvasGraph(newBlock(type,doc));setNodes([...nodes,...g.nodes]);setEdges([...edges,...g.edges])}}>+ {type}</button>)}</div>
    <div className="flow-body"><div className="flow-canvas" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault()
      const type=e.dataTransfer.getData('application/x-roppo-node') as FlowBlock['type']
      if(!['tool','code','llm','approval','branch','forEach','parallel','tryCatch'].includes(type))return
      const g=astToCanvasGraph(newBlock(type,doc)),bounds=e.currentTarget.getBoundingClientRect()
      setNodes([...nodes,...g.nodes.map((n,i)=>({...n,position:{x:e.clientX-bounds.left+150*i,y:e.clientY-bounds.top}}))]);setEdges([...edges,...g.edges])
    }}><FlowCanvas nodes={nodes} edges={edges} select={pick} change={(n,e)=>{setNodes(n);setEdges(e)}} diagnostics={graph?.diagnostics??[]}
      states={Object.fromEntries((run?.steps??[]).map(s=>[s.nodeId,s.state]))}/></div>
      <aside>{graph?.diagnostics.map((d,i)=><p role="alert" key={i}>{d.nodeId??d.edgeId} {d.message}</p>)}
        {selectedBlock&&<FlowInspector key={picked} block={selectedBlock} document={graph?.document??doc} validateSource={validateSource} L={L} apply={async value=>{
          const block=await request<FlowBlock>('/validate/node',{nodeId:picked,nodeType:selectedBlock.type,value})
          setNodes(current=>current.map(n=>n.id===picked?{...n,data:{block}}:n))
        }}/>}
        <form ref={inputForm} onSubmit={e=>{e.preventDefault();action(async()=>showRun(await request<Run>(path+'/run',{inputs:JSON.parse(input)})))}}>
          <FlowInputs key={doc.executionDigest} schema={doc.inputs} value={input} change={setInput} L={L}/>
          <button title={L('Run saved version','运行已保存版本')}><Play/></button>
        </form>
        <button title={L('Step','单步')} onClick={()=>{if(run?.state==='paused'||inputForm.current?.reportValidity())action(async()=>showRun(run?.state==='paused'?await request<Run>('/runs/'+run.runId+'/resume',{}):await request<Run>(path+'/run',{inputs:JSON.parse(input),debug:true})))}}><StepForward/></button>
        <button onClick={()=>action(async()=>showRun(await request<Run>(path+'/dry-run',{})))}>{L('Run fixture','样例干跑')}</button>
        {run?.approvalId&&[true,false].map(approve=><button key={String(approve)} onClick={()=>action(async()=>showRun(await request<Run>('/approvals/'+run.approvalId+'/decide',{approve})))}>{approve?L('Approve','批准'):L('Decline','拒绝')}</button>)}
        {run&&<pre>{JSON.stringify({state:run.state,error:run.error,output:run.output,step:run.steps?.find(s=>s.nodeId===picked)},null,2)}</pre>}
      </aside></div></>}
  </section>
}
