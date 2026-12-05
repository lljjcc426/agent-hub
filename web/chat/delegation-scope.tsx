import { useState } from 'react'
import { Dialog } from '../ui/overlays.tsx'
import type { DelegationGrant } from '../../src/delegation-grant.ts'
import type { Localize } from './composer-commands.tsx'

export function DelegationScope({grant, project, L, onSave, close}:{
  grant?:DelegationGrant; project:boolean; L:Localize; onSave:(grant:DelegationGrant|undefined)=>void; close:()=>void
}){
  const [mode,setMode]=useState(grant?.scope??'default')
  const [paths,setPaths]=useState(grant?.scope==='files'?grant.paths.join('\n'):'')
  const files=[...new Set(paths.split('\n').map(path=>path.trim()).filter(Boolean))]
  const invalid=files.length>24 || files.some(path=>path.length>1000 || path.includes('\\') ||
    path.split('/').some(part=>!part||part==='.'||part==='..'))
  return <Dialog open title={L('Assistant workspace for this message','本条消息的助手工作区')} closeLabel={L('Close','关闭')} onClose={close}>
    <form className="delegation-scope" onSubmit={event=>{
      event.preventDefault()
      onSave(mode==='project'?{scope:'project'}:mode==='files'?{scope:'files',paths:files}:undefined)
      close()
    }}>
      <label><input type="radio" checked={mode==='default'} onChange={()=>setMode('default')}/>{project?L('Use this conversation’s project','沿用会话绑定的项目'):L('Use files assigned by the main agent','使用主 Agent 分派的文件')}</label>
      <label><input type="radio" checked={mode==='project'} onChange={()=>setMode('project')}/>{L('Allow the entire current workspace','授权整个当前工作区')}</label>
      <label><input type="radio" checked={mode==='files'} onChange={()=>setMode('files')}/>{L('Allow only these workspace files','仅授权指定的工作区文件')}</label>
      {mode==='files' && <label>{L('Relative paths, one per line (up to 24)','每行一个工作区相对路径，最多 24 个')}
        <textarea rows={5} value={paths} onChange={e=>setPaths(e.target.value)} placeholder={'src/main.ts\nREADME.md'} aria-invalid={invalid}/>
      </label>}
      <button type="submit" disabled={mode==='files'&&invalid}>{L('Use for this message','应用到本条消息')}</button>
    </form>
  </Dialog>
}
