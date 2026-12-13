import {Plus,X} from 'lucide-react'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import {validateGraphSemantics} from '../../../src/flow-graph-shared.ts'
import {InputControl,SelectField} from '../../ui/controls.tsx'
import {ConditionGroup} from './BranchSettings.tsx'
import type {Labels} from './FlowCanvas.tsx'
import {VariableSelect} from './NodeFields.tsx'

type Loop=Extract<FlowBlock,{type:'forEach'}>
type Variable=NonNullable<Loop['variables']>[string]
const initial={string:'',number:0,boolean:false,object:{},array:[]}
export function LoopFields({loop,flow,change,L}:{loop:Loop;flow:FlowDocument;change:(next:Loop)=>void;L:Labels}){
  const variables=loop.variables??{}
  const {availableRefs,refTypes}=validateGraphSemantics(flow,loop.id)
  const vars=[...availableRefs.map(path=>({path,type:refTypes[path]??'any'})),{path:'$.loop.index',type:'integer'},{path:'$.loop.item',type:'any'},
    ...Object.entries(variables).map(([name,spec])=>({path:'$.loop.variables.'+name,type:spec.type}))]
  function update(name:string,spec:Variable){change({...loop,variables:{...variables,[name]:spec}})}
  return <><section className="wf-field"><header className="wf-var-row"><strong>{L('Loop variables','循环变量')}</strong>
    <button aria-label={L('Add loop variable','添加循环变量')} onClick={()=>{
      let i=1
      while(Object.hasOwn(variables,'var'+i))i++
      update('var'+i,{type:'string',initial:''})
    }}><Plus size={14}/></button></header>
    {!Object.keys(variables).length&&<small>{L('Define variables within the loop','在循环范围内设置变量')}</small>}
    {Object.entries(variables).map(([name,spec])=>{
      const fromVariable=spec.initial && typeof spec.initial==='object' && '$ref' in spec.initial
      return <div key={name} className="wf-class-entry"><div>
        <InputControl aria-label={L('Variable name','变量名')} defaultValue={name} onBlur={e=>{
          const key=e.target.value.trim()
          if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)||Object.hasOwn(variables,key)){e.target.value=name;return}
          change({...loop,variables:Object.fromEntries(Object.entries(variables).map(([k,v])=>[k===name?key:k,v]))})
        }}/>
        <SelectField aria-label={L('Variable type','变量类型')} value={spec.type} onChange={e=>{const type=e.target.value as Variable['type'];update(name,{type,initial:initial[type]})}}>
          {Object.keys(initial).map(key=><option key={key} value={key}>{key[0]!.toUpperCase()+key.slice(1)}</option>)}</SelectField>
        <button aria-label={L('Delete variable','删除变量')} onClick={()=>change({...loop,variables:Object.fromEntries(Object.entries(variables).filter(([k])=>k!==name))})}><X size={13}/></button></div>
        <SelectField aria-label={L('Initial value source','初始值来源')} value={fromVariable?'Variable':'Constant'} onChange={e=>update(name,{...spec,initial:e.target.value==='Variable'?{$ref:availableRefs[0]??'$.inputs'}:initial[spec.type]})}>
          <option>Constant</option><option>Variable</option></SelectField>
        {fromVariable?<VariableSelect refs={availableRefs} value={spec.initial} change={path=>update(name,{...spec,initial:{$ref:path}})} L={L}/>:
          spec.type==='boolean'?<SelectField value={String(spec.initial)} onChange={e=>update(name,{...spec,initial:e.target.value==='true'})}><option>false</option><option>true</option></SelectField>:
          <InputControl key={spec.type} aria-label={L('Initial value','初始值')} defaultValue={typeof spec.initial==='string'?spec.initial:JSON.stringify(spec.initial)}
            onBlur={e=>{const raw=e.target.value
              if(spec.type==='string'){update(name,{...spec,initial:raw});return}
              let value
              try{value=JSON.parse(raw)}catch{e.target.setCustomValidity(L('Enter valid JSON','请输入有效 JSON'));e.target.reportValidity();return}
              if((Array.isArray(value)?'array':value===null?'null':typeof value)!==spec.type){e.target.setCustomValidity(L('Check value type','请检查初始值类型'));e.target.reportValidity();return}
              update(name,{...spec,initial:value})
            }} onInput={e=>e.currentTarget.setCustomValidity('')}/>}
      </div>
    })}</section>
    <div className="wf-branch-settings"><section><header><strong>{L('Loop termination condition','循环终止条件')}</strong></header>
      <ConditionGroup condition={loop.until!} vars={vars} change={until=>change({...loop,until})} L={L}/>
    </section></div></>
}
