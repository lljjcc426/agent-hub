import {useState} from 'react'
import {Plus,X} from 'lucide-react'
import type {FlowBlock} from '../../../src/flow-contract.ts'
import {InputControl,SelectField,TextAreaField} from '../../ui/controls.tsx'
import type {Labels} from './FlowCanvas.tsx'

type Human=Extract<FlowBlock,{type:'approval'}>
export function HumanFields({block,change,L}:{block:Human;change:(next:Human)=>void;L:Labels}){
  const [preview,setPreview]=useState(false)
  const defaultUnit=block.timeoutMs && block.timeoutMs%86400000!==0 ? 3600000 : 86400000
  const [unit,setUnit]=useState(defaultUnit)
  const form=block.form??{webapp:true,content:block.summaryTemplate,actions:[{id:'approve',label:L('Approve','批准')}]}
  const edit=(patch:Partial<typeof form>)=>change({...block,form:{...form,...patch}})
  return <div className="wf-inspector-stack">
    <div className="wf-field"><strong>{L('Delivery method','提交方式')}</strong><label><input type="checkbox" checked={form.webapp} onChange={e=>edit({webapp:e.target.checked})}/> Webapp</label></div>
    <section className="wf-field"><header className="wf-var-row"><strong>{L('Form content','表单内容')}</strong><button onClick={()=>setPreview(!preview)}>{preview?L('Edit','编辑'):L('Preview','预览')}</button></header>
      {preview?<div style={{whiteSpace:'pre-wrap'}}>{form.content}</div>:<TextAreaField rows={5} placeholder={L('Enter content here','在此输入内容')} value={form.content} onChange={e=>edit({content:e.target.value})}/>}
    </section>
    <section className="wf-field"><header className="wf-var-row"><strong>{L('User actions','用户操作')}</strong><button aria-label={L('Add action','添加操作')} onClick={()=>{
      let i=1
      while(form.actions.some(a=>a.id==='action_'+i))i++
      edit({actions:[...form.actions,{id:'action_'+i,label:L('Button ','按钮文本 ')+i}]})
    }}><Plus size={14}/></button></header>
    {form.actions.map((a,i)=><div key={i} className="wf-var-row"><InputControl aria-label={L('Action name','操作名称')} value={a.id} onChange={e=>edit({actions:form.actions.map((v,j)=>j===i?{...v,id:e.target.value}:v)})}/>
      <InputControl aria-label={L('Action value','操作值')} value={a.label} onChange={e=>edit({actions:form.actions.map((v,j)=>j===i?{...v,label:e.target.value}:v)})}/>
      <button aria-label={L('Remove action','删除操作')} onClick={()=>edit({actions:form.actions.filter((_,j)=>i!==j)})}><X size={14}/></button></div>)}</section>
    <label className="wf-field">{L('Timeout','超时设置')}<span className="wf-var-row"><InputControl type="number" min={1} value={Math.ceil((block.timeoutMs??3*86400000)/unit)} onChange={e=>change({...block,timeoutMs:Math.max(1,e.target.valueAsNumber||1)*unit})}/>
      <SelectField value={String(unit)} onChange={e=>{const next=Number(e.target.value);setUnit(next);change({...block,timeoutMs:Math.ceil((block.timeoutMs??3*86400000)/unit)*next})}}>
        <option value="86400000">{L('Days','日')}</option><option value="3600000">{L('Hours','小时')}</option></SelectField></span></label>
    <details><summary>{L('Output variables','输出变量')}</summary>{['__action_id','__action_value','__rendered_content'].map(key=><p key={key}>{key} · string</p>)}</details>
  </div>
}
