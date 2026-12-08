import {useState} from 'react'
import {Plus,X} from 'lucide-react'
import {GlassButton,GlassModal} from '../lumina/LuminaPrimitives.tsx'
import {InputControl,SelectField,TextAreaField} from '../../ui/controls.tsx'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import {useWorkspaceTransport} from '../workspace-context.tsx'
import type {CanvasTool,Labels} from './FlowCanvas.tsx'

type Schema=FlowDocument['inputs']
export function ParameterFields({schema,change,L}:{schema:Schema;change:(s:Schema)=>void;L:Labels}){
  const {binding}=useWorkspaceTransport()
  const [importing,setImporting]=useState(false),[tools,setTools]=useState<CanvasTool[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState('')
  async function openTools(){
    if(!binding)return
    setImporting(true);setLoading(true);setError('')
    try{setTools((await binding.request<CanvasTool[]>('/api/flows/catalog/tools')).filter(tool=>tool.kind!=='skill'))}
    catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setLoading(false)}
  }
  async function importTool(tool:CanvasTool){
    if(!binding)return
    setLoading(true);setError('')
    try{
      const {schema:toolSchema}=await binding.request<{schema:Schema}>('/api/flows/catalog/tool-schema?'+new URLSearchParams({connection:tool.id,name:tool.name}))
      const properties=toolSchema.properties??{}
      change({...schema,type:'object',properties:{...props,...properties as Record<string,Schema>},
        required:[...new Set([...required.filter(k=>!Object.hasOwn(properties as object,k)),...(toolSchema.required??[]) as string[]])]})
      setImporting(false)
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setLoading(false)}
  }
  const props=(schema.properties??{}) as Record<string,Schema>
  const required=(schema.required??[]) as string[]
  const [edit,setEdit]=useState<string|null>(null)
  const [name,setName]=useState(''),[type,setType]=useState('string'),[description,setDescription]=useState(''),[needed,setNeeded]=useState(true)
  function open(key:string){
    setName(key);setType(String(props[key]?.type??'string'));setDescription(String(props[key]?.description??''));setNeeded(key?required.includes(key):true);setEdit(key)
  }
  function save(){
    const key=name.trim()
    const fields={...props}
    if(edit)delete fields[edit]
    fields[key]={...props[edit??''],type,description}
    change({...schema,type:'object',properties:fields,required:[...required.filter(x=>x!==edit),...(needed?[key]:[])]});setEdit(null)
  }
  return <section className="wf-field"><header className="wf-var-row"><strong>{L('Extraction parameters','提取参数')}</strong><button onClick={openTools}>{L('Import from tool','从工具导入')}</button></header>
    <GlassModal open={importing} title={L('Import from tool','从工具导入')} onClose={()=>setImporting(false)}><div className="wf-dialog-stack">
      {error&&<p role="alert">{error}</p>}{loading&&<p>{L('Loading…','加载中…')}</p>}
      {!loading&&!error&&!tools.length&&<p>{L('No tools connected','暂无已连接的工具')}</p>}
      {tools.map(tool=><GlassButton key={tool.id+':'+tool.name} disabled={loading} onClick={()=>importTool(tool)}>{tool.name} · {tool.id}</GlassButton>)}
    </div></GlassModal>
    {Object.keys(props).map(key=><div className="wf-agent-resource" key={key}><button type="button" onClick={()=>open(key)}>{key} · {String(props[key]?.type)}</button><button aria-label={L('Remove','移除')} onClick={()=>{const fields={...props};delete fields[key];change({...schema,properties:fields,required:required.filter(x=>x!==key)})}}><X size={14}/></button></div>)}
    <GlassButton icon={<Plus size={14}/>} onClick={()=>open('')}>{L('Add parameter','添加提取参数')}</GlassButton>
    <GlassModal open={edit!==null} title={edit?L('Edit parameter','修改提取参数'):L('Add parameter','添加提取参数')} onClose={()=>setEdit(null)}>
      <div className="wf-dialog-stack"><label className="wf-field">{L('Name','名称')}<InputControl autoFocus value={name} onChange={e=>setName(e.target.value)}/></label>
      <label className="wf-field">{L('Type','类型')}<SelectField value={type} onChange={e=>setType(e.target.value)}>{['string','number','integer','boolean','array','object'].map(t=><option key={t}>{t}</option>)}</SelectField></label>
      <label className="wf-field">{L('Description','描述')}<TextAreaField value={description} onChange={e=>setDescription(e.target.value)}/></label>
      <label><input type="checkbox" checked={needed} onChange={e=>setNeeded(e.target.checked)}/> {L('Required','必填')}</label>
      <div className="wf-btn-row wf-btn-row-end"><GlassButton onClick={()=>setEdit(null)}>{L('Cancel','取消')}</GlassButton><GlassButton tone="primary" disabled={!name.trim()||(name.trim()!==edit&&Object.hasOwn(props,name.trim()))} onClick={save}>{edit?L('Apply','应用'):L('Add','添加')}</GlassButton></div></div>
    </GlassModal></section>
}
