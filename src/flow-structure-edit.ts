import {randomUUID} from 'node:crypto'
import {childLists} from './flow-graph-shared.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {sealFlowDocument,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import type {FlowBuildRequest} from './flow-tools.ts'

export async function proposeStructureEdit(source:FlowDocument,edit:NonNullable<FlowBuildRequest['edit']>,instruction:string){
  const doc=structuredClone(source)
  if(edit.optionalInputs){
    const properties=doc.inputs.properties??{}
    if(typeof properties!=='object'||Array.isArray(properties))throw Error('Invalid workflow input properties')
    for(const key of Object.keys(edit.optionalInputs))if(Object.hasOwn(properties,key))throw Error('Input already exists: '+key)
    doc.inputs.properties={...properties,...edit.optionalInputs}
  }
  const suffix=randomUUID().slice(0,8)
  let matched=false
  function visit(block:FlowBlock):FlowBlock {
    if(block.id===edit.nodeId){
      matched=true
      if(edit.action==='insert_approval')return {type:'sequence',id:'review_'+suffix,steps:[
        {type:'approval',id:'approve_'+suffix,riskLevel:'normal',summaryTemplate:instruction},block]}
      if(!edit.when)throw Error('A condition requires when')
      if(edit.override){
        if(!('outputSchema' in block)||!block.outputSchema)throw Error('Conditional override requires a step with a declared output')
        return {id:block.id,type:'branch',outputSchema:block.outputSchema,
          cases:[{when:edit.when as Extract<FlowBlock,{type:'branch'}>['cases'][number]['when'],
            block:{id:'override_'+suffix,type:'code',usesTools:[],outputSchema:block.outputSchema,...edit.override}}],
          default:{...block,id:'default_'+suffix}}
      }
      return {type:'branch',id:'condition_'+suffix,cases:[{when:edit.when as Extract<FlowBlock,{type:'branch'}>['cases'][number]['when'],block}]}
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
  if(!matched)throw Error('Unknown workflow step '+edit.nodeId)
  doc.id='workflow-'+randomUUID()
  delete doc.meta?.layout
  const draft=sealFlowDocument(doc,false)
  const compiled=await compileFlowDocument(draft)
  if(!compiled.ok){
    const hint=edit.action==='add_condition' && compiled.diagnostics.some(d=>d.code==='unassigned_reference')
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
