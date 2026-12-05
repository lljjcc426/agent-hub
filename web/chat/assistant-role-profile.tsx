import { useState } from 'react'
import { reasoningEfforts } from '../../src/reasoning-effort.ts'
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
  const [limitTools,setLimitTools]=useState(manifest.tools!==undefined)
  const [effort,setEffort]=useState<AssistantTemplateProfile['effort']>(manifest.effort)
  const split=(value:FormDataEntryValue|null)=>[...new Set(String(value ?? '').split(/[,，\n]/).map(s=>s.trim()).filter(Boolean))]
  if (!edit) return <button type="button" disabled={busy} onClick={()=>setEdit(true)}>{L('Customize sub-agent role','自定义子 Agent 角色')}</button>
  return <form className="template-create" onSubmit={async event=>{
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const read=(key:string)=>String(fields.get(key) ?? '').trim()
    await preview({id:read('id'),version:read('version'),instructions:read('instructions'),
      backendId:read('backend') || undefined,model:read('model') || undefined,effort,
      tools:limitTools?split(fields.get('tools')):undefined,skills:split(fields.get('skills'))})
  }}>
    <label className="template-field">{L('Role ID','角色 ID')}<input name="id" defaultValue={(manifest.id.slice(0,54)+'-custom')} required pattern="[a-z][a-z0-9_-]*" maxLength={64}/></label>
    <label className="template-field">{L('Version','版本')}<input name="version" defaultValue={manifest.version} required/></label>
    <label className="template-field">{L('Role instructions','角色指令')}<textarea name="instructions" defaultValue={manifest.instructions} required maxLength={32000}/></label>
    <label className="template-field">{L('Backend','模型后端')}<select name="backend" defaultValue={manifest.backendId ?? ''}>
      <option value="">{L('Inherit from parent','沿用父 Agent')}</option>
      {backends.map(b=><option key={b.id} value={b.id}>{b.label}</option>)}
    </select></label>
    <label className="template-field">{L('Model','模型')}<input name="model" defaultValue={manifest.model} placeholder={L('Inherit from parent','沿用父 Agent')}/></label>
    <label className="template-field">{L('Reasoning effort','推理强度')}<select value={effort ?? ''} onChange={e=>setEffort(reasoningEfforts.find(v=>v===e.target.value))}>
      <option value="">{L('Inherit from parent','沿用父 Agent')}</option>
      {reasoningEfforts.map(v=><option key={v} value={v}>{v}</option>)}
    </select></label>
    <label><input type="checkbox" checked={limitTools} onChange={e=>setLimitTools(e.target.checked)}/> {L('Restrict allowed tools','限定可用工具')}</label>
    {limitTools && <label className="template-field">{L('Tool IDs, separated by commas','工具 ID，用逗号分隔')}<input name="tools" defaultValue={manifest.tools?.join(', ')} placeholder="direct_read, direct_search"/></label>}
    <label className="template-field">{L('Skill names or IDs, separated by commas','Skills 名称或 ID，用逗号分隔')}<input name="skills" defaultValue={manifest.skills?.join(', ')}/></label>
    <div className="templates-actions"><button type="button" onClick={()=>setEdit(false)}>{L('Cancel','取消')}</button>
      <button type="submit" disabled={busy}>{L('Preview role','预览角色')}</button></div>
  </form>
}
