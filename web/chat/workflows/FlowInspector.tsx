import {useEffect,useState} from 'react'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import {validateGraphSemantics} from '../../../src/flow-graph-shared.ts'

type Labels=(en:string,zh:string)=>string
export function FlowInspector({block,document,apply,validateSource,L}:{block:FlowBlock;document:FlowDocument;apply:(value:unknown)=>Promise<void>;validateSource:(source:string)=>Promise<{error?:{message:string;line:number}}> ;L:Labels}){
  const [fields,setFields]=useState<Record<string,string>>(()=>Object.fromEntries(Object.entries(block)
    .map(([key,value])=>[key,typeof value==='string'?value:JSON.stringify(value,null,2)])))
  const [key,setKey]=useState(''),[error,setError]=useState('')
  const [syntax,setSyntax]=useState('')
  useEffect(()=>{
    if(fields.source===undefined)return
    const source=fields.source
    let current=true
    const timer=setTimeout(()=>void validateSource(source).then(({error})=>{
      if(current)setSyntax(error?L('Line ','第 ')+error.line+' · '+error.message:'')
    }).catch(e=>{if(current)setSyntax(String(e))}),300)
    return ()=>{current=false;clearTimeout(timer)}
  },[fields.source,validateSource])
  const refs=validateGraphSemantics(document,block.id).availableRefs
  const update=(name:string,value:string)=>setFields(previous=>({...previous,[name]:value}))
  return <fieldset><legend>{block.id}</legend>{Object.entries(block).filter(([name])=>!['id','type','steps','branches','try','catch','finally','body','default'].includes(name)).map(([name])=>
    <label key={name}>{name}<textarea value={fields[name]} onChange={e=>update(name,e.target.value)}/></label>)}
    {'inputBindings' in block&&<><label>{L('Input key','输入字段')}<input value={key} onChange={e=>setKey(e.target.value)}/></label>
      <select disabled={!key} aria-label={L('Output reference','输出引用')} value="" onChange={e=>{
        try{update('inputBindings',JSON.stringify({...JSON.parse(fields.inputBindings!),[key]:{$ref:e.target.value}},null,2));setError('')}
        catch(err){setError(String(err))}
      }}><option value="">{L('Select reference','选择引用')}</option>{refs.map(ref=><option key={ref}>{ref}</option>)}</select></>}
    <button onClick={async()=>{try{
      const value=Object.fromEntries(Object.entries(block).map(([name,old])=>[name,typeof old==='string'?fields[name]:JSON.parse(fields[name]!)]))
      await apply(value);setError('')
    }catch(err){setError(String(err))}}}>{L('Apply node','应用节点更改')}</button>
    {(syntax||error)&&<p role="alert">{syntax||error}</p>}
  </fieldset>
}

export function FlowInputs({schema,value,change,L}:{schema:FlowDocument['inputs'];value:string;change:(v:string)=>void;L:Labels}){
  const properties=schema.properties
  if(!properties||Array.isArray(properties)||typeof properties!=='object'||!Object.keys(properties).length)
    return <label>{L('Run inputs','运行输入')}<textarea value={value} onChange={e=>change(e.target.value)}/></label>
  const data=JSON.parse(value)
  return <fieldset><legend>{L('Run inputs','运行输入')}</legend>{Object.entries(properties).map(([key,field])=>{
    const type=field&&typeof field==='object'&&!Array.isArray(field)?field.type:undefined
    const required=Array.isArray(schema.required)&&schema.required.includes(key)
    const update=(v:unknown)=>change(JSON.stringify({...data,[key]:v}))
    return <label key={key}>{key}{required?' *':''}
      {type==='boolean'?<select value={String(data[key]??'')} onChange={e=>update(e.target.value==='true')}><option value="" disabled>—</option><option>true</option><option>false</option></select>:
      type==='number'||type==='integer'?<input required={required} type="number" step={type==='integer'?1:'any'} value={data[key]??''} onChange={e=>update(e.target.value===''?undefined:e.target.valueAsNumber)}/>:
      type==='string'?<input required={required} value={data[key]??''} onChange={e=>update(e.target.value)}/>:
      <textarea required={required} defaultValue={JSON.stringify(data[key],null,2)} onBlur={e=>{try{update(JSON.parse(e.target.value));e.target.setCustomValidity('')}catch{e.target.setCustomValidity(L('Invalid JSON','JSON 格式错误'));e.target.reportValidity()}}}/>}
    </label>
  })}</fieldset>
}
