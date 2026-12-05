import {useState, type FormEvent} from 'react'
import type {CollaborationTemplate} from '#roppo-harness'
import {collaborationTemplateSchema} from '../../packages/harness/src/contracts/collaboration-template.ts'
import {AssistantRoleFields,readRoleCapabilities} from './assistant-role-fields.tsx'
import {Button} from '../ui/controls.tsx'
import type {Localize} from './composer-commands.tsx'

type Role = CollaborationTemplate['roles'][number]
const read = (data:FormData, key:string) => String(data.get(key) ?? '').trim()

function RoleFields({role, L}: {role:Role; L:Localize}) {
  const prefix='role.'+role.id+'.'
  return <details className="collab-role">
    <summary>{role.name}</summary>
    <div className="collab-fields">
      <label>{L('Role name','角色名称')}<input name={prefix+'name'} defaultValue={role.name}/></label>
      <label>{L('Description','角色说明')}<textarea rows={2} name={prefix+'description'} defaultValue={role.description}/></label>
      <label>{L('Role instructions','角色指令')}<textarea rows={4} name={prefix+'instructions'} defaultValue={role.instructions}/></label>
      <AssistantRoleFields role={role} prefix={prefix} L={L}/>
    </div>
  </details>
}

export function TemplateEditor({template,L,onPreview,onCancel}:{
  template:CollaborationTemplate; L:Localize; onPreview:(value:CollaborationTemplate)=>void; onCancel:()=>void
}) {
  const [error,setError]=useState('')
  function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data=new FormData(event.currentTarget)
    const roles=template.roles.map(role=>{
      const prefix='role.'+role.id+'.'
      const field=(name:string)=>read(data,prefix+name)
      const capabilities=readRoleCapabilities(data,prefix)
      return {...role,...capabilities,name:field('name'),description:field('description'),instructions:field('instructions'),
        skills:capabilities.skills.length||role.skills!==undefined?capabilities.skills:undefined}
    })
    const result=collaborationTemplateSchema.safeParse({...template, roles,
      ...Object.fromEntries(['name','version','description','sharedInstructions','mainInstructions','todoMaintainer'].map(key=>[key,read(data,key)]))})
    if(!result.success){const issue=result.error.issues[0];setError(L('Check field','请检查字段')+' '+issue?.path.join('.')+' · '+issue?.message);return}
    onPreview(result.data)
  }
  return <form className="collab-fields" onSubmit={preview}>
    <div className="collab-pair">
      <label>{L('Template name','模板名称')}<input name="name" defaultValue={template.name} required/></label>
      <label>{L('Version','版本')}<input name="version" defaultValue={template.version} required/></label>
    </div>
    <label>{L('Description','模板说明')}<textarea rows={2} name="description" defaultValue={template.description}/></label>
    <label>{L('Shared instructions','公共指令')}<textarea rows={3} name="sharedInstructions" defaultValue={template.sharedInstructions}/></label>
    <label>{L('Lead agent instructions','主 Agent 指令')}<textarea rows={3} name="mainInstructions" defaultValue={template.mainInstructions}/></label>
    <label>{L('Todo maintainer','Todo 维护者')}<select name="todoMaintainer" defaultValue={template.todoMaintainer}>
      <option value="main">{L('Lead agent','主 Agent')}</option>
      {template.roles.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
    </select></label>
    <h3>{L('Roles','角色')}</h3>
    {template.roles.map(role=><RoleFields key={role.id} role={role} L={L}/>)}
    {error&&<p role="alert">{error}</p>}
    <div className="collab-actions"><Button onClick={onCancel}>{L('Cancel edits','取消编辑')}</Button>
      <Button type="submit" tone="primary">{L('Preview changes','预览修改')}</Button></div>
  </form>
}
