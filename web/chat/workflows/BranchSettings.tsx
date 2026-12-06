import {useState} from 'react'
import {ChevronDown,Plus,Search,Trash2,X} from 'lucide-react'
import {VariableSelect} from './NodeFields.tsx'
import {validateGraphSemantics} from '../../../src/flow-graph-shared.ts'
import type {FlowBlock,FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'

type Branch=Extract<FlowBlock,{type:'branch'}>
type Condition=Branch['cases'][number]['when']
const labels={eq:'是',ne:'不是',contains:'包含',matches:'正则匹配',exists:'已定义',lt:'小于',lte:'小于等于',gt:'大于',gte:'大于等于',in:'在列表中',notContains:'不包含',startsWith:'开始是',endsWith:'结束是',empty:'为空',notEmpty:'不为空'}
function isCondition(v:unknown):v is Condition{return !!v&&typeof v==='object'&&'op' in v&&'args' in v&&Array.isArray(v.args)}
function variableName(path:string){return path.replace(/^\$\.inputs\.?/,'').replace(/^\$\.steps\./,'').replace(/^\$\.sys\./,'sys.').replace('.outputs.',' · ')||'inputs'}
export function ConditionGroup({condition,vars,change,L}:{condition:Condition;vars:{path:string;type:string}[];change:(next:Condition)=>void;L:Labels}){
  const [picker,setPicker]=useState<string|null>(null),[query,setQuery]=useState('')
  function variableMenu(id:string,select:(path:string,type:string)=>void){
    if(picker!==id)return null
    return <div className="wf-branch-picker"><header><Search size={14}/><input aria-label={L('Search variables','搜索变量')} placeholder={L('Search variables','搜索变量')} autoFocus value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setPicker(null)}}/><button onClick={()=>setPicker(null)} aria-label={L('Close','关闭')}><X size={13}/></button></header>
      {vars.filter(v=>v.path.toLowerCase().includes(query.toLowerCase())||variableName(v.path).includes(query)).map(v=><button key={v.path} onClick={()=>{select(v.path,v.type);setPicker(null)}}><span>{v.path.startsWith('$.inputs')?L('User input','用户输入')+' · ':''}{variableName(v.path)}</span><small>{v.type}</small></button>)}</div>
  }
  function toggle(id:string){setQuery('');setPicker(picker===id?null:id)}
    const group=condition.op==='and'||condition.op==='or'
    const rows=group?condition.args:[condition]
    const write=(items:Condition['args'],join:Condition['op']=group?condition.op:'and')=>change({op:join,args:items})
    const add='add'
  return <>
      {rows.length>1&&<select aria-label={L('Match conditions','匹配条件')} value={condition.op} onChange={e=>write(rows,e.target.value==='or'?'or':'and')}><option value="and">AND · {L('All','全部满足')}</option><option value="or">OR · {L('Any','任一满足')}</option></select>}
      {rows.map((row,i)=>{
        if(!isCondition(row))return null
        const ref=row.args[0],path=ref&&typeof ref==='object'&&'$ref' in ref?String(ref.$ref):''
        const type=vars.find(v=>v.path===path)?.type
        const replace=(r:Condition)=>write(rows.map((v,j)=>i===j?r:v))
        const remove=()=>write(rows.filter((_,j)=>j!==i))
        const id='condition-'+i
        if(!path||!(row.op in labels))return <details key={i}><summary>{L('Existing expression','已有组合条件')}</summary><pre>{JSON.stringify(row,null,2)}</pre><button onClick={remove}>{L('Remove','移除')}</button></details>
        const right=row.args[1]
        const variableRight=right && typeof right==='object' && '$ref' in right
        const unary=['empty','notEmpty','exists'].includes(row.op)
        const numeric=type==='number'||type==='integer'
        const ops=numeric?['eq','ne','gt','lt','gte','lte']:type==='boolean'?['eq','ne']:['contains','notContains','startsWith','endsWith','eq','ne']
        const rightRefs=vars.filter(v=>v.type===type||numeric&&['number','integer'].includes(v.type)||v.type==='any').map(v=>v.path)
        const signs:Record<string,string>={eq:'=',ne:'≠',gt:'>',lt:'<',gte:'≥',lte:'≤'}
        return <div className="wf-branch-rule" key={i}><div><button onClick={()=>toggle(id)}>{variableName(path)} <ChevronDown size={12}/></button><button onClick={remove} aria-label={L('Remove condition','删除条件')}><X size={13}/></button></div>
          {variableMenu(id,(p,t)=>replace({op:'eq',args:[{$ref:p},t==='boolean'?true:t==='number'||t==='integer'?0:'']}))}
          <select aria-label={L('Operator','比较方式')} value={row.op} onChange={e=>{const op=e.target.value as Condition['op'];replace({op,args:['empty','notEmpty','exists'].includes(op)?[ref!]:[ref!,row.args[1]??(numeric?0:'')]})}}>
            {[...new Set([...ops,'empty','notEmpty',row.op])].map(op=><option key={op} value={op}>{numeric&&signs[op]||L(op,labels[op as keyof typeof labels])}</option>)}</select>
          {!unary&&numeric&&<select aria-label={L('Value source','比较值来源')} value={variableRight?'variable':'constant'} onChange={e=>replace({...row,args:[ref!,e.target.value==='variable'?{$ref:rightRefs[0]??path}:0]})}><option value="constant">Constant</option><option value="variable">Variable</option></select>}
          {!unary&&(variableRight?<VariableSelect refs={rightRefs} value={right} L={L} change={refPath=>replace({...row,args:[ref!,{$ref:refPath}]})}/>:type==='boolean'?<select value={String(row.args[1])} onChange={e=>replace({...row,args:[ref!,e.target.value==='true']})}><option>true</option><option>false</option></select>:<input aria-label={L('Comparison value','比较值')} placeholder={L('Enter a value','输入值')} type={numeric?'number':'text'} value={String(row.args[1]??'')} onChange={e=>replace({...row,args:[ref!,numeric&&e.target.value!==''?Number(e.target.value):e.target.value]})}/>)}</div>
      })}
      <button className="wf-branch-add" onClick={()=>toggle(add)}><Plus size={14}/>{L('Add condition','添加条件')}</button>
      {variableMenu(add,(p,t)=>write([...rows,{op:t==='string'?'contains':'eq',args:[{$ref:p},t==='boolean'?true:t==='integer'||t==='number'?0:'']}]))}
  </>
}
export function BranchSettings({block,flow,change,L}:{block:Branch;flow:FlowDocument;change:(b:Branch)=>void;L:Labels}){
  const {availableRefs,refTypes}=validateGraphSemantics(flow,block.id)
  const vars=availableRefs.map(path=>({path,type:refTypes[path]??'any'}))
  return <div className="wf-branch-settings">{block.cases.map((c,index)=>{
    return <section key={c.block.id}><header><strong>{index?'ELIF':'IF'}</strong>
      {block.routed&&block.cases.length>1&&<span>
        {([-1,1] as const).map(offset=><button key={offset} aria-label={offset<0?L('Move up','向上移动分支'):L('Move down','向下移动分支')} disabled={!block.cases[index+offset]} onClick={()=>{
          const cases=[...block.cases]
          cases[index]=cases[index+offset]!
          cases[index+offset]=c
          change({...block,cases})
        }}>{offset<0?'↑':'↓'}</button>)}
      </span>}
      {index>0&&block.routed&&<button aria-label={L('Delete branch','删除分支')} onClick={()=>change({...block,cases:block.cases.filter((_,i)=>i!==index)})}><Trash2 size={14}/></button>}</header>
      <ConditionGroup condition={c.when} vars={vars} L={L} change={when=>change({...block,cases:block.cases.map((entry,j)=>index===j?{...entry,when}:entry)})}/>
    </section>
  })}
  {block.routed&&<button className="wf-branch-elif" onClick={()=>change({...block,cases:[...block.cases,{when:{op:'and',args:[]},block:{id:'case_'+crypto.randomUUID().slice(0,12),type:'sequence',steps:[]}}]})}><Plus size={14}/>ELIF</button>}
  <section><strong>ELSE</strong><p>{L('Runs when no condition matches.','当以上条件均不满足时，执行此分支。')}</p></section></div>
}
