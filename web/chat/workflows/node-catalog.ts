import type {FlowBlock, FlowDocument} from '../../../src/flow-contract.ts'

import {aggregateSource,assignmentSource,listSource} from './list-operation.ts'

export const nodeGroups = [
  ['nodes', '节点', [
    ['agent','Agent','Agent'], ['llm','LLM','LLM'], ['knowledge','Knowledge retrieval','知识检索'],
    ['agentKnowledge','Agentic retrieval','Agent 知识检索'], ['output','Output','输出']]],
  ['understanding','问题理解',[['classifier','Question classifier','问题分类器']]],
  ['logic','逻辑',[['branch','If / Else','条件分支'], ['approval','Human input','人工介入'],
    ['forEach','Iteration','迭代'], ['loop','Loop','循环']]],
  ['transform','转换',[['code','Code','代码执行'], ['template','Template','模板转换'],
    ['aggregate','Variable aggregator','变量聚合器'], ['document','Document extractor','文档提取器'],
    ['assign','Variable assigner','变量赋值'], ['parameters','Parameter extractor','参数提取器']]],
  ['utilities','实用工具',[['http','HTTP request','HTTP 请求'], ['list','List operator','列表操作']]],
] as const
export type CatalogKind = typeof nodeGroups[number][2][number][0]
export const catalog = nodeGroups.flatMap(([group,, entries]) =>
  Array.from(entries as ReadonlyArray<readonly [CatalogKind,string,string]>, ([type,enTitle,zhTitle]) => ({group,type,enTitle,zhTitle})))

export function specializedBlock(kind:CatalogKind, id:string, doc:FlowDocument):FlowBlock | undefined {
  const input = {$ref:'$.inputs'}
  if (kind === 'classifier' || kind === 'parameters') {
    const classify = kind === 'classifier'
    return {type:'llm',variant:kind,id,modelSlot:Object.keys(doc.requirements.modelSlots)[0] ?? 'model',
      inputBindings:{query:input},instructions:classify ? 'Choose the best matching class for the supplied question.' : 'Extract the requested fields from the supplied text.',
      promptTemplate:classify ? 'Classify the question.' : 'Extract parameters.',repair:{maxAttempts:1},
      outputSchema:classify ? {type:'object',properties:{class_name:{type:'string',enum:['类别 1','类别 2']}},required:['class_name']} : {type:'object',properties:{result:{type:'string'}},required:['result']}}
  }
  if(kind==='agent') return {id,type:'llm',variant:'agent',agentTools:[],maxRounds:3,
    modelSlot:Object.keys(doc.requirements.modelSlots)[0]??'model',inputBindings:{query:input},instructions:'Answer the request using the supplied context.',
    promptTemplate:'Answer the request.',outputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']},repair:{maxAttempts:1}}
  if (kind==='agentKnowledge' || kind==='knowledge' || kind==='http') {
    const args:FlowDocument['inputs'] = {}
    if(kind==='http') Object.assign(args,{method:'GET',url:'',headers:{}})
    else {
      args.query=input
      if(kind==='knowledge' || kind==='agentKnowledge') Object.assign(args,{top_k:3, dataset:''})
      if(kind==='agentKnowledge') Object.assign(args,{instruction:'',max_iterations:3})
    }
    return {type:'tool',variant:kind,id,toolSlot:id,toolName:kind,inputBindings:args,outputSchema:{}}
  }
  if (kind==='document') return {type:'code',variant:'document',id,source:'return inputs',usesTools:[],inputBindings:{file:input},outputSchema:{type:'object',properties:{text:{anyOf:[{type:'string'},{type:'array',items:{type:'string'}}]}},required:['text']}}
  if(kind==='output' || kind==='aggregate' || kind==='assign' || kind==='list'){
    const sources={
      output:'return inputs',
      aggregate:aggregateSource,
      assign:assignmentSource,
      list:listSource,
    }
    const args:FlowDocument['inputs']={}
    if(kind==='aggregate') args.values=[]
    if(kind==='assign') args.assignments=[{target:'',operation:'set',value:''}]
    if(kind==='list') Object.assign(args,{items:input})
    const outputSchema:FlowDocument['outputs']=kind==='list'
      ? {type:'object',properties:{result:{type:'array'},first_record:{},last_record:{}},required:['result','first_record','last_record']}
      : kind==='aggregate'?{type:'object',properties:{output:{}},required:['output']}:{}
    return {type:'code',variant:kind,id,usesTools:[],source:sources[kind],inputBindings:args,outputSchema}
  }
}
