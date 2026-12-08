import {useEffect,useState} from 'react'
import {Bot,ChevronRight,FileText,Plus,X} from 'lucide-react'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import {GlassButton,GlassModal} from '../lumina/LuminaPrimitives.tsx'
import {useWorkspaceTransport} from '../workspace-context.tsx'
import {SelectField,TextAreaField} from '../../ui/controls.tsx'
import type {CanvasTool,Labels} from './FlowCanvas.tsx'

type Agent=Extract<FlowBlock,{type:'llm'}>
export function AgentSettings({value,change,flow,loadTools,L}:{value:Agent;change:(agent:Agent)=>void;flow:FlowDocument;loadTools:()=>Promise<CanvasTool[]>;L:Labels}){
  const {binding}=useWorkspaceTransport()
  const [open,setOpen]=useState(false)
  const [tab,setTab]=useState<'build'|'preview'>('build')
  const [skills,setSkills]=useState<CanvasTool[]>([])
  const [skillPicker,setSkillPicker]=useState(false)
  const [message,setMessage]=useState('')
  const [reply,setReply]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!skillPicker)return
    let active=true
    loadTools().then(items=>{if(active)setSkills(items.filter(t=>t.kind==='skill'))},err=>{if(active)setError(String(err))})
    return ()=>{active=false}
  },[skillPicker,loadTools])
  const resources=value.agentResources??[]
  async function addSkill(skill:CanvasTool){
    setBusy(true)
    try{
      const result=await binding.request<{instructions:string}>('/api/flows/catalog/skill?id='+encodeURIComponent(skill.id))
      change({...value,agentResources:[...resources,{kind:'skill',name:skill.name,text:result.instructions}]})
      setSkillPicker(false)
    }catch(err){setError(String(err))}finally{setBusy(false)}
  }
  async function submitMessage(){
    setBusy(true);setError('')
    const build=tab==='build'
    const node:Agent={...value,inputBindings:{query:{$ref:'$.inputs.message'}},...(build?{
      agentTools:[],agentResources:[],instructions:'Write agent instructions for the user. Return the instructions in the text field.',
      promptTemplate:'Revise the existing instructions to address the request.',outputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}
    }:{})}
    const toolSlots=Object.fromEntries((node.agentTools??[]).map(id=>[id,flow.requirements.toolSlots[id]]))
    const snapshot={...flow,status:'draft',inputs:{type:'object'},outputs:node.outputSchema,fixtures:{samples:[]},
      requirements:{modelSlots:{[node.modelSlot]:flow.requirements.modelSlots[node.modelSlot]},toolSlots,connectorSlots:{}},
      execution:{...flow.execution,root:node}}
    try{
      const result=await binding.request<{run:{state:string;output?:unknown;error?:string}}>('/api/flows/'+encodeURIComponent(flow.id)+'/verify',{
        draft:JSON.stringify(snapshot),inputs:{message:build?JSON.stringify({request:message,instructions:value.instructions}):message}})
      if(result.run.state!=='passed')throw Error(result.run.error??result.run.state)
      const out=result.run.output as {text?:string}|undefined
      if(build && out?.text)change({...value,instructions:out.text})
      setReply(out?.text??JSON.stringify(out,null,2));setMessage('')
    }catch(err){setError(String(err))}finally{setBusy(false)}
  }
  return <>
    <label className="wf-field">Agent<button type="button" className="wf-agent-entry" onClick={()=>setOpen(true)}><Bot size={21}/><span>{L('Inline configuration','内联配置')}<small>{L('Only in this node','仅在此节点中')}</small></span><ChevronRight size={16}/></button></label>
    <label className="wf-field">{L('Agent task','Agent 任务')}<TextAreaField rows={5} value={value.promptTemplate} onChange={e=>change({...value,promptTemplate:e.target.value})}/></label>
    <GlassModal open={open} title={L('Agent configuration','Agent 配置')} width="lg" onClose={()=>{if(!busy)setOpen(false)}}>
      <div className="wf-agent-config">
        <div className="wf-inspector-stack">
          <label className="wf-field">{L('Model slot','模型配置')}<SelectField value={value.modelSlot} onChange={e=>change({...value,modelSlot:e.target.value})}>{Object.keys(flow.requirements.modelSlots).map(id=><option key={id}>{id}</option>)}</SelectField></label>
          <label className="wf-field">{L('Instructions','提示词')}<TextAreaField rows={6} value={value.instructions} onChange={e=>change({...value,instructions:e.target.value})}/></label>
          <details open><summary>Skills</summary><GlassButton disabled={busy} onClick={()=>setSkillPicker(!skillPicker)} icon={<Plus size={13}/>}>{L('Add skill','添加 Skill')}</GlassButton>
            {skillPicker&&<div>{skills.length?skills.map(s=><GlassButton key={s.id} disabled={busy||resources.some(r=>r.kind==='skill'&&r.name===s.name)} onClick={()=>void addSkill(s)}>{s.name}</GlassButton>):L('No skills available','暂无可用 Skill')}</div>}</details>
          <label className="wf-field">{L('Reference files','参考文件')}<input type="file" accept=".txt,.md,.csv,.json" multiple onChange={async e=>{
            const files=Array.from(e.target.files??[]);e.target.value=''
            try{const added=await Promise.all(files.map(async f=>({kind:'file' as const,name:f.name,text:await f.text()})));change({...value,agentResources:[...resources,...added]})}catch(err){setError(String(err))}
          }}/></label>
          {resources.map((r,i)=><div className="wf-agent-resource" key={i}><FileText size={14}/>{r.name}<button aria-label={L('Remove','移除')} onClick={()=>change({...value,agentResources:resources.filter((_,j)=>j!==i)})}><X size={14}/></button></div>)}
          <details open><summary>{L('Tools and MCP','工具与 MCP')}</summary>
            {Object.entries(flow.requirements.toolSlots).map(([slot,t])=><label className="wf-inline-check" key={slot}><input type="checkbox" checked={value.agentTools?.includes(slot)??false} onChange={e=>change({...value,agentTools:e.target.checked?[...(value.agentTools??[]),slot]:value.agentTools?.filter(id=>id!==slot)})}/>{t.tools.join('、')}</label>)}
            {Object.keys(flow.requirements.toolSlots).length===0&&<small>{L('Add a tool node to make it available here.','先在画布添加工具节点，再选择允许 Agent 调用的工具。')}</small>}</details>
          <details><summary>{L('Advanced','高级设置')}</summary><label className="wf-field">{L('Maximum tool rounds','最大工具调用轮数')}<input type="number" min={1} max={32} value={value.maxRounds??3} onChange={e=>change({...value,maxRounds:e.target.valueAsNumber})}/></label></details>
        </div>
        <div className="wf-agent-chat"><div className="wf-detail-tabs">{(['build','preview'] as const).map(t=><button key={t} disabled={busy} aria-pressed={tab===t} onClick={()=>{setTab(t);setReply('');setError('');setMessage('')}}>{t==='build'?L('Build','构建'):L('Preview','预览')}</button>)}</div>
          <div className="wf-agent-response">{reply|| (tab==='build'?L('Describe what the Agent should do.','描述 Agent 应该做什么，生成的提示词会填入左侧。'):L('Try a task with the current configuration.','输入测试消息，使用当前配置运行 Agent。'))}</div>
          {error&&<p role="alert">{error}</p>}
          <TextAreaField aria-label={L('Message','消息')} rows={3} value={message} onChange={e=>setMessage(e.target.value)}/>
          <GlassButton busy={busy} disabled={!message.trim()} onClick={()=>void submitMessage()}>{tab==='build'?L('Build','开始构建'):L('Send','发送')}</GlassButton>
        </div>
      </div>
    </GlassModal>
  </>
}
