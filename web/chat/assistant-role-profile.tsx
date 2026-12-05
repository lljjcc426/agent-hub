import { useState } from 'react'
import {AssistantRoleFields,readRoleCapabilities} from './assistant-role-fields.tsx'
import type { AssistantTemplateProfile, WorkerTemplate } from '../../src/worker-templates.ts'

interface Props {
  manifest: WorkerTemplate
  backends: readonly {id:string;label:string}[]
  busy: boolean
  preview: (profile:AssistantTemplateProfile)=>Promise<void>
  L: (en:string,zh:string)=>string
}

export function AssistantRoleProfile({manifest,backends,busy,preview,L}:Props) {
  const [edit,setEdit]=useState(false)
  if (!edit) return <button type="button" disabled={busy} onClick={()=>setEdit(true)}>{L('Customize sub-agent role','自定义子 Agent 角色')}</button>
  return <form className="template-create" onSubmit={async event=>{
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const read=(key:string)=>String(fields.get(key) ?? '').trim()
    await preview({id:read('id'),version:read('version'),instructions:read('instructions'),
      ...readRoleCapabilities(fields)})
  }}>
    <label className="template-field">{L('Role ID','角色 ID')}<input name="id" defaultValue={(manifest.id.slice(0,54)+'-custom')} required pattern="[a-z][a-z0-9_-]*" maxLength={64}/></label>
    <label className="template-field">{L('Version','版本')}<input name="version" defaultValue={manifest.version} required/></label>
    <label className="template-field">{L('Role instructions','角色指令')}<textarea name="instructions" defaultValue={manifest.instructions} required maxLength={32000}/></label>
    <AssistantRoleFields role={manifest} backends={backends} L={L}/>
    <div className="templates-actions"><button type="button" onClick={()=>setEdit(false)}>{L('Cancel','取消')}</button>
      <button type="submit" disabled={busy}>{L('Preview role','预览角色')}</button></div>
  </form>
}
