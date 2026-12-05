import {useState} from 'react'
import {reasoningEfforts, type ReasoningEffort} from '../../src/reasoning-effort.ts'
import type {Localize} from './composer-commands.tsx'

type Capabilities = {backendId?:string; model?:string; effort?:ReasoningEffort; tools?:string[]; skills?:string[]}

export function readRoleCapabilities(data:FormData,prefix='') {
  const field=(name:string)=>String(data.get(prefix+name)??'').trim()
  const list=(name:string)=>[...new Set(field(name).split(/[,，\n]/).map(value=>value.trim()).filter(Boolean))]
  return {
    backendId:field('backend')||undefined, model:field('model')||undefined,
    effort:reasoningEfforts.find(value=>value===field('effort')),
    tools:data.has(prefix+'restricted')?list('tools'):undefined, skills:list('skills'),
  }
}

/** The standalone profile editor supplies its backend catalog; imported chat roles may refer to another environment. */
export function AssistantRoleFields({role,prefix='',backends,L}: {
  role:Capabilities; prefix?:string; backends?:readonly {id:string;label:string}[]; L:Localize
}) {
  const [restricted,setRestricted]=useState(role.tools!==undefined)
  const inherit=L('Inherit from parent','沿用父 Agent')
  return <>
    <label className="template-field">{L('Backend','模型后端')}{backends?
      <select name={prefix+'backend'} defaultValue={role.backendId??''}><option value="">{inherit}</option>
        {backends.map(backend=><option key={backend.id} value={backend.id}>{backend.label}</option>)}</select>
      :<input name={prefix+'backend'} defaultValue={role.backendId} placeholder={inherit}/>}</label>
    <label className="template-field">{L('Model','模型')}<input name={prefix+'model'} defaultValue={role.model} placeholder={inherit}/></label>
    <label className="template-field">{L('Reasoning effort','推理强度')}<select name={prefix+'effort'} defaultValue={role.effort??''}>
      <option value="">{inherit}</option>{reasoningEfforts.map(effort=><option key={effort}>{effort}</option>)}</select></label>
    <label className="role-tools-check"><input type="checkbox" name={prefix+'restricted'} checked={restricted}
      onChange={event=>setRestricted(event.target.checked)}/>{L('Restrict allowed tools','限定可用工具')}</label>
    {restricted&&<label className="template-field">{L('Tool IDs, separated by commas','工具 ID，用逗号分隔')}
      <input name={prefix+'tools'} defaultValue={role.tools?.join(', ')} placeholder="direct_read, direct_search"/></label>}
    <label className="template-field">{L('Skill names or IDs, separated by commas','Skills 名称或 ID，用逗号分隔')}
      <input name={prefix+'skills'} defaultValue={role.skills?.join(', ')}/></label>
  </>
}
