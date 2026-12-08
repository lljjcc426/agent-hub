import {isDeepStrictEqual} from 'node:util'
import {runInNewContext} from 'node:vm'
import {evidenceBytes,workbookObservation} from './goal-artifacts.ts'
import type {FlowBlock} from './flow-contract.ts'

type Assertion=NonNullable<Extract<FlowBlock,{type:'llm'}>['assertions']>[number]
export function referenceValue(root:unknown,path:string){
  if(path==='$')return root
  if(!path.startsWith('$.'))return undefined
  let value=root
  for(const key of path.slice(2).split('.')){
    if(['constructor','prototype','__proto__'].includes(key)||!value||typeof value!=='object'||!Object.hasOwn(value,key))return undefined
    value=(value as Record<string,unknown>)[key]
  }
  return value
}
function testPredicate(op:string,args:unknown[],context:unknown):boolean{
  const values=args.map(v=>{
    if(v && typeof v==='object'){
      if('$ref' in v && typeof v.$ref==='string')return referenceValue(context,v.$ref)
      if('op' in v && typeof v.op==='string' && 'args' in v && Array.isArray(v.args))return testPredicate(v.op,v.args,context)
    }
    return v
  })
  const [a,b]=values
  if(op==='exists')return values.length===1 && a!==undefined
  if(op==='empty'||op==='notEmpty'){
    const empty=a==null||a===''||(Array.isArray(a)&&a.length===0)||(typeof a==='object'&&a!==null&&!Object.keys(a).length)
    return op==='empty'?empty:!empty
  }
  if(values.includes(undefined))return false
  if(op==='and')return values.length>0 && values.every(v=>v===true)
  if(op==='or')return values.some(v=>v===true)
  if(op==='not')return values.length===1 && a===false
  if(values.length!==2)return false
  switch(op){
    case 'eq':return isDeepStrictEqual(a,b)
    case 'ne':return !isDeepStrictEqual(a,b)
    case 'in':return Array.isArray(b)&&b.some(v=>isDeepStrictEqual(a,v))
    case 'startsWith':return typeof a==='string'&&typeof b==='string'&&a.startsWith(b)
    case 'endsWith':return typeof a==='string'&&typeof b==='string'&&a.endsWith(b)
    case 'notContains':return Array.isArray(a)?!a.some(v=>isDeepStrictEqual(v,b)):typeof a==='string'&&typeof b==='string'&&!a.includes(b)
    case 'contains':return Array.isArray(a)?a.some(v=>isDeepStrictEqual(v,b)):typeof a==='string'&&typeof b==='string'&&a.includes(b)
    case 'matches':return typeof a==='string' && typeof b==='string' && b.length<=256 && a.length<=32000 &&
      runInNewContext('new RegExp(pattern,"u").test(value)',{pattern:b,value:a},{timeout:50})===true
    case 'lt':return typeof a==='number'&&typeof b==='number'&&a<b
    case 'lte':return typeof a==='number'&&typeof b==='number'&&a<=b
    case 'gt':return typeof a==='number'&&typeof b==='number'&&a>b
    case 'gte':return typeof a==='number'&&typeof b==='number'&&a>=b
    default:return false
  }
}
export function evaluateFlowAssertions(assertions:Assertion[],context:Record<string,unknown>&{cwd?:string}){
  const failures:{path:string;reason:string}[]=[]
  for(const [index,check] of assertions.entries()){
    let path='assertions.'+index
    try{
      if('op' in check){
        if(!testPredicate(check.op,check.args,context))throw Error('Predicate failed: '+check.op)
      }else{
        path=check.path
        if(!context.cwd)throw Error('No workflow workspace')
        const bytes=evidenceBytes(context.cwd,path,16*1024*1024)
        if(!bytes)throw Error('Missing artifact')
        if(check.kind==='text_contains' && !bytes.toString().includes(check.text))throw Error('Expected text is missing')
        if(check.kind==='json_equals'){
          let value=JSON.parse(bytes.toString())
          for(const part of check.pointer===''?[]:check.pointer.slice(1).split('/')){
            const key=part.replace(/~1/g,'/').replace(/~0/g,'~')
            if(!value || typeof value!=='object'||!Object.hasOwn(value,key))throw Error('Missing JSON pointer')
            value=value[key]
          }
          if(!isDeepStrictEqual(value,check.expected))throw Error('JSON value differs')
        }
        if(check.kind==='xlsx_cell_equals'){
          const cell=workbookObservation(bytes,[check]).cells?.[0]
          if(!cell || cell.value!==check.expected || check.sumRange && (typeof check.expected!=='number' || typeof cell.sum!=='number' ||
            cell.sum.toPrecision(15)!==check.expected.toPrecision(15)))throw Error('Workbook cell or range differs')
        }
      }
    }catch(error){failures.push({path,reason:String(error)})}
  }
  return {passed:failures.length===0,failures}
}
