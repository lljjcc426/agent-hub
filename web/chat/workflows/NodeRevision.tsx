import {useState} from 'react'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import {GlassButton,GlassModal,JsonTreeInspector} from '../lumina/LuminaPrimitives.tsx'
import {SelectField,TextAreaField} from '../../ui/controls.tsx'
import type {Labels} from './FlowCanvas.tsx'

export interface NodeProposal {next:FlowBlock;summary:string;fields:string[];nodeDescription?:string;workflowDescription?:string}
export function NodeRevision({node,flow,L,request,apply,close,toChat}:{node:FlowBlock;flow:FlowDocument;L:Labels;
  toChat?:(instruction:string)=>void;
  request:(instruction:string)=>Promise<NodeProposal>;apply:(suggestion:NodeProposal)=>void;close:()=>void}){
  const [instruction,setInstruction]=useState('')
  const [busy,setBusy]=useState(false)
  const [proposal,setProposal]=useState<NodeProposal>()
  const [error,setError]=useState('')
  const notes=Object.entries(flow.meta?.notes??{}).filter(([,note])=>note.text.trim())
  function update(text:string){setInstruction(text);setProposal(undefined);setError('')}
  async function generate(){
    setBusy(true);setError('')
    try{setProposal(await request(instruction.trim()))}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  function changedValues(block:FlowBlock,keys:string[]){
    return Object.fromEntries(keys.map(key=>[key,key==='conditions'&&block.type==='branch'?block.cases.map(c=>c.when):Reflect.get(block,key)]))
  }
  return <GlassModal open width="md" title={L('Edit with Agent','让 Agent 修改节点')} onClose={close}>
    <div className="wf-dialog-stack"><label className="wf-field">{flow.meta?.nodeTitles?.[node.id]??node.id}
      <TextAreaField autoFocus disabled={busy} value={instruction} rows={3} placeholder={L('What should this step do differently?','这个步骤需要怎么改？')} onChange={e=>update(e.target.value)}/></label>
    {notes.length>0&&<SelectField disabled={busy} aria-label={L('Use a canvas note','引用画布注释')} value="" onChange={e=>update([instruction,flow.meta!.notes![e.target.value]!.text].filter(Boolean).join('\n'))}>
      <option disabled value="">{L('Use a canvas note','引用画布注释')}</option>{notes.map(([id,note])=><option key={id} value={id}>{note.text}</option>)}</SelectField>}
    {error&&<p role="alert">{error}</p>}
    {proposal&&<><p>{proposal.summary}</p>
      {proposal.nodeDescription&&<p>{L('Node description','节点描述')} · {proposal.nodeDescription}</p>}
      {proposal.workflowDescription&&<p>{L('Workflow description','工作流描述')} · {proposal.workflowDescription}</p>}{proposal.fields.length>0&&<details><summary>{L('Compare changed settings','对比修改前后的配置')}</summary>
      <JsonTreeInspector title={L('Before','修改前')} value={changedValues(node,proposal.fields)}/>
      <JsonTreeInspector title={L('After','修改后')} value={changedValues(proposal.next,proposal.fields)}/></details>}</>}
    <div className="wf-btn-row wf-btn-row-end"><GlassButton onClick={close}>{L('Cancel','取消')}</GlassButton>
      {toChat&&<GlassButton disabled={busy||!instruction.trim()} onClick={()=>toChat(instruction.trim())}>{L('Add to conversation','带入当前对话')}</GlassButton>}
      {proposal&&(proposal.fields.length||proposal.nodeDescription!==undefined||proposal.workflowDescription!==undefined)?<GlassButton tone="primary" onClick={()=>apply(proposal)}>{L('Apply to draft','应用到草稿')}</GlassButton>:
      <GlassButton tone="primary" disabled={busy||!instruction.trim()} busy={busy} onClick={()=>void generate()}>{L('Generate suggestion','生成修改建议')}</GlassButton>}</div></div>
  </GlassModal>
}
