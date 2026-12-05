import {useEffect, useRef, useState} from 'react'
import type {CollaborationTemplate, SharedTodo} from '#roppo-harness'
import {collaborationTemplateSchema} from '../../packages/harness/src/contracts/collaboration-template.ts'
import {Dialog} from '../ui/overlays.tsx'
import {Button} from '../ui/controls.tsx'
import {AgentPlan} from '../ui/agent-run.tsx'
import type {Localize} from './composer-commands.tsx'
import {TemplateEditor} from './collaboration-template-editor.tsx'
import './collaboration-templates.css'

type Tab = 'template'|'todo'
type Api = <T>(path:string, body?:unknown, method?:string, signal?:AbortSignal)=>Promise<T>
type Binding = {template:CollaborationTemplate|null;todo:SharedTodo}
const catalogPath='/collaboration-templates'
const keyOf=(template:CollaborationTemplate)=>template.id+'@'+template.version

function TemplatePreview({template,L}:{template:CollaborationTemplate;L:Localize}) {
  return <section className="collab-preview">
    <h3>{template.name} <small>v{template.version}</small></h3>
    <p>{template.description}</p>
    <details className="collab-role"><summary>{L('Coordination instructions','协调指令')}</summary>
      <dl><dt>{L('Shared instructions','公共指令')}</dt><dd>{template.sharedInstructions}</dd>
        <dt>{L('Lead agent','主 Agent')}</dt><dd>{template.mainInstructions}</dd>
        <dt>{L('Todo maintainer','Todo 维护者')}</dt><dd>{template.roles.find(r=>r.id===template.todoMaintainer)?.name??L('Lead agent','主 Agent')}</dd></dl>
    </details>
    <h4>{L('On-demand roles','可按需调用的角色')}</h4>
    {template.roles.map(role=><details className="collab-role" key={role.id}>
      <summary><strong>{role.name}</strong><span>{role.description}</span></summary>
      <dl><dt>{L('Role ID','角色 ID')}</dt><dd>{role.id}</dd><dt>{L('Role instructions','角色指令')}</dt><dd>{role.instructions}</dd>
        <dt>{L('Model','模型')}</dt><dd>{[role.backendId,role.model,role.effort].filter(Boolean).join(' · ')||L('Inherit from parent','沿用父 Agent')}</dd>
        <dt>{L('Tools','工具')}</dt><dd>{role.tools===undefined?L('Inherit allowed tools','沿用已授权工具'):role.tools.join(', ')||L('No tools selected','未选择工具')}</dd>
        {role.skills?.length ? <><dt>Skills</dt><dd>{role.skills.join(', ')}</dd></> : null}</dl>
    </details>)}
  </section>
}

function SharedTodoPanel({todo,template,L}:{todo?:SharedTodo;template:CollaborationTemplate|null;L:Localize}) {
  if(!todo?.steps.length)return <section className="collab-preview">{todo?.title&&<h3>{todo.title}</h3>}<p>{L('No items recorded yet.','尚未记录待办事项。')}</p></section>
  const labels={pending:L('Pending','待办'),running:L('In progress','进行中'),blocked:L('Blocked','阻塞'),completed:L('Completed','已完成')}
  return <AgentPlan title={todo.title||L('Shared Todo','共享 Todo')} live={false} L={L} steps={todo.steps.map(step=>{
    const name=step.owner==='main'?L('Lead agent','主 Agent'):template?.roles.find(r=>r.id===step.owner)?.name??step.owner
    return {...step,tool:[labels[step.state],name].filter(Boolean).join(' · '),details:<>
      {step.note&&<small>{step.note}</small>}
      {!!step.refs?.length&&<details><summary>{L('References','成果引用')} ({step.refs.length})</summary><ul>{step.refs.map((ref,i)=><li key={i}>{ref}</li>)}</ul></details>}
    </>}
  })}/>
}

function exportTemplate(template:CollaborationTemplate){
  const url=URL.createObjectURL(new Blob([JSON.stringify(template,null,2)+'\n'],{type:'application/json'}))
  const link=document.createElement('a')
  link.href=url;link.download=keyOf(template)+'.json';link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}

export function CollaborationTemplates({id,initialTab,todo,L,api,apply,close}:{
  id:string|null;initialTab:Tab;todo?:SharedTodo;L:Localize;api:Api
  apply:(template:CollaborationTemplate|null)=>Promise<void>;close:()=>void
}) {
  const [tab,setTab]=useState(initialTab)
  const [catalog,setCatalog]=useState<CollaborationTemplate[]>([])
  const [binding,setBinding]=useState<Binding|null>(null)
  const [draft,setDraft]=useState<CollaborationTemplate|null>(null)
  const [choice,setChoice]=useState('')
  const [page,setPage]=useState<'preview'|'edit'|'copy'>('preview')
  const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const [attempt,setAttempt]=useState(0)
  const file=useRef<HTMLInputElement>(null)
  const life=useRef<AbortController|null>(null)
  useEffect(()=>{
    const controller=new AbortController()
    life.current=controller
    const {signal}=controller
    const load=async()=>{
      const [library,current]=await Promise.all([
        api<{templates:CollaborationTemplate[]}>(catalogPath,undefined,'GET',signal),
        id?api<Binding>('/conversations/'+id+'/collaboration-template',undefined,'GET',signal):Promise.resolve(null),
      ])
      if(signal.aborted)return
      const first=current?.template??library.templates[0]??null
      setCatalog(library.templates);setBinding(current);setDraft(first)
      setChoice(current?.template?'current':first?keyOf(first):'');setReady(true)
    }
    void load().catch(cause=>{if(!signal.aborted)setError(String(cause instanceof Error?cause.message:cause))})
    return ()=>controller.abort()
  },[api,id,attempt])
  function preview(value:CollaborationTemplate,source:string) {
    setDraft(value);setChoice(source);setPage('preview');setError('');setMessage('')
  }
  async function act(action:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setMessage('')
    try{await action()}catch(cause){if(!life.current?.signal.aborted)setError(cause instanceof Error?cause.message:String(cause))}
    finally{if(!life.current?.signal.aborted)setBusy(false)}
  }
  async function save(value:CollaborationTemplate){
    const {signal}=life.current!
    await api(catalogPath,{template:value},'POST',signal)
    const library=await api<{templates:CollaborationTemplate[]}>(catalogPath,undefined,'GET',signal)
    if(signal.aborted)return
    setCatalog(library.templates);preview(value,keyOf(value));setMessage(L('Saved to your template library.','已保存到你的模板库。'))
  }
  async function importFile(selected:File){
    if(selected.size>1024*1024)throw Error(L('Select a JSON file smaller than 1 MB.','请选择小于 1 MB 的 JSON 文件。'))
    let value:unknown
    try{value=JSON.parse(await selected.text())}catch{throw Error(L('Invalid JSON file.','JSON 文件格式无效。'))}
    const result=collaborationTemplateSchema.safeParse(value)
    if(!result.success){const issue=result.error.issues[0];throw Error(L('Invalid template field','模板字段无效')+' '+issue?.path.join('.')+' · '+issue?.message)}
    preview(result.data,'draft')
  }
  const activeTodo=todo&&todo.version>=(binding?.todo.version??0)?todo:binding?.todo
  return <Dialog open title={L('Collaboration templates','协作模板')} closeLabel={L('Close','关闭')} className="collab-dialog" onClose={()=>{if(!busy)close()}}>
    <div className="collab-tabs" aria-label={L('Conversation configuration','会话配置')}>
      <Button aria-pressed={tab==='template'} disabled={busy} onClick={()=>setTab('template')}>{L('Template','模板')}</Button>
      <Button aria-pressed={tab==='todo'} disabled={busy} onClick={()=>setTab('todo')}>{L('Shared Todo','共享 Todo')}{activeTodo?.steps.length?' · '+activeTodo.steps.length:''}</Button>
    </div>
    {error&&<div role="alert" className="collab-error">{error} {!ready&&<Button onClick={()=>{setError('');setAttempt(n=>n+1)}}>{L('Retry','重试')}</Button>}</div>}
    {tab==='todo'?<SharedTodoPanel L={L} template={binding?.template??null} todo={activeTodo}/>:!ready?!error&&<p role="status">{L('Loading templates…','正在加载模板…')}</p>:<>
      {page==='edit'&&draft ? <TemplateEditor template={draft} L={L} onPreview={value=>preview(value,'draft')} onCancel={()=>setPage('preview')}/> :
       page==='copy'&&draft ? <form className="collab-fields" onSubmit={event=>{
         event.preventDefault()
         const data=new FormData(event.currentTarget)
         const result=collaborationTemplateSchema.safeParse({...draft,id:data.get('id'),name:data.get('name'),version:data.get('version')})
         if(!result.success){setError(result.error.issues[0]?.message??L('Invalid template','模板格式无效'));return}
         if(catalog.some(t=>keyOf(t)===keyOf(result.data))){setError(L('Choose a new ID or version for this copy.','请为副本选择新的 ID 或版本。'));return}
         void act(()=>save(result.data))
       }}>
         <label>{L('Template ID','模板 ID')}<input name="id" defaultValue={draft.id.slice(0,56)+'-copy'} required/></label>
         <label>{L('Name','名称')}<input name="name" defaultValue={draft.name+' '+L('copy','副本')} required/></label>
         <label>{L('Version','版本')}<input name="version" defaultValue={draft.version} required/></label>
         <div className="collab-actions"><Button disabled={busy} onClick={()=>setPage('preview')}>{L('Back','返回')}</Button>
           <Button type="submit" tone="primary" disabled={busy}>{L('Save copy','保存副本')}</Button></div>
       </form> : <>
         <label className="collab-select">{L('Choose a template','选择模板')}
           <select value={choice} disabled={busy} onChange={event=>{
             const key=event.target.value, next=key==='current'?binding?.template:catalog.find(item=>keyOf(item)===key)
             if(next)preview(next,key)
           }}>
             {choice==='draft'&&<option value="draft">{L('Edited template','待应用的模板')}</option>}
             {binding?.template&&<option value="current">{L('This chat','当前会话')} · {binding.template.name} · v{binding.template.version}</option>}
             {catalog.map(item=><option value={keyOf(item)} key={keyOf(item)}>{item.name} · v{item.version}</option>)}
           </select>
         </label>
         {draft&&<TemplatePreview template={draft} L={L}/>}
         <div className="collab-actions">
           {draft&&<Button disabled={busy} onClick={()=>{setError('');setPage('edit')}}>{L('Edit','编辑')}</Button>}
           <Button disabled={busy} onClick={()=>file.current?.click()}>{L('Import JSON','导入 JSON')}</Button>
           <input hidden ref={file} type="file" accept=".json,application/json" onChange={event=>{
             const selected=event.currentTarget.files?.[0]; event.currentTarget.value='';if(selected)void act(()=>importFile(selected))
           }}/>
           {draft&&<>
             <Button disabled={busy} onClick={()=>exportTemplate(draft)}>{L('Export JSON','导出 JSON')}</Button>
             <Button disabled={busy} onClick={()=>void act(()=>save(draft))}>{L('Save template','保存模板')}</Button>
             <Button disabled={busy} onClick={()=>{setError('');setPage('copy')}}>{L('Save as…','另存为…')}</Button>
           </>}
         </div>
         <p className="collab-hint">{L('Changes apply to future inputs in this chat. Running agents keep their current configuration.','更改将应用于当前会话的后续输入。运行中的 Agent 沿用启动时的配置。')}</p>
         <div className="collab-actions collab-primary">
           {binding?.template&&<Button disabled={busy} onClick={()=>void act(()=>apply(null))}>{L('Unload template','卸载模板')}</Button>}
           {draft&&<Button disabled={busy||choice==='current'} tone="primary" onClick={()=>void act(()=>apply(draft))}>
             {choice==='current'?L('Loaded','已加载'):binding?.template?L('Apply to this chat','应用到当前会话'):L('Load into this chat','加载到当前会话')}</Button>}
         </div>
       </>}
       {message&&<p role="status">{message}</p>}
    </>}
  </Dialog>
}
