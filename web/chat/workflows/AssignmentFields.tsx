import {Plus,X} from 'lucide-react'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import {InputControl,SelectField} from '../../ui/controls.tsx'
import type {Labels} from './FlowCanvas.tsx'
import {VariableSelect} from './NodeFields.tsx'

type Values=FlowDocument['inputs']
type Assignment={target:string;previous?:Values[string];operation:string;value?:Values[string]}
const modes:Record<string,string[]>={string:['set','clear'],object:['set','clear'],boolean:['set','clear'],number:['set','clear','add','subtract','multiply','divide'],array:['set','clear','append','extend','removeFirst','removeLast']}
const names:Record<string,string>={set:'覆盖',clear:'清空',add:'加',subtract:'减',multiply:'乘',divide:'除',append:'追加',extend:'扩展',removeFirst:'移除第一项',removeLast:'移除最后一项'}
const empty:Record<string,Values[string]>={string:'',number:0,boolean:false,array:[],object:{}}
export function AssignmentFields({values,refs,types,L,change}:{values:Values;refs:string[];types:Record<string,string>;L:Labels;change:(next:Values)=>void}){
  const rows=(values.assignments??[]) as Assignment[]
  const targets=refs.filter(path=>/^\$\.loop\.variables\.\w+$/.test(path))
  function update(index:number,row:Assignment){change({assignments:rows.map((item,i)=>i===index?row:item)})}
  return <section className="wf-field"><header className="wf-var-row"><strong>{L('Variables','变量')}</strong>
    <button aria-label={L('Add assignment','添加变量赋值')} onClick={()=>change({assignments:[...rows,{target:'',operation:'set',value:''}]})}><Plus size={14}/></button></header>
    {rows.map((row,i)=>{
      const path='$.loop.variables.'+row.target
      const type=types[path]??'string'
      const literalType=row.operation==='append'?'string':type
      const variable=!!row.value&&typeof row.value==='object'&&'$ref' in row.value
      const takesValue=!['clear','removeFirst','removeLast'].includes(row.operation)
      return <div className="wf-field" key={i}><div className="wf-var-row">
        <VariableSelect refs={targets} value={row.previous} L={L} change={ref=>update(i,{target:ref.split('.').at(-1)!,previous:{$ref:ref},operation:'set',value:empty[types[ref]!]??''})}/>
        <SelectField aria-label={L('Operation','操作')} value={row.operation} onChange={e=>update(i,{...row,operation:e.target.value,value:e.target.value==='append'?'':empty[type]??''})}>
          {(modes[type]??modes.string!).map(mode=><option key={mode} value={mode}>{L(mode,names[mode]!)}</option>)}</SelectField>
        <button aria-label={L('Remove assignment','删除赋值')} onClick={()=>change({assignments:rows.filter((_,j)=>i!==j)})}><X size={14}/></button></div>
        {takesValue&&<div className="wf-var-row"><SelectField aria-label={L('Value source','赋值来源')} value={variable?'variable':'constant'} onChange={e=>update(i,{...row,value:e.target.value==='variable'?{$ref:refs[0]??'$.inputs'}:empty[literalType]??''})}><option value="constant">{L('Constant','常量')}</option><option value="variable">{L('Variable','变量')}</option></SelectField>
          {variable?<VariableSelect refs={refs.filter(ref=>row.operation==='append'||types[ref]===type||types[ref]==='any')} value={row.value} L={L} change={ref=>update(i,{...row,value:{$ref:ref}})}/>:
            literalType==='boolean'?<SelectField value={String(row.value)} onChange={e=>update(i,{...row,value:e.target.value==='true'})}><option>false</option><option>true</option></SelectField>:
            <InputControl key={path+row.operation} aria-label={L('Set parameter','设置参数')} defaultValue={typeof row.value==='string'?row.value:JSON.stringify(row.value)} onInput={e=>e.currentTarget.setCustomValidity('')} onBlur={e=>{
              const raw=e.target.value
              if(literalType==='string'){update(i,{...row,value:raw});return}
              let value
              try{value=JSON.parse(raw)}catch{e.target.setCustomValidity(L('Enter valid JSON','请输入有效 JSON'));e.target.reportValidity();return}
              if((Array.isArray(value)?'array':value===null?'null':typeof value)!==literalType){e.target.setCustomValidity(L('Check value type','请检查值的类型'));e.target.reportValidity();return}
              update(i,{...row,value})
            }}/>}</div>}
      </div>
    })}
  </section>
}
