import { useId, useState, type ReactNode } from 'react'
import type { StagePrompt } from '../../src/team-confirmation-types.ts'
import './stage-decision.css'

type Props = {
  prompt:StagePrompt
  disabled?:boolean
  onAnswer:(answer:string)=>Promise<void>
  renderReport?:(text:string)=>ReactNode
}
type Option = {id:string;label:string;detail:string}

function Options({title,items,selected,onChange}:{
  title:string;items:Option[];selected:string;onChange:(id:string)=>void
}) {
  const name=useId()
  return <fieldset>
    <legend>{title}</legend>
    {items.map(item=><label key={item.id} className={selected===item.id?'is-selected':''}>
      <input type="radio" name={name} value={item.id} checked={selected===item.id} onChange={()=>onChange(item.id)}/>
      <span><b>{item.label}</b><small>{item.detail}</small></span>
    </label>)}
  </fieldset>
}

export function StageDecision({prompt,disabled,onAnswer,renderReport}:Props) {
  const [choice,setChoice]=useState('')
  const [device,setDevice]=useState('')
  const [editing,setEditing]=useState(false)
  const [note,setNote]=useState('')
  const [limit,setLimit]=useState('')
  const [state,setState]=useState<'idle'|'sending'|'sent'>('idle')
  const [error,setError]=useState('')
  const plan=prompt.kind==='experiment'?prompt:undefined
  const canChoose=!plan || (plan.budgets.length>0 && plan.devices.length>0)
  const compatible=plan?.budgets.find(b=>b.id===choice)?.devices
  const devices=plan?.devices.filter(d=>!compatible || compatible.includes(d.id)) ?? []
  const ready=choice!=='' && (!plan || devices.some(d=>d.id===device))
  const over=!!limit && (!Number.isFinite(Number(limit)) || Number(limit)<0 || Number(limit)>1e9)
  const feedback=[
    plan && device && '优先设备为 '+plan.devices.find(d=>d.id===device)?.label+'。',
    note.trim(),
  ].filter(Boolean).join('\n')
  async function submit(action:'accept'|'stop'|'revise') {
    if (disabled || state!=='idle') return
    const value=action==='stop'?{action}:action==='revise'?{action,feedback,...(plan && limit && {limit:Number(limit)})}:
      plan?{action:'experiment',budget:choice,device}:{action:'topic',topic:choice}
    setState('sending')
    setError('')
    try {
      await onAnswer(JSON.stringify(value))
      setState('sent')
    } catch {
      setError('未提交成功，请检查这份报告是否仍待确认。')
      setState('idle')
    }
  }
  if (state==='sent') return <div role="status">已收到你的决定。</div>
  return <section className="stage-decision" aria-label={plan?'确认实验计划':'确认研究选题'}>
    <header><strong>{plan?'确认实验计划':'确认研究选题'}</strong><span>{prompt.kind==='topic'?prompt.topics.length+' 个方向可选':prompt.plan}</span></header>
    <p>{prompt.summary}</p>
    <details>
      <summary>{plan?'查看完整方案和任务表':'查看构思报告与依据'}</summary>
      <div className="stage-decision__report">{renderReport?.(prompt.report) ?? <pre>{prompt.report}</pre>}</div>
    </details>
    <fieldset disabled={disabled || state!=='idle'}>
      {plan?.blocked && <p role="status">{plan.blocked}</p>}
      {!editing && prompt.kind==='topic' && <Options title="选择研究方向" items={prompt.topics} selected={choice} onChange={setChoice}/>}
      {!editing && plan && canChoose && <>
        {plan.limit && <p>你设定的上限为 {plan.limit.amount} {plan.limit.unit}。</p>}
        <Options title="执行范围与预算" items={plan.budgets} selected={choice} onChange={id=>{
          setChoice(id)
          const allowed=plan.budgets.find(b=>b.id===id)?.devices
          if (allowed && !allowed.includes(device)) setDevice('')
        }}/>
        <Options title="实验设备" items={devices} selected={device} onChange={setDevice}/>
      </>}
      {editing && <div className="stage-decision__edit">
        {plan && <label>调整预算上限（{plan.limit?.unit ?? plan.unit}，可选）
          <input type="number" min="0" step="any" max="1000000000" value={limit} onChange={e=>setLimit(e.target.value)}/>
        </label>}
        <label>修改意见
          <textarea rows={3} maxLength={1500} value={note} onChange={e=>setNote(e.target.value)}
            placeholder={plan?'例如缩小数据量，调整机器或更换对照方法':'例如换一个研究方向，补充对照或收窄范围'}/>
        </label>
        <small>修改意见将发给助手，不会启动实验。</small>
      </div>}
      {error && <p role="alert">{error}</p>}
      <footer>
        {editing?<button type="button" onClick={()=>setEditing(false)}>返回</button>:
          <button type="button" onClick={()=>void submit('stop')}>{plan?'只保留方案':'停在这里'}</button>}
        {!editing && <button type="button" onClick={()=>setEditing(true)}>{plan?'调整预算或方案':'退回修改'}</button>}
        {editing?<button className="is-primary" type="button" disabled={over || (!note.trim()&&!limit)}
          onClick={()=>void submit('revise')}>提交修改意见</button>:
          canChoose && <button className="is-primary" type="button" disabled={!ready} onClick={()=>void submit('accept')}>
            {plan?(choice==='smoke'?'确认，只跑冒烟':'确认并运行'):'确认选题'}
          </button>}
      </footer>
    </fieldset>
  </section>
}
