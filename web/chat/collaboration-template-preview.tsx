import {useState, type ReactNode} from 'react'
import {ChevronDown, ClipboardList, LayoutList, UserRound, UsersRound} from 'lucide-react'
import type {CollaborationTemplate} from '#roppo-harness'
import {SelectField} from '../ui/controls.tsx'
import type {Localize} from './composer-commands.tsx'
import {readInstructions} from './collaboration-instructions.ts'

// These two keys cannot collide with imported role IDs.
export const overview = '@overview', sharedTodo = '@todo'

export function TemplateNavigation({template,section,select,selector,editing,count,L}:{
  template:CollaborationTemplate; section:string; select:(id:string)=>void; selector:ReactNode
  editing:boolean; count:number; L:Localize
}) {
  const items = [
    {id:overview, name:L('Overview','模板概览'), icon:LayoutList},
    ...(editing ? [] : [{id:sharedTodo,name:L('Shared Todo','共享 Todo'),icon:ClipboardList}]),
    {id:'main',name:L('Lead agent','主 Agent'),icon:UsersRound},
    ...template.roles.map(({id,name})=>({id,name,icon:UserRound})),
  ]
  const label=L('Template sections','模板内容')
  return <nav className="collab-nav" aria-label={label}>
    {selector}
    <SelectField label={label} className="collab-mobile-nav" value={section} onChange={event=>select(event.target.value)}>
      {items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
    </SelectField>
    <div className="collab-nav-list">
      {items.map(({id,name,icon:Icon})=><div key={id}>
        {id==='main'&&<div className="collab-nav-label">{L('Team','协作角色')}</div>}
        <button type="button" aria-current={section===id?'page':undefined} onClick={()=>select(id)} title={name}>
          <Icon size={16} aria-hidden="true"/><span>{name}</span>
          {id===sharedTodo&&count>0&&<small>{count}</small>}
        </button>
      </div>)}
    </div>
  </nav>
}

// Workbook headings are a presentation convention only. Preserve unstructured prompts as plain text.
function Instructions({text}:{text:string}) {
  const [intro,...parts]=text.split(/^【([^【】\r\n]+)】[ \t]*\r?$/m)
  return <div className="collab-instructions">
    {intro?.trim()&&<p>{intro.trim()}</p>}
    {parts.map((title,i)=>i%2===0&&<details key={i}>
      <summary>{title}<ChevronDown size={16} aria-hidden="true"/></summary>
      <p>{parts[i+1]?.trim()}</p>
    </details>)}
  </div>
}

export function TemplatePreview({template,section,L}:{template:CollaborationTemplate;section:string;L:Localize}) {
  const [suggestions,setSuggestions]=useState(false)
  const lead=L('Lead agent','主 Agent')
  const maintainer=template.roles.find(r=>r.id===template.todoMaintainer)?.name??lead
  const role=template.roles.find(r=>r.id===section)
  const general=section===overview
  const instructions=general?template.sharedInstructions:role?.instructions??template.mainInstructions
  const {prompt,guidance}=general?{prompt:instructions,guidance:''}:readInstructions(instructions)
  const model=role?[role.backendId,role.model,role.effort].filter(Boolean).join(' · ')||L('Inherit from parent','沿用父 Agent'):L('Current chat model','当前会话模型')
  const tools=role?.tools
  return <section className="collab-detail collab-preview">
    <div className="collab-title">
      <h3>{general?template.name:role?.name??lead}</h3>
      <span>{general?'v'+template.version:role?.id??'main'}</span>
    </div>
    {general?<p className="collab-description">{template.description}</p>:role&&<p className="collab-description">{role.description}</p>}
    <dl className="collab-facts">
      {general?<><div><dt>{L('On-demand roles','按需调用')}</dt><dd>{L(template.roles.length+' roles',template.roles.length+' 个子角色')}</dd></div>
        <div><dt>{L('Todo maintainer','Todo 维护者')}</dt><dd>{maintainer}</dd></div></>:<>
        <div><dt>{L('Model','模型')}</dt><dd>{model}</dd></div>
        <div><dt>{L('Tool access','工具权限')}</dt><dd>{tools===undefined?L('Inherit authorized tools','沿用已授权工具'):tools.length?L('Restricted to ','仅限 ')+tools.join(', '):L('No tools selected','未选择工具')}</dd></div>
        {!!role?.skills?.length&&<div><dt>Skills</dt><dd>{role.skills.join(', ')}</dd></div>}
      </>}
    </dl>
    {guidance?<div className="collab-reader-tabs">
      <button type="button" aria-pressed={!suggestions} onClick={()=>setSuggestions(false)}>{L('Role instructions','角色指令')}</button>
      <button type="button" aria-pressed={suggestions} onClick={()=>setSuggestions(true)}>{L('Tool suggestions','工具建议')}</button>
    </div>:<h4>{general?L('Shared instructions','公共指令'):L('Role instructions','角色指令')}</h4>}
    {suggestions&&guidance?<Instructions key="tools" text={guidance}/>:prompt?<Instructions key="prompt" text={prompt}/>:
      <p className="collab-description">{L('No instructions configured.','未设置指令。')}</p>}
  </section>
}
