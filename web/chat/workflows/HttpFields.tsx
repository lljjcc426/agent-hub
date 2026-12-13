import {useState} from 'react'
import {Plus,X} from 'lucide-react'
import {InputControl,SelectField,TextAreaField} from '../../ui/controls.tsx'
import {GlassButton,GlassModal} from '../lumina/LuminaPrimitives.tsx'
import {importHttpCurl} from '../../../src/flow-http-request.ts'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'
type Values=FlowDocument['inputs']
type Row={key:string;value:string}
function Rows({label,rows,change,L}:{label:string;rows:Row[];change:(rows:Row[])=>void;L:Labels}){
  return <section className="wf-field"><header className="wf-var-row"><strong>{label}</strong><button aria-label={L('Add ','添加 ')+label} onClick={()=>change([...rows,{key:'',value:''}])}><Plus size={13}/></button></header>
    {rows.map((row,i)=><div className="wf-var-row" key={i}>{(['key','value'] as const).map(k=><InputControl key={k} aria-label={label+' '+k} placeholder={k==='key'?L('Key','键'):L('Value','值')}
      value={row[k]} onChange={e=>change(rows.map((v,j)=>i===j?{...v,[k]:e.target.value}:v))}/>)}
      <button aria-label={L('Remove row','删除行')} onClick={()=>change(rows.filter((_,j)=>j!==i))}><X size={13}/></button></div>)}</section>
}
export function HttpFields({values,change,L}:{values:Values;change:(v:Values)=>void;L:Labels}){
  const [open,setOpen]=useState(false),[curl,setCurl]=useState(''),[error,setError]=useState('')
  const [headers,setHeaders]=useState<Row[]>(()=>Object.entries(values.headers??{}).map(([key,v])=>({key,value:String(v)})))
  const auth=(values.auth??{kind:'none',value:''}) as {kind:string;key?:string;value?:string}
  const bodyType=String(values.bodyType??(values.body?'raw':'none'))
  return <div className="wf-inspector-stack"><section className="wf-field"><header className="wf-var-row"><strong>API</strong><button onClick={()=>{setCurl('');setError('');setOpen(true)}}>{L('Import cURL','导入 cURL')}</button></header>
    <div className="wf-var-row"><SelectField aria-label={L('Method','请求方法')} value={String(values.method??'GET')} onChange={e=>change({...values,method:e.target.value})}>
      {['GET','POST','HEAD','PATCH','PUT','DELETE','OPTIONS'].map(method=><option key={method}>{method}</option>)}</SelectField>
      <InputControl aria-label="URL" placeholder={L('Enter URL','输入 URL')} value={String(values.url??'')} onChange={e=>change({...values,url:e.target.value})}/></div>
    <label>{L('Authorization','鉴权')}<SelectField value={auth.kind} onChange={e=>change({...values,auth:{...auth,kind:e.target.value}})}>
      <option value="none">{L('None','无')}</option><option value="bearer">Bearer</option><option value="basic">Basic</option><option value="custom">{L('Custom header','自定义请求头')}</option></SelectField></label>
    {auth.kind==='custom'&&<InputControl aria-label={L('Header name','请求头名称')} value={auth.key??''} onChange={e=>change({...values,auth:{...auth,key:e.target.value}})}/>}
    {auth.kind!=='none'&&<InputControl aria-label={L('Credential','凭据')} type="password" value={auth.value??''} onChange={e=>change({...values,auth:{...auth,value:e.target.value}})}/>}</section>
    <Rows label="HEADERS" rows={headers} L={L} change={next=>{setHeaders(next);change({...values,headers:Object.fromEntries(next.filter(r=>r.key).map(r=>[r.key,r.value]))})}}/>
    <Rows label="PARAMS" rows={(values.params??[]) as Row[]} L={L} change={params=>change({...values,params})}/>
    <section className="wf-field"><strong>BODY</strong><SelectField value={bodyType} onChange={e=>change({...values,bodyType:e.target.value})}>
      {['none','x-www-form-urlencoded','JSON','raw'].map(type=><option key={type}>{type}</option>)}</SelectField>
      {bodyType!=='none'&&<TextAreaField rows={4} aria-label={L('Request body','请求正文')} value={typeof values.body==='string'?values.body:JSON.stringify(values.body??'')} onChange={e=>change({...values,body:e.target.value})}/>}</section>
    <GlassModal open={open} title={L('Import cURL','导入 cURL')} onClose={()=>setOpen(false)}><div className="wf-dialog-stack"><TextAreaField rows={7} value={curl} placeholder="curl …" onChange={e=>setCurl(e.target.value)}/>
      {error&&<p role="alert">{error}</p>}<div className="wf-btn-row wf-btn-row-end"><GlassButton onClick={()=>setOpen(false)}>{L('Cancel','取消')}</GlassButton><GlassButton disabled={!curl.trim()} onClick={()=>{
        try{const req=importHttpCurl(curl);change(req);setHeaders(Object.entries(req.headers).map(([key,value])=>({key,value})));setOpen(false)}catch(e){setError(e instanceof Error?e.message:String(e))}
      }}>{L('Save','保存')}</GlassButton></div></div></GlassModal></div>
}
