import {useEffect, useId, useRef, useState} from 'react'
import {ClipboardList, Copy, Download, Ellipsis, FileUp, Pencil, Save, Unlink} from 'lucide-react'
import type {CollaborationTemplate, SharedTodo} from '#roppo-harness'
import {collaborationTemplateSchema} from '../../packages/harness/src/contracts/collaboration-template.ts'
import {Dialog,Popover} from '../ui/overlays.tsx'
import {Button,SelectField} from '../ui/controls.tsx'
import {AgentPlan} from '../ui/agent-run.tsx'
import type {Localize} from './composer-commands.tsx'
import {TemplateEditor} from './collaboration-template-editor.tsx'
import {overview,sharedTodo,TemplateNavigation,TemplatePreview} from './collaboration-template-preview.tsx'
import './collaboration-templates.css'

type Tab = 'template'|'todo'
type Api = <T>(path:string, body?:unknown, method?:string, signal?:AbortSignal)=>Promise<T>
type Binding = {template:CollaborationTemplate|null;todo:SharedTodo}
const catalogPath='/collaboration-templates'
const keyOf=(template:CollaborationTemplate)=>template.id+'@'+template.version

function SharedTodoPanel({todo,template,L}:{todo?:SharedTodo;template:CollaborationTemplate|null;L:Localize}) {
  if(!todo?.steps.length)return <div className="collab-empty"><ClipboardList size={26} aria-hidden="true"/><h3>{todo?.title||L('Shared Todo','共享 Todo')}</h3><p>{L('Tasks and references will appear here when the team records progress.','团队记录进展后，待办事项和成果引用会显示在这里。')}</p></div>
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
  const [section,setSection]=useState(initialTab==='todo'?sharedTodo:overview)
  const formId=useId()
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
  function preview(value:CollaborationTemplate,source:string,nextSection=overview) {
    setSection(nextSection)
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
    setCatalog(library.templates);preview(value,keyOf(value),section);setMessage(L('Saved to your template library.','已保存到你的模板库。'))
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
  const editing=page==='edit',copying=page==='copy',showTodo=section===sharedTodo
  const title=L('Collaboration templates','协作模板')
  const closeDialog=()=>{if(!busy)close()}
  const selector=<SelectField label={L('Choose a template','选择模板')} value={choice} disabled={busy||editing} onChange={event=>{
    const key=event.target.value, next=key==='current'?binding?.template:catalog.find(item=>keyOf(item)===key)
    if(next)preview(next,key)
  }}>
    {choice==='draft'&&<option value="draft">{L('Draft','草稿')} · {draft?.name}</option>}
    {binding?.template&&<option value="current">{L('This chat','当前会话')} · {binding.template.name} · v{binding.template.version}</option>}
    {catalog.map(item=><option value={keyOf(item)} key={keyOf(item)}>{item.name} · v{item.version}</option>)}
  </SelectField>
  const actions=<div className="collab-menu">
    <Button tone="quiet" disabled={busy} onClick={()=>file.current?.click()}><FileUp size={16}/>{L('Import JSON','导入 JSON')}</Button>
    {draft&&!showTodo&&<Popover label={L('More actions','更多操作')} trigger={<Ellipsis size={18}/>}>{dismiss=>
      <div className="collab-menu-list">
        <Button tone="quiet" disabled={busy} onClick={()=>{dismiss();void act(()=>save(draft))}}><Save size={16}/>{L('Save template','保存模板')}</Button>
        <Button tone="quiet" disabled={busy} onClick={()=>{dismiss();setError('');setMessage('');setPage('copy')}}><Copy size={16}/>{L('Save as…','另存为…')}</Button>
        <Button tone="quiet" disabled={busy} onClick={()=>{dismiss();exportTemplate(draft)}}><Download size={16}/>{L('Export JSON','导出 JSON')}</Button>
        {binding?.template&&choice!=='current'&&<Button tone="quiet" disabled={busy} onClick={()=>{dismiss();void act(()=>apply(null))}}><Unlink size={16}/>{L('Unload template','卸载模板')}</Button>}
      </div>
    }</Popover>}
  </div>
  const footer=copying||editing?<><Button tone="quiet" disabled={busy} onClick={()=>{setError('');setPage('preview')}}>
    {editing?L('Cancel edits','取消编辑'):L('Back','返回')}</Button>
    <Button key="submit" tone="primary" type="submit" form={formId} disabled={busy}>{editing?L('Preview changes','预览修改'):L('Save copy','保存副本')}</Button></>:
    showTodo||!draft?null:<>
      <span className="collab-hint">{L('Applies to future messages in this chat. Running agents keep their settings.','仅对本会话的后续输入生效，运行中的 Agent 不受影响。')}</span>
      <Button key="edit" disabled={busy} onClick={()=>{setError('');setMessage('');setPage('edit')}}><Pencil size={15}/>{L('Edit','编辑')}</Button>
      {choice==='current'?<Button disabled={busy} onClick={()=>void act(()=>apply(null))}>{L('Unload template','卸载模板')}</Button>:
        <Button tone="primary" disabled={busy} onClick={()=>void act(()=>apply(draft))}>
          {binding?.template?L('Apply to this chat','应用到当前会话'):L('Load into this chat','加载到当前会话')}</Button>}
    </>
  return <Dialog open title={title} closeLabel={L('Close','关闭')} className={'collab-dialog'+(copying?' is-copy':'')} onClose={closeDialog}
    headerContent={<><span className="collab-heading" aria-hidden="true">{editing?L('Edit template','编辑模板'):copying?L('Save a copy','另存为模板'):title}</span>
      {ready&&page==='preview'&&actions}</>} footer={footer}>
    <input hidden ref={file} type="file" accept=".json,application/json" onChange={event=>{
      const selected=event.currentTarget.files?.[0];event.currentTarget.value='';if(selected)void act(()=>importFile(selected))
    }}/>
    {error&&<div role="alert" className="collab-error">{error} {!ready&&<Button onClick={()=>{setError('');setAttempt(n=>n+1)}}>{L('Retry','重试')}</Button>}</div>}
    {message&&<div role="status" className="collab-message">{message}</div>}
    {!ready?!error&&<p role="status" className="collab-message">{L('Loading templates…','正在加载模板…')}</p>:
      copying&&draft?<form className="collab-detail collab-fields" id={formId} onSubmit={event=>{
        event.preventDefault()
        const data=new FormData(event.currentTarget)
        const result=collaborationTemplateSchema.safeParse({...draft,id:data.get('id'),name:data.get('name'),version:data.get('version')})
        if(!result.success){setError(result.error.issues[0]?.message??L('Invalid template','模板格式无效'));return}
        if(catalog.some(t=>keyOf(t)===keyOf(result.data))){setError(L('Choose a new ID or version for this copy.','请为副本选择新的 ID 或版本。'));return}
        void act(()=>save(result.data))
      }}>
        <label>{L('Name','名称')}<input name="name" defaultValue={draft.name+' '+L('copy','副本')} required/></label>
        <div className="collab-pair">
          <label>{L('Template ID','模板 ID')}<input name="id" defaultValue={draft.id.slice(0,56)+'-copy'} required/></label>
          <label>{L('Version','版本')}<input name="version" defaultValue={draft.version} required/></label>
        </div>
      </form>:draft?<div className="collab-workspace">
        <TemplateNavigation template={draft} section={section} select={setSection} selector={selector}
          editing={editing} count={activeTodo?.steps.length??0} L={L}/>
        {editing?<TemplateEditor template={draft} section={section} select={setSection} L={L} formId={formId} onPreview={value=>preview(value,'draft',section)}/>:
          showTodo?<div className="collab-detail collab-todo"><SharedTodoPanel L={L} template={binding?.template??null} todo={activeTodo}/></div>:
          <TemplatePreview key={section+'-'+choice} template={draft} section={section} L={L}/>}
      </div>:<p className="collab-message">{L('Import a JSON template to get started.','请导入 JSON 模板。')}</p>}
  </Dialog>
}
