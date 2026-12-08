import {AssignmentFields} from './AssignmentFields.tsx'
import {HttpFields} from './HttpFields.tsx'
import {aggregateSource,listSource} from './list-operation.ts'
import {ParameterFields} from './ParameterFields.tsx'
import {useState} from 'react'
import {Braces,ChevronDown,Plus,Search,X} from 'lucide-react'
import {Popover} from '../../ui/overlays.tsx'
import {InputControl, SelectField, TextAreaField} from '../../ui/controls.tsx'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'

type Values = FlowDocument['inputs']
function refPath(value:unknown) {
  return value && typeof value === 'object' && '$ref' in value ? String(value.$ref) : ''
}
export function VariableSelect({value,refs,change,L}:{value:unknown;refs:string[];change:(path:string)=>void;L:Labels}) {
  const path=refPath(value)
  const [query,setQuery]=useState('')
  const title=(ref:string)=>ref.replace('$.inputs',L('User input','用户输入')).replace('$.steps.','').replace('.outputs',L(' · output',' · 输出')).replace('$.sys.','sys.')
  const options=Array.from(new Set([...refs,...(path?[path]:[])]))
  return <div className="wf-var-picker" onClickCapture={e=>{
    if((e.target as Element).closest('button[aria-haspopup]'))setQuery('')
  }}><Popover label={L('Set variable','设置变量值')} trigger={<><Braces size={13}/><span>{path?title(path):L('Set variable','设置变量值')}</span><ChevronDown size={12}/></>}>
    {dismiss=><div className="wf-var-options"><div><Search size={13}/><input aria-label={L('Search variables','搜索变量')} placeholder={L('Search variables','搜索变量')} value={query} onChange={e=>setQuery(e.target.value)}/></div>
      {options.filter(ref=>(ref+title(ref)).toLowerCase().includes(query.toLowerCase())).map(ref=><button type="button" key={ref} aria-pressed={ref===path} onClick={()=>{change(ref);dismiss()}}>{title(ref)}</button>)}
    </div>}
  </Popover></div>
}
export function NamedVariables({values,change,refs,L,input=false}:{input?:boolean;values:Values;change:(values:Values)=>void;refs:string[];L:Labels}) {
  const entries=Object.entries(values)
  return <div className="wf-field"><strong>{input?L('Input variables','输入变量'):L('Output variables','输出变量')}</strong>
    {entries.map(([key,value],i)=><div className="wf-var-row" key={i}>
      <InputControl aria-label={L('Variable name','变量名')} defaultValue={key} key={key} onBlur={e=>{
        const name=e.target.value.trim()
        if(!name || name!==key && Object.hasOwn(values,name)){e.target.value=key;return}
        change(Object.fromEntries(entries.map(([k,v])=>[k===key?name:k,v])))
      }}/>
      <VariableSelect value={value} refs={refs} L={L} change={path=>change({...values,[key]:{$ref:path}})}/>
      <button type="button" aria-label={L('Remove variable','移除变量')} onClick={()=>change(Object.fromEntries(entries.filter(([k])=>k!==key)))}><X size={14}/></button>
    </div>)}
    <button type="button" className="lg-pill-btn" onClick={()=>{
      let i=1
      const prefix=input?'arg':'result'
      while(Object.hasOwn(values,prefix+i)) i++
      change({...values,[prefix+i]:{$ref:refs[0]??'$.inputs'}})
    }}><Plus size={13}/>{L('Add variable','添加变量')}</button>
  </div>
}
export function NodeFields({types,block,values,schema,change,updateSchema,refs,L}:{types:Record<string,string>;block:FlowBlock;values:Values;schema:Values;change:(values:Values)=>void;updateSchema:(schema:Values)=>void;refs:string[];L:Labels}) {
  const kind='variant' in block ? block.variant : undefined
  const field=(key:string,label:string,type='text')=><label className="wf-field">{label}<InputControl type={type} min={type==='number'?1:undefined} value={String(values[key]??'')} onChange={e=>change({...values,[key]:type==='number'?Number(e.target.value):e.target.value})}/></label>
  const variable=(key:string,label:string)=><label className="wf-field">{label}<VariableSelect refs={refs} value={values[key]} L={L} change={path=>change({...values,[key]:{$ref:path}})}/></label>
  if(kind==='template')return <NamedVariables input values={values} change={change} refs={refs} L={L}/>
  if(kind==='output') return <NamedVariables values={values} change={change} refs={refs} L={L}/>
  if(kind==='aggregate'){
    const grouped=!!values.groups
    const groups:Record<string,Values[string][]> = grouped ? values.groups as Record<string,Values[string][]> : {output:Array.isArray(values.values)?values.values:[]}
    const canGroup=block.type==='code'&&block.source===aggregateSource
    function setGroups(next:typeof groups,enable=grouped){
      change(enable?{groups:next}:{values:Object.values(next)[0]??[]})
      if(canGroup){
        const names=enable?Object.keys(next):['output']
        updateSchema({type:'object',properties:Object.fromEntries(names.map(name=>[name,{}])),required:names})
      }
    }
    return <>{Object.entries(groups).map(([name,sources])=><section className="wf-field" key={name}>
      {grouped?<div className="wf-var-row"><InputControl aria-label={L('Group name','分组名称')} defaultValue={name} onBlur={e=>{
        const label=e.target.value.trim()
        if(!label || Object.hasOwn(groups,label)){e.target.value=name;return}
        setGroups(Object.fromEntries(Object.entries(groups).map(([key,v])=>[key===name?label:key,v])))
      }}/>{Object.keys(groups).length>1&&<button aria-label={L('Delete group','删除分组')} onClick={()=>setGroups(Object.fromEntries(Object.entries(groups).filter(([key])=>key!==name)))}><X size={14}/></button>}</div>:<strong>{L('Variable assignment','变量赋值')}</strong>}
      {sources.map((source,i)=><div className="wf-var-row" key={i}><VariableSelect L={L} refs={refs} value={source} change={path=>setGroups({...groups,[name]:sources.map((v,j)=>i===j?{$ref:path}:v)})}/><button onClick={()=>setGroups({...groups,[name]:sources.filter((_,j)=>j!==i)})} aria-label={L('Remove','移除')}><X size={14}/></button></div>)}
      <VariableSelect L={L} refs={refs} value="" change={path=>setGroups({...groups,[name]:[...sources,{$ref:path}]})}/>
    </section>)}
    {grouped&&<button className="wf-branch-add" onClick={()=>{
      let i=1
      while(Object.hasOwn(groups,'Group'+i))i++
      setGroups({...groups,['Group'+i]:[]})
    }}><Plus size={14}/>{L('Add group','添加分组')}</button>}
    {canGroup&&<div className="wf-list-option"><label>{L('Aggregation grouping','聚合分组')}<input role="switch" type="checkbox" checked={grouped} onChange={e=>setGroups({Group1:Object.values(groups)[0]??[]},e.target.checked)}/></label></div>}</>
  }
  if(kind==='assign'&&Array.isArray(values.assignments))return <AssignmentFields values={values} refs={refs} types={types} change={change} L={L}/>
  if(kind==='assign') {
    const targets=refs.filter(ref=>ref.startsWith('$.loop.variables.')).map(ref=>ref.slice('$.loop.variables.'.length))
    return <>{targets.length?<label className="wf-field">{L('Target variable','目标变量')}<SelectField value={String(values.name??'')} onChange={e=>change({...values,name:e.target.value})}>
      {!targets.includes(String(values.name))&&<option value={String(values.name??'')}>{L('Select loop variable','选择循环变量')}</option>}
      {targets.map(name=><option key={name} value={name}>{name}</option>)}</SelectField></label>:field('name',L('Target variable','目标变量名'))}
      {variable('value',L('Assign value from','赋值来源'))}</>
  }
  if(kind==='list'){
    const structured=block.type==='code' && block.source===listSource
    const operators=[['contains','包含'],['notContains','不包含'],['startsWith','开始是'],['endsWith','结束是'],['eq','等于'],['ne','不等于'],['in','属于'],['notIn','不属于'],['empty','为空'],['notEmpty','不为空'],['lt','<'],['lte','≤'],['gt','>'],['gte','≥']]
    const attributes=[['','值'],['name','文件名'],['type','文件类型'],['extension','扩展名'],['mime_type','MIME 类型'],['size','大小'],['url','URL'],['transfer_method','传输方式']]
    const attribute=(key:string)=><SelectField aria-label={L('Attribute','属性')} value={String(values[key]??'')} onChange={e=>change({...values,[key]:e.target.value})}>{attributes.map(([value,title])=><option key={value} value={value}>{L(value||'Value',title!)}</option>)}</SelectField>
    const filterFields=structured?<>{attribute('filterKey')}<SelectField aria-label={L('Filter operator','过滤方式')} value={String(values.operator??'contains')} onChange={e=>change({...values,operator:e.target.value})}>{operators.map(([op,title])=><option value={op} key={op}>{L(op!,title!)}</option>)}</SelectField>{!['empty','notEmpty'].includes(String(values.operator))&&field('filter',L('Value','比较值'))}</>:field('filter',L('Contains','包含文字'))
    const option=(key:string,label:string,enabled:boolean,initial:string|number,content:React.ReactNode)=><div className="wf-list-option">
      <label>{label}<input type="checkbox" checked={enabled} onChange={e=>{
        const next={...values}
        if(e.target.checked)next[key]=initial
        else delete next[key]
        change(next)
      }}/></label>{enabled&&content}</div>
    return <>{variable('items',L('Input variable','输入变量 · Array'))}
      {option('filter',L('Filter','过滤条件'),Object.hasOwn(values,'filter'),'',filterFields)}
      {option('nth',L('Pick item','取第 N 项'),Object.hasOwn(values,'nth'),1,field('nth',L('Item number (starting at 1)','序号（从 1 开始）'),'number'))}
      {option('limit',L('First N items','取前 N 项'),Object.hasOwn(values,'limit'),10,field('limit',L('Number of items','条数'),'number'))}
      {option('order',L('Sort','排序'),Object.hasOwn(values,'order'),'ascending',<>{structured&&attribute('orderKey')}<SelectField value={String(values.order)} onChange={e=>change({...values,order:e.target.value})}>
        <option value="original">{L('Original','原顺序')}</option><option value="ascending">{L('Ascending','升序')}</option><option value="descending">{L('Descending','降序')}</option></SelectField></>)}
      {structured&&<details><summary>{L('Output variables','输出变量')}</summary><p>result · {L('Filtered list','过滤结果')}</p><p>first_record · {L('First record','第一条记录')}</p><p>last_record · {L('Last record','最后一条记录')}</p></details>}
    </>
  }
  if(kind==='document') return <>{variable('file',L('Document variable','输入文件 · 单个文件或文件列表'))}<small>PDF · DOC · DOCX · PPT · PPTX · XLS · XLSX · ODT · EPUB · EML · MSG · HTML · HTM · MD · MDX · MARKDOWN · PROPERTIES · TXT · CSV · JSON · XML · VTT</small><details><summary>{L('Output variables','输出变量')}</summary><p>text · {L('Extracted text','提取的文本')}</p></details></>
  if(kind==='http')return <HttpFields values={values} change={change} L={L}/>
  if(kind==='agent' && block.type==='llm')return variable('query',L('Query','输入变量'))
  if(kind==='agent' || kind==='knowledge' || kind==='agentKnowledge') return <>
    {variable('query',L('Query variable','查询变量'))}
    {kind!=='agent' && <>{field('dataset',L('Knowledge base','知识库'))}{field('top_k',L('Top K results','召回条数'),'number')}</>}
    {kind!=='knowledge' && <><label className="wf-field">{L('Instruction','指令')}<TextAreaField rows={4} value={String(values.instruction??'')} onChange={e=>change({...values,instruction:e.target.value})}/></label>{field('max_iterations',L('Max iterations','最大迭代次数'),'number')}</>}
  </>
  const props=(schema.properties??{}) as Record<string,Values>
  if(kind==='classifier') {
    const names=(props.class_name?.enum??[]) as string[]
    const subjects=(props.class_name?.oneOf??[]) as {const:string;description?:string}[]
    const classes=names.map(name=>({const:name,description:subjects.find(item=>item.const===name)?.description??''}))
    function saveClasses(next:typeof classes) {
      updateSchema({...schema,properties:{...props,class_name:{type:'string',enum:next.map(item=>item.const),oneOf:next}}})
    }
    return <>{variable('query',L('Input variable','输入变量'))}<section className="wf-field"><strong>{L('Classes','分类')}</strong>
      {classes.map((item,i)=><div className="wf-class-entry" key={item.const}>
        <div><input aria-label={L('Class name','分类标题')} defaultValue={item.const} readOnly
          title={L('Double-click to rename','双击分类标题以重命名')} onDoubleClick={e=>{e.currentTarget.readOnly=false;e.currentTarget.select()}}
          onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
          onBlur={e=>{const input=e.currentTarget,name=input.value.trim();input.readOnly=true
            if(!name||names.includes(name)){input.value=item.const;return}
            saveClasses(classes.map((c,j)=>i===j?{...c,const:name}:c))
          }}/>
          <button aria-label={L('Remove class','删除分类')} disabled={classes.length<=1} onClick={()=>saveClasses(classes.filter((_,j)=>j!==i))}><X size={13}/></button>
        </div>
        <TextAreaField aria-label={L('Class topic','分类主题')+' '+(i+1)} rows={3} placeholder={L('Enter the topic here','在这里输入你的主题内容')}
          value={item.description} onChange={e=>saveClasses(classes.map((c,j)=>i===j?{...c,description:e.target.value}:c))}/>
      </div>)}
      <button className="wf-branch-add" onClick={()=>{let n=classes.length+1;const prefix=L('Class ','类别 ')
        while(names.includes(prefix+n))n++
        saveClasses([...classes,{const:prefix+n,description:''}])
      }}><Plus size={13}/>{L('Add class','添加分类')}</button></section></>
  }
  if(kind==='parameters')return <>{variable('query',L('Source text','输入文本'))}<ParameterFields schema={schema} change={updateSchema} L={L}/></>
  return null
}
