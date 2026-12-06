import {useLayoutEffect, useRef, useState, type FormEvent} from 'react'
import type {CollaborationTemplate} from '#roppo-harness'
import {collaborationTemplateSchema} from '../../packages/harness/src/contracts/collaboration-template.ts'
import {AssistantRoleFields,readRoleCapabilities} from './assistant-role-fields.tsx'
import {SelectField} from '../ui/controls.tsx'
import {joinInstructions,readInstructions} from './collaboration-instructions.ts'
import {overview} from './collaboration-template-preview.tsx'
import type {Localize} from './composer-commands.tsx'

const read = (data:FormData, key:string) => String(data.get(key) ?? '').trim()
const instructions = (data:FormData, prefix:string) =>
  joinInstructions(read(data,prefix+'instructions'),read(data,prefix+'guidance'))

function PromptFields({text,prefix,L}:{text:string;prefix:string;L:Localize}) {
  const {prompt,guidance}=readInstructions(text)
  return <>
    <label>{L('Role instructions','角色指令')}<textarea rows={8} name={prefix+'instructions'} defaultValue={prompt}/></label>
    <label>{L('Tool suggestions','工具建议')}<textarea rows={4} name={prefix+'guidance'} defaultValue={guidance}
      placeholder={L('Optional suggestions, without changing tool access','选填，不改变可用工具范围')}/></label>
  </>
}

export function TemplateEditor({template,section,select,formId,L,onPreview}:{
  template:CollaborationTemplate; section:string; select:(id:string)=>void; formId:string
  L:Localize; onPreview:(value:CollaborationTemplate)=>void
}) {
  const [error,setError]=useState('')
  const root=useRef<HTMLFormElement>(null)
  useLayoutEffect(()=>{if(root.current)root.current.scrollTop=0},[section,error])
  function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data=new FormData(event.currentTarget)
    const roles=template.roles.map(role=>{
      const prefix='role.'+role.id+'.'
      const capabilities=readRoleCapabilities(data,prefix)
      return {...role,...capabilities,name:read(data,prefix+'name'),description:read(data,prefix+'description'),
        instructions:instructions(data,prefix),skills:capabilities.skills.length||role.skills!==undefined?capabilities.skills:undefined}
    })
    const result=collaborationTemplateSchema.safeParse({...template,roles,mainInstructions:instructions(data,'main.'),
      ...Object.fromEntries(['name','version','description','sharedInstructions','todoMaintainer'].map(key=>[key,read(data,key)]))})
    if(!result.success){
      const issue=result.error.issues[0]
      const [field,index]=issue?.path??[]
      select(field==='mainInstructions'?'main':field==='roles'&&typeof index==='number'?roles[index]?.id??overview:overview)
      setError(L('Check field','请检查字段')+' '+issue?.path.join('.')+' · '+issue?.message)
      return
    }
    onPreview(result.data)
  }
  // Keep inactive fields mounted so switching sections never discards an edit.
  return <form id={formId} ref={root} className="collab-detail" onSubmit={preview}>
    {error&&<p role="alert" className="collab-error">{error}</p>}
    <div className="collab-fields" hidden={section!==overview}>
      <h3>{L('Template settings','模板设置')}</h3>
      <div className="collab-pair">
        <label>{L('Template name','模板名称')}<input name="name" defaultValue={template.name}/></label>
        <label>{L('Version','版本')}<input name="version" defaultValue={template.version}/></label>
      </div>
      <label>{L('Description','模板说明')}<textarea rows={2} name="description" defaultValue={template.description}/></label>
      <div className="collab-field">{L('Todo maintainer','Todo 维护者')}
        <SelectField label={L('Todo maintainer','Todo 维护者')} name="todoMaintainer" defaultValue={template.todoMaintainer}>
          <option value="main">{L('Lead agent','主 Agent')}</option>
          {template.roles.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
        </SelectField>
      </div>
      <label>{L('Shared instructions','公共指令')}<textarea rows={8} name="sharedInstructions" defaultValue={template.sharedInstructions}/></label>
    </div>
    <div className="collab-fields" hidden={section!=='main'}>
      <h3>{L('Lead agent','主 Agent')}</h3>
      <PromptFields text={template.mainInstructions} L={L} prefix="main."/>
    </div>
    {template.roles.map(role=>{
      const prefix='role.'+role.id+'.'
      return <div className="collab-fields" key={role.id} hidden={section!==role.id}>
        <h3>{role.name}</h3>
        <label>{L('Role name','角色名称')}<input name={prefix+'name'} defaultValue={role.name}/></label>
        <label>{L('Description','角色说明')}<textarea rows={2} name={prefix+'description'} defaultValue={role.description}/></label>
        <PromptFields text={role.instructions} prefix={prefix} L={L}/>
        <div className="collab-role-settings"><AssistantRoleFields role={role} prefix={prefix} L={L}/></div>
      </div>
    })}
  </form>
}
