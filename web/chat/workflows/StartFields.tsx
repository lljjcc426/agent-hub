import {useState} from 'react'
import {Pencil, Plus, Trash2} from 'lucide-react'
import {GlassButton, GlassIconButton, GlassModal} from '../lumina/LuminaPrimitives.tsx'
import {InputControl, SelectField, TextAreaField} from '../../ui/controls.tsx'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'

type Schema = FlowDocument['inputs']
type FieldKind = keyof typeof kinds
const kinds = {
  text: ['Text','文本'], paragraph: ['Paragraph','段落'], select: ['Select','下拉选项'],
  number: ['Number','数字'], boolean: ['Checkbox','复选框'], file: ['Single file','单文件'],
  files: ['File list','文件列表'], object: ['JSON','JSON'],
} as const
function kindOf(field:Schema):FieldKind {
  if (field.title === 'File') return 'file'
  if (field.title === 'Array[File]') return 'files'
  if (field.enum) return 'select'
  if (field.$comment === 'paragraph') return 'paragraph'
  if (field.type === 'integer') return 'number'
  if (field.type === 'number' || field.type === 'boolean' || field.type === 'object') return field.type
  return 'text'
}
export function StartFields({schema,change,L}:{schema:Schema;change:(s:Schema)=>void;L:Labels}) {
  const fields=(schema.properties??{}) as Record<string,Schema>
  const required=(schema.required??[]) as string[]
  const [editing,setEditing]=useState<string|null>(null)
  const [name,setName]=useState(''),[label,setLabel]=useState(''),[kind,setKind]=useState<FieldKind>('text')
  const [choices,setChoices]=useState(''),[length,setLength]=useState(''),[initial,setInitial]=useState('')
  const [needed,setNeeded]=useState(true),[hidden,setHidden]=useState(false),[error,setError]=useState('')
  function open(key:string) {
    const field=fields[key]??{}
    setEditing(key);setName(key);setLabel(String(field.description??''));setKind(kindOf(field))
    setChoices(Array.isArray(field.enum)?field.enum.join('\n'):'');setLength(String(field.maxLength??''))
    setInitial(field.default===undefined?'':typeof field.default==='string'?field.default:JSON.stringify(field.default))
    setNeeded(!key||required.includes(key));setHidden(field.readOnly===true);setError('')
  }
  function remove(key:string) {
    const properties={...fields};delete properties[key]
    change({...schema,properties,required:required.filter(v=>v!==key)})
  }
  function save() {
    const key=name.trim()
    if(!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key)||editing!==key&&Object.hasOwn(fields,key)){
      setError(L('Choose a unique variable name with letters, numbers or underscores.','变量名可用字母、数字和下划线，不能重复或以数字开头。'));return
    }
    const original=fields[editing??'']
    const field:Schema=original&&kindOf(original)===kind?{...original}:{}
    const file={type:'object',title:'File',properties:{name:{type:'string'},data:{type:'string'}},required:['name','data']}
    if(kind==='file')Object.assign(field,file)
    else if(kind==='files')Object.assign(field,{type:'array',title:'Array[File]',items:file})
    else field.type=['text','paragraph','select'].includes(kind)?'string':kind
    if(kind==='paragraph')field.$comment='paragraph'
    if(kind==='select') {
      field.enum=Array.from(new Set(choices.split('\n').map(s=>s.trim()).filter(Boolean)))
      if(!field.enum.length){setError(L('Add at least one option.','请至少添加一个选项。'));return}
    }
    if(label.trim())field.description=label.trim()
    else delete field.description
    if(length&&['text','paragraph'].includes(kind))field.maxLength=Number(length)
    else delete field.maxLength
    if(initial!==''&&kind!=='file'&&kind!=='files'){
      if(['object','number','boolean'].includes(kind)){
        try{field.default=JSON.parse(initial)}catch{setError(L('Check the default value.','请检查默认值的格式。'));return}
        if(typeof field.default!==kind || kind==='object'&&(!field.default||Array.isArray(field.default))){
          setError(L('The default must match the field type.','默认值需要符合字段类型。'));return
        }
      }else field.default=initial
      if(Array.isArray(field.enum)&&!field.enum.some(value=>value===field.default)||typeof field.default==='string'&&typeof field.maxLength==='number'&&field.default.length>field.maxLength){
        setError(L('The default must meet the field constraints.','默认值需要符合字段限制。'));return
      }
    }else delete field.default
    if(hidden&&field.default===undefined){setError(L('Provide a default for the hidden field.','隐藏字段需要填写默认值。'));return}
    if(hidden)field.readOnly=true
    else delete field.readOnly
    const properties=Object.fromEntries(Object.entries(fields).map(([k,v])=>k===editing?[key,field]:[k,v]))
    properties[key]=field
    change({...schema,type:'object',properties,required:[...required.filter(k=>k!==editing),...(needed?[key]:[])]})
    setEditing(null)
  }
  return <section className="wf-input-fields"><header><strong>{L('Input fields','输入字段')}</strong><GlassIconButton label={L('Add input field','添加输入字段')} onClick={()=>open('')}><Plus size={15}/></GlassIconButton></header>
    {Object.entries(fields).map(([key,field])=><div className="wf-input-row" key={key}><button onClick={()=>open(key)}>{key} <small>{kinds[kindOf(field)][1]}{required.includes(key)?' *':''}</small></button><GlassIconButton label={L('Edit field','编辑字段')} onClick={()=>open(key)}><Pencil size={13}/></GlassIconButton><GlassIconButton label={L('Remove field','移除字段')} onClick={()=>remove(key)}><Trash2 size={13}/></GlassIconButton></div>)}
    <GlassModal open={editing!==null} title={editing?L('Edit variable','编辑变量'):L('Add variable','添加变量')} onClose={()=>setEditing(null)}>
      <form className="wf-dialog-stack" onSubmit={e=>{e.preventDefault();save()}}>
        <label className="wf-field">{L('Field type','字段类型')}<SelectField value={kind} onChange={e=>{setKind(e.target.value as FieldKind);setInitial('');setHidden(false)}}>{Object.entries(kinds).map(([k,[en,zh]])=><option key={k} value={k}>{L(en,zh)}</option>)}</SelectField></label>
        <label className="wf-field">{L('Variable name','变量名称')}<InputControl autoFocus value={name} required onChange={e=>setName(e.target.value)}/></label>
        <label className="wf-field">{L('Display name','显示名称')}<InputControl value={label} onChange={e=>setLabel(e.target.value)}/></label>
        {kind==='select'&&<label className="wf-field">{L('Options (one per line)','选项（每行一个）')}<TextAreaField value={choices} onChange={e=>setChoices(e.target.value)}/></label>}
        {['text','paragraph'].includes(kind)&&<label className="wf-field">{L('Maximum length','最大长度')}<InputControl type="number" min={1} value={length} onChange={e=>setLength(e.target.value)}/></label>}
        {!['file','files'].includes(kind)&&<label className="wf-field">{L('Default value','默认值')}<TextAreaField rows={2} value={initial} onChange={e=>setInitial(e.target.value)}/></label>}
        <label><input type="checkbox" checked={needed} onChange={e=>setNeeded(e.target.checked)}/> {L('Required','必填')}</label>
        {!['file','files'].includes(kind)&&<label><input type="checkbox" checked={hidden} onChange={e=>setHidden(e.target.checked)}/> {L('Hide and prefill','隐藏并预填')}</label>}
        {error&&<p role="alert">{error}</p>}
        <div className="wf-btn-row wf-btn-row-end"><GlassButton type="button" onClick={()=>setEditing(null)}>{L('Cancel','取消')}</GlassButton><GlassButton type="submit" tone="primary">{L('Save','保存')}</GlassButton></div>
      </form>
    </GlassModal></section>
}
