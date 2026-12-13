import {randomUUID} from 'node:crypto'
import {childLists} from './flow-graph-shared.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {sealFlowDocument,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import type {FlowBuildRequest} from './flow-tools.ts'
import {applyFlowNodeSettings} from './flow-node-revision.ts'
import {applyStepDefaults,modelStepBudgetMs} from './flow-authoring.ts'
import {normalizeFileSamples} from './flow-distiller.ts'

function reviewResult(block:FlowBlock,title:string,suffix:string,rework:boolean):FlowBlock{
  if(block.type!=='llm'&&block.type!=='code')throw Error('请选择要审核结果的生成或计算步骤')
  const initial='initial_'+suffix
  const review='review_'+suffix
  const revised='revised_'+suffix
  const result=(id:string)=>({$ref:'$.steps.'+id+'.outputs'})
  const accept={id:'accept',label:'通过'}
  const gate=(id:string,source:string,second:boolean):FlowBlock=>({
    type:'approval',id,riskLevel:'normal',summaryTemplate:title,
    form:{webapp:true,content:title+'\n\n{{'+result(source).$ref+'}}',actions:[accept,
      second||!rework?{id:'stop',label:'驳回并停止',stop:true}:{id:'revise',label:'驳回并返工'}]},
  })
  const forward=(id:string,source:string):FlowBlock=>({type:'code',id,usesTools:[],source:'return inputs.value',
    inputBindings:{value:result(source)},outputSchema:block.outputSchema})
  const steps:FlowBlock[]=[{...block,id:initial},gate(review,initial,false)]
  if(!rework)steps.push(forward(block.id,initial))
  else{
    if(block.type!=='llm')throw Error('自动返工需要选择能根据原稿重新生成内容的模型步骤')
    const rewrite={...block,id:revised,inputBindings:{...block.inputBindings,previousDraft:result(initial)},
      promptTemplate:block.promptTemplate+'\n上一稿被驳回。请检查 previousDraft，修正缺陷并返回完整修订稿。'}
    steps.push({type:'branch',id:block.id,outputSchema:block.outputSchema,
      cases:[{when:{op:'eq',args:[{$ref:'$.steps.'+review+'.outputs.__action_id'},'revise']},
        block:{type:'sequence',id:'rework_'+suffix,steps:[rewrite,gate('recheck_'+suffix,revised,true),forward('updated_'+suffix,revised)]}}],
      default:forward('accepted_'+suffix,initial)})
  }
  return {type:'sequence',id:'reviewed_'+suffix,steps}
}

export async function proposeStructureEdit(source:FlowDocument,edit:NonNullable<FlowBuildRequest['edit']>,instruction:string){
  const doc=structuredClone(source)
  if(edit.action==='patch' && edit.document){
    const {outputBindings,nodeTitles,...fields}=edit.document
    Object.assign(doc,fields)
    if(outputBindings)doc.execution.outputBindings=outputBindings
    if(nodeTitles)doc.meta={...doc.meta,nodeTitles:{...doc.meta?.nodeTitles,...nodeTitles}}
  }
  if(edit.optionalInputs){
    const properties=doc.inputs.properties??{}
    if(typeof properties!=='object'||Array.isArray(properties))throw Error('Invalid workflow input properties')
    for(const key of Object.keys(edit.optionalInputs))if(Object.hasOwn(properties,key))throw Error('Input already exists: '+key)
    doc.inputs.properties={...properties,...edit.optionalInputs}
  }
  const changes=edit.action==='patch'?edit.changes:[edit]
  for(const change of changes){
    const suffix=randomUUID().slice(0,8)
    let matched=false
    function visit(block:FlowBlock):FlowBlock {
      if(block.id===change.nodeId){
        matched=true
        if(change.nodeTitle)doc.meta={...doc.meta,nodeTitles:{...doc.meta?.nodeTitles,[block.id]:change.nodeTitle}}
        if(change.action==='replace_node'){
          if(change.block.id!==block.id)throw Error('Replacement must keep the target node ID: '+block.id)
          return change.block as FlowBlock
        }
        if(change.action==='update_node'){
          if(!Object.keys(change.settings??{}).length&&!change.nodeTitle)throw Error('未提供节点修改内容')
          return applyFlowNodeSettings(block,change.settings??{})
        }
        if(change.action==='insert_approval'&&(change.position==='after'||change.reworkOnce)){
          const title=doc.meta?.nodeTitles?.[block.id]??block.id
          doc.meta={...doc.meta,nodeTitles:{...doc.meta?.nodeTitles,['initial_'+suffix]:title,
            ['review_'+suffix]:title+'审核',[block.id]:title+'审核结果',
            ...(change.reworkOnce?{['revised_'+suffix]:title+'返工',['recheck_'+suffix]:title+'复审'}:{})}}
          return reviewResult(block,title,suffix,!!change.reworkOnce)
        }
        if(change.action==='insert_approval')return {type:'sequence',id:'review_'+suffix,steps:[
          {type:'approval',id:'approve_'+suffix,riskLevel:'normal',summaryTemplate:instruction},block]}
        if(!change.when)throw Error('A condition requires when')
        if(change.action==='update_condition'){
          if(block.type!=='branch')throw Error('update_condition requires a branch node')
          const branchCase=block.cases[change.caseIndex??0]
          if(!branchCase)throw Error('Unknown branch case index')
          branchCase.when=change.when as typeof branchCase.when
          return block
        }
        if(change.override){
          if(!('outputSchema' in block)||!block.outputSchema)throw Error('Conditional override requires a step with a declared output')
          return {id:block.id,type:'branch',outputSchema:block.outputSchema,
            cases:[{when:change.when as Extract<FlowBlock,{type:'branch'}>['cases'][number]['when'],
              block:{id:'override_'+suffix,type:'code',usesTools:[],outputSchema:block.outputSchema,...change.override}}],
            default:{...block,id:'default_'+suffix}}
        }
        return {type:'branch',id:'condition_'+suffix,cases:[{when:change.when as Extract<FlowBlock,{type:'branch'}>['cases'][number]['when'],block}]}
      }
      const wrapper=(child:FlowBlock)=>{
        const next=visit(child)
        if(block.type==='sequence'&&block.links&&next!==child){
          for(const link of block.links){
            if(link.source===child.id)link.source=next.id
            if(link.target===child.id)link.target=next.id
          }
        }
        return next
      }
      switch(block.type){
        case 'sequence': block.steps=block.steps.map(wrapper);break
        case 'branch': block.cases.forEach(c=>{c.block=visit(c.block)});if(block.default)block.default=visit(block.default);break
        case 'parallel': block.branches=block.branches.map(list=>list.map(visit));break
        case 'forEach': block.body=visit(block.body);break
        case 'tryCatch': block.try=visit(block.try);block.catch=visit(block.catch);if(block.finally)block.finally=visit(block.finally);break
      }
      return block
    }
    doc.execution.root=visit(doc.execution.root)
    if(!matched)throw Error('Unknown workflow step '+change.nodeId)
  }
  if(changes.some(change=>change.action==='replace_node'||change.action==='insert_approval'&&change.reworkOnce)){
    let modelSteps=0
    function expand(block:FlowBlock){
      applyStepDefaults(block,doc.requirements)
      if(block.type==='llm')modelSteps++
      childLists(block).flat().forEach(expand)
    }
    expand(doc.execution.root)
    const previous=workflowStepIndex(source).filter(step=>step.type==='llm').length
    if(modelSteps>previous)doc.execution.limits.maxWallMs=Math.max(doc.execution.limits.maxWallMs,modelSteps*modelStepBudgetMs)
  }
  doc.id='workflow-'+randomUUID()
  const titleOnly=!edit.sampleInputs&&edit.expectedOutput===undefined&&!edit.optionalInputs
    &&(edit.action!=='patch'||!edit.document)
    &&changes.every(change=>change.action==='update_node'&&!Object.keys(change.settings??{}).length)
  if(titleOnly)return sealFlowDocument(doc,source.status==='verified')
  if(changes.some(change=>change.action!=='update_node'&&change.action!=='update_condition'))delete doc.meta?.layout
  const samples=doc.fixtures.samples.map(({id,name,inputs,expectedAssertionsPass})=>({
    id,name,inputs,expectedAssertionsPass,mockWriteReceipts:{},
  }))
  if(edit.sampleInputs || (edit.expectedOutput!==undefined&&samples.length)){
    if(edit.sampleInputs)normalizeFileSamples(doc,edit.sampleInputs)
    doc.fixtures.samples=[{id:'example',name:'修改验证样例',inputs:edit.sampleInputs??samples[0]!.inputs,
      expectedOutputs:edit.expectedOutput,expectedAssertionsPass:true,mockWriteReceipts:{}},...samples.slice(1)]
  }else{
    doc.fixtures.samples=samples
  }
  const draft=sealFlowDocument(doc,false)
  const compiled=await compileFlowDocument(draft)
  if(!compiled.ok){
    const hint=changes.some(change=>change.action==='add_condition') && compiled.diagnostics.some(d=>d.code==='unassigned_reference')
      ? ' Declare new optional input fields in edit.optionalInputs (field name to JSON Schema). If later steps read the target output, pass edit.override={inputBindings,source} returning the same output shape. The host preserves the original step as the default. Retry the corrected edit.' : ''
    throw Error(JSON.stringify(compiled.diagnostics)+hint)
  }
  return draft
}

export function workflowStepIndex(doc:FlowDocument){
  const result:{id:string;type:string;title?:string}[]=[]
  function visit(block:FlowBlock){
    result.push({id:block.id,type:block.type,title:doc.meta?.nodeTitles?.[block.id]})
    childLists(block).flat().forEach(visit)
  }
  visit(doc.execution.root)
  return result
}
