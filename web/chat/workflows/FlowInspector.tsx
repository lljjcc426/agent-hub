import {HumanFields} from './HumanFields.tsx'
import {LoopFields} from './LoopFields.tsx'
import {StartFields} from './StartFields.tsx'
import {AgentSettings} from './AgentSettings.tsx'
import {NamedVariables, NodeFields} from './NodeFields.tsx'
import {transformKind,transforms} from './transforms.ts'
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Code2,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StepForward,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import type {FlowBlock, FlowDocument} from '../../../src/flow-contract.ts'
import {childLists, validateGraphSemantics, type FlowCompileDiagnostic} from '../../../src/flow-graph-shared.ts'
import {InputControl, SelectField, TextAreaField} from '../../ui/controls.tsx'
import {DisclosureRoot, DisclosureSummary} from '../../ui/overlays.tsx'
import {
  CircularProgress,
  GlassButton,
  GlassModal,
  JsonTreeInspector,
  LinearProgressBar,
} from '../lumina/LuminaPrimitives.tsx'
import {WorkflowApprovalCard} from '../lumina/WorkflowApprovalCards.tsx'
import {useSpotlight} from '../lumina/use-spotlight.ts'
import {friendlyKindName, type CanvasTool, type Labels} from './FlowCanvas.tsx'
import {
  safeJsonParse,
} from './editor.ts'

export interface FlowRunStep {
  started?:number
  ended?:number
  runId: string
  nodeId: string
  state: string
  inputs?: unknown
  output?: unknown
  error?: string
}

export interface FlowRunDetail {
  runId: string
  flowId?: string
  state: string
  output?: unknown
  error?: string
  pendingForm?:{content:string;actions:{id:string;label:string}[];expiresAt?:number}
  approvalId?: string
  toolCalls?: number
  inputs?: unknown
  ended?: number
  started?: number
  steps?: FlowRunStep[]
}

function flattenOrderedSteps(block: FlowBlock, rootId: string): {id: string; type: FlowBlock['type']}[] {
  const out: {id: string; type: FlowBlock['type']}[] = []
  const visit = (b: FlowBlock) => {
    if (!(b.id === rootId && b.type === 'sequence')) {
      out.push({id: b.id, type: b.type})
    }
    for (const list of childLists(b)) {
      for (const child of list) visit(child)
    }
  }
  visit(block)
  return out
}

export function FlowInputs({
  schema,
  value,
  change,
  L,
}: {
  schema: FlowDocument['inputs']
  value: string
  change: (v: string) => void
  L: Labels
}) {
  const latestValue=useRef(value)
  latestValue.current=value
  const properties = schema.properties
  const parsed = safeJsonParse<Record<string, unknown>>(value)
  const hasProps =
    !!properties && !Array.isArray(properties) && typeof properties === 'object' && Object.keys(properties).length > 0

  if (!hasProps && schema.type==='object' && !schema.additionalProperties && parsed.ok && !Object.keys(parsed.value??{}).length)
    return <p>{L('Ready to run without inputs.','无需输入参数，可以直接运行。')}</p>
  if (!hasProps || !parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return (
      <label className="wf-field">
        <span>{L('Test inputs (JSON)', '测试输入参数 (JSON)')}</span>
        <TextAreaField
          className="wf-mono"
          rows={3}
          value={value}
          spellCheck={false}
          aria-label={L('Run inputs', '运行输入')}
          onChange={(e) => change(e.target.value)}
        />
        {!parsed.ok && (
          <span className="wf-field-error" role="alert">
            {L('Invalid JSON: ', 'JSON 格式有误：')}
            {parsed.error}
          </span>
        )}
      </label>
    )
  }

  const data = parsed.value
  return (
    <fieldset className="wf-fieldset">
      <legend>{L('Test inputs', '测试输入参数')}</legend>
      {Object.entries(properties).map(([key, field]) => {
        const meta = field && typeof field === 'object' && !Array.isArray(field) ? (field as Record<string, unknown>) : {}
        if(meta.readOnly===true && meta.default!==undefined)return null
        const type = meta.type
        const enumVals = Array.isArray(meta.enum) ? meta.enum.map(String) : undefined
        const required = Array.isArray(schema.required) && schema.required.includes(key)
        const desc = typeof meta.description === 'string' ? meta.description : undefined
        const update = (v: unknown) => {
          const current=safeJsonParse<Record<string,unknown>>(latestValue.current)
          const next=JSON.stringify({...(current.ok?current.value:data),[key]:v},null,2)
          latestValue.current=next
          change(next)
        }
        return (
          <label className="wf-field" key={key}>
            <span>
              {key}
              {desc ? <small className="wf-muted-inline"> · {desc}</small> : null}
              {required ? <em className="wf-req"> *</em> : null}
            </span>
            {meta.title==='File' || meta.title==='Array[File]' ? (
              <><small>{(Array.isArray(data[key])?data[key] as unknown[]:[data[key]]).map(f=>f&&typeof f==='object'&&'name' in f?String(f.name):'').filter(Boolean).join('、')}</small>
              <input type="file" multiple={meta.title==='Array[File]'} onChange={async e=>{
                const control=e.currentTarget
                const files=Array.from(control.files??[])
                control.setCustomValidity(L('Reading file…','正在读取文件…'))
                try {
                const encoded=await Promise.all(files.map(async file=>{
                  const data=await new Promise<string>((resolve,reject)=>{
                    const reader=new FileReader()
                    reader.onload=()=>resolve(String(reader.result).split(',')[1]??'')
                    reader.onerror=()=>reject(reader.error)
                    reader.readAsDataURL(file)
                  })
                  return {name:file.name,data}
                }))
                update(meta.title==='File'?encoded[0]:encoded)
                control.setCustomValidity('')
                } catch {control.setCustomValidity(L('Unable to read this file.','文件读取失败，请重新选择。'));control.reportValidity()}
              }}/></>
            ) : enumVals ? (
              <SelectField
                value={String(data[key]??meta.default??'')}
                onChange={(e) => update(e.target.value || undefined)}
              >
                <option value="">{L('Select option', '请选择')}</option>
                {enumVals.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </SelectField>
            ) : type === 'boolean' ? (
              <SelectField
                value={String(data[key]??meta.default??'')}
                onChange={(e) => update(e.target.value === '' ? undefined : e.target.value === 'true')}
              >
                <option value="">—</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </SelectField>
            ) : type === 'number' || type === 'integer' ? (
              <InputControl
                required={required}
                type="number"
                step={type === 'integer' ? 1 : 'any'}
                value={String(data[key]??meta.default??'')}
                onChange={(e) => update(e.target.value === '' ? undefined : e.target.valueAsNumber)}
              />
            ) : meta.$comment==='paragraph' ? (
              <TextAreaField value={String(data[key]??meta.default??'')} maxLength={Number(meta.maxLength)||undefined} onChange={e=>update(e.target.value)}/>
            ) : type === 'string' ? (
              <InputControl
                required={required}
                value={String(data[key]??meta.default??'')}
                onChange={(e) => update(e.target.value)}
              />
            ) : (
              <TextAreaField
                className="wf-mono"
                rows={3}
                required={required}
                spellCheck={false}
                defaultValue={JSON.stringify(data[key]??meta.default, null, 2)??''}
                onBlur={(e) => {
                  if (!e.target.value.trim()) {
                    update(undefined)
                    e.target.setCustomValidity('')
                    return
                  }
                  const res = safeJsonParse(e.target.value)
                  if (res.ok) {
                    update(res.value)
                    e.target.setCustomValidity('')
                  } else {
                    e.target.setCustomValidity(L('Invalid JSON', 'JSON 格式错误'))
                    e.target.reportValidity()
                  }
                }}
              />
            )}
          </label>
        )
      })}
    </fieldset>
  )
}

export function FlowInspector({
  outputOnly,
  block,
  document,
  apply,
  updateDocMeta,
  validateSource,
  loadTools,
  L,
}: {
  outputOnly?: boolean
  block?: FlowBlock
  document: FlowDocument
  apply: (value: FlowBlock, toolRequirement?: FlowDocument['requirements']['toolSlots'][string]) => void
  updateDocMeta?: (patch: Partial<FlowDocument>) => void
  loadTools: () => Promise<CanvasTool[]>
  validateSource: (source: string) => Promise<{error?: {message: string; line: number}}>
  L: Labels
}) {
  const spotlight = useSpotlight()
  const [inputsJson, setInputsJson] = useState(() => JSON.stringify(document.inputs, null, 2))
  const [outputsJson, setOutputsJson] = useState(() => JSON.stringify(document.outputs, null, 2))
  const [metaError, setMetaError] = useState('')

  useEffect(() => {
    setInputsJson(JSON.stringify(document.inputs, null, 2))
    setOutputsJson(JSON.stringify(document.outputs, null, 2))
    setMetaError('')
  }, [document.id, document.executionDigest, document.name, document.description, document.inputs, document.outputs])

  if (outputOnly) {
    const root=document.execution.root
    const probe={id:'__output_probe',type:'code' as const,usesTools:[],source:'return inputs',inputBindings:{},outputSchema:{}}
    const execution={...document.execution,root:{id:'__output_sequence',type:'sequence' as const,steps:[root,probe]}}
    const refs=validateGraphSemantics({...document,execution},probe.id).availableRefs
    return <div className="wf-inspector-stack"><NamedVariables values={document.execution.outputBindings ?? {}} refs={refs} L={L} change={outputBindings=>updateDocMeta?.({execution:{...document.execution,outputBindings}})}/></div>
  }
  if (!block) {
    const modelEntries = Object.entries(document.requirements.modelSlots)
    const toolEntries = Object.entries(document.requirements.toolSlots)
    const connEntries = Object.entries(document.requirements.connectorSlots)

    return (
      <div className="wf-inspector-stack">
        <div
          className="lg-glass lg-spotlight wf-info-card"
          onPointerMove={spotlight.onPointerMove}
          onPointerLeave={spotlight.onPointerLeave}
        >
          <StartFields schema={document.inputs} change={inputs=>updateDocMeta?.({inputs})} L={L}/>
        </div>

        {(modelEntries.length > 0 || toolEntries.length > 0 || connEntries.length > 0) && (
          <div className="lg-glass wf-info-card">
            <h3>{L('Capabilities used', '用到的模型与工具')}</h3>
            <ul className="wf-slot-list">
              {modelEntries.map(([id, slot]) => (
                <li key={'m-' + id}>
                  <Sparkles size={13} />
                  <strong>{id}</strong>
                  <span>{slot.tier}</span>
                </li>
              ))}
              {toolEntries.map(([id, slot]) => (
                <li key={'t-' + id}>
                  <Wrench size={13} />
                  <strong>{id}</strong>
                  <span>{slot.tools.join(', ')}</span>
                </li>
              ))}
              {connEntries.map(([id, slot]) => (
                <li key={'c-' + id}>
                  <ShieldCheck size={13} />
                  <strong>{id}</strong>
                  <span>{slot.connectorType}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {updateDocMeta && (
          <DisclosureRoot className="wf-sub-disclosure">
            <DisclosureSummary indicator>{L('Advanced schemas & limits', '高级 Schema 与安全限额')}</DisclosureSummary>
            <div className="wf-disclosure-form">
              <dl className="wf-kv">
                <div>
                  <dt>{L('Timeout', '单次超时')}</dt>
                  <dd><InputControl aria-label={L('Workflow timeout (seconds)','工作流超时（秒）')} type="number" min={1} step={1}
                    defaultValue={document.execution.limits.maxWallMs/1000} onChange={e=>{
                      const seconds=e.target.valueAsNumber
                      if(!Number.isInteger(seconds)||seconds<1)return
                      if(seconds*1000!==document.execution.limits.maxWallMs)updateDocMeta({execution:{...document.execution,limits:{...document.execution.limits,maxWallMs:seconds*1000}}})
                    }} onBlur={e=>{e.target.value=String(document.execution.limits.maxWallMs/1000)}}/>{L(' seconds',' 秒')}</dd>
                </div>
                <div>
                  <dt>{L('Max loops', '循环上限')}</dt>
                  <dd className="tabular">{document.execution.limits.maxTotalIterations}</dd>
                </div>
              </dl>
              <label className="wf-field">
                <span>{L('Inputs JSON Schema', 'Inputs JSON Schema')}</span>
                <TextAreaField
                  className="wf-mono"
                  rows={4}
                  value={inputsJson}
                  spellCheck={false}
                  onChange={(e) => setInputsJson(e.target.value)}
                />
              </label>
              <label className="wf-field">
                <span>{L('Outputs JSON Schema', 'Outputs JSON Schema')}</span>
                <TextAreaField
                  className="wf-mono"
                  rows={4}
                  value={outputsJson}
                  spellCheck={false}
                  onChange={(e) => setOutputsJson(e.target.value)}
                />
              </label>
              {metaError&&<p role="alert">{metaError}</p>}
              <GlassButton
                tone="secondary"
                size="sm"
                onClick={() => {
                  const pIn = safeJsonParse<FlowDocument['inputs']>(inputsJson)
                  const pOut = safeJsonParse<FlowDocument['outputs']>(outputsJson)
                  if (!pIn.ok) return setMetaError(`inputs: ${pIn.error}`)
                  if (!pOut.ok) return setMetaError(`outputs: ${pOut.error}`)
                  setMetaError('')
                  updateDocMeta({inputs: pIn.value, outputs: pOut.value})
                }}
              >
                {L('Apply raw schemas', '应用原始 Schema')}
              </GlassButton>
            </div>
          </DisclosureRoot>
        )}
      </div>
    )
  }

  return (
    <NodeBlockEditor
      key={block.id}
      block={block}
      document={document}
      apply={apply}
      validateSource={validateSource}
      loadTools={loadTools}
      L={L}
    />
  )
}

type LlmBlock=Extract<FlowBlock,{type:'llm'}>
function MessageFields({node,change,L}:{node:LlmBlock;change:(messages:NonNullable<LlmBlock['messages']>)=>void;L:Labels}){
  const messages=node.messages??[{role:'system',content:node.instructions},{role:'user',content:node.promptTemplate}]
  return <section className="wf-field">{messages.map((message,i)=><div key={i} className="wf-class-entry"><div>
    <SelectField aria-label={L('Message role','消息角色')} value={message.role} onChange={e=>change(messages.map((m,j)=>i===j?{...m,role:e.target.value as typeof m.role}:m))}>
      <option value="system">SYSTEM</option><option value="user">USER</option><option value="assistant">ASSISTANT</option></SelectField>
    <button type="button" aria-label={L('Remove message','删除消息')} onClick={()=>change(messages.filter((_,j)=>j!==i))}>×</button></div>
    <TextAreaField aria-label={message.role.toUpperCase()} rows={4} value={message.content} placeholder={L('Write your prompt','在这里写你的提示词')} onChange={e=>change(messages.map((m,j)=>i===j?{...m,content:e.target.value}:m))}/>
  </div>)}<button type="button" className="wf-branch-add" onClick={()=>change([...messages,{role:messages.at(-1)?.role==='user'?'assistant':'user',content:''}])}>{L('Add message','添加消息')}</button></section>
}

function StructuredOutputs({raw,change,L}:{raw:string;change:(next:string)=>void;L:Labels}){
  const [editor,setEditor]=useState<string|null>(null)
  const [visual,setVisual]=useState(true)
  const schema=safeJsonParse<FlowDocument['outputs']>(raw)
  if(!schema.ok)return null
  const properties=(schema.value.properties??{}) as Record<string,FlowDocument['outputs']>
  const selected=properties.structured_output
  const parsed=editor===null?undefined:safeJsonParse<FlowDocument['outputs']>(editor)
  const valid=parsed?.ok&&parsed.value?.type==='object'
  function update(value:FlowDocument['outputs']|undefined){
    if(!schema.ok)return
    const next={...properties}
    if(value)next.structured_output=value
    else delete next.structured_output
    const required=Array.isArray(schema.value.required)?schema.value.required.filter(k=>k!=='structured_output'):[]
    change(JSON.stringify({...schema.value,type:'object',properties:next,required:value?[...required,'structured_output']:required}))
  }
  return <section className="wf-field"><div className="wf-list-option"><label>{L('Structured output','结构化输出')}
    <input type="checkbox" role="switch" checked={!!selected} onChange={e=>update(e.target.checked?{type:'object',properties:{}}:undefined)}/></label></div>
    {selected&&<div className="wf-var-row"><code>structured_output</code><GlassButton onClick={()=>{setEditor(JSON.stringify(selected,null,2));setVisual(true)}}>{L('Configure','配置')}</GlassButton></div>}
    <GlassModal open={editor!==null} title={L('Structured output Schema','结构化输出 Schema')} onClose={()=>setEditor(null)}>
      <div className="wf-dialog-stack"><div className="wf-btn-row"><GlassButton aria-pressed={visual} disabled={!valid} onClick={()=>setVisual(true)}>Visual Editor</GlassButton>
        <GlassButton aria-pressed={!visual} onClick={()=>setVisual(false)}>JSON Schema</GlassButton></div>
        {visual&&editor!==null?<CodeOutputs raw={editor} change={setEditor} L={L}/>:<TextAreaField rows={12} aria-label="JSON Schema" value={editor??''} onChange={e=>setEditor(e.target.value)}/>}
        {!valid&&editor!==null&&<span role="alert">{L('Enter an object schema','请输入对象类型的 JSON Schema')}</span>}
        <div className="wf-btn-row"><GlassButton onClick={()=>setEditor(JSON.stringify({type:'object',properties:{}},null,2))}>{L('Clear','清空配置')}</GlassButton>
          <GlassButton onClick={()=>setEditor(null)}>{L('Cancel','取消')}</GlassButton>
          <GlassButton disabled={!valid} tone="primary" onClick={()=>{if(parsed?.ok&&valid){update(parsed.value);setEditor(null)}}}>{L('Save','保存')}</GlassButton></div>
      </div></GlassModal></section>
}

function NodeBlockEditor({
  block,
  document,
  apply,
  validateSource,
  loadTools,
  L,
}: {
  block: FlowBlock
  document: FlowDocument
  apply: (value: FlowBlock, toolRequirement?: FlowDocument['requirements']['toolSlots'][string]) => void
  loadTools: () => Promise<CanvasTool[]>
  validateSource: (source: string) => Promise<{error?: {message: string; line: number}}>
  L: Labels
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(() => structuredClone(block))
  const [bindingsText, setBindingsText] = useState(() =>
    'inputBindings' in block ? JSON.stringify(block.inputBindings, null, 2) : '{}',
  )
  const [schemaText, setSchemaText] = useState(() =>
    'outputSchema' in block ? JSON.stringify(block.outputSchema, null, 2) : '{}',
  )
  const [assertionsText, setAssertionsText] = useState(() =>
    'assertions' in block && block.assertions ? JSON.stringify(block.assertions, null, 2) : '[]',
  )
  const [bindKey, setBindKey] = useState('')
  const variant = 'variant' in block ? block.variant : undefined
  const preset = transformKind(block)
  const sourceByLanguage=useMemo(()=>new Map<string,string>(),[])
  const [syntax, setSyntax] = useState('')
  const [error, setError] = useState('')

  const {availableRefs:refs,refTypes} = useMemo(() => validateGraphSemantics(document, block.id), [document, block.id])
  type ToolRequirement = FlowDocument['requirements']['toolSlots'][string]
  const [toolKind, setToolKind] = useState<ToolRequirement['kind']>(block.type==='tool'?document.requirements.toolSlots[block.toolSlot]?.kind??'host_tool':'host_tool')
  const [providers,setProviders]=useState<CanvasTool[]>([])
  const [catalogLoaded,setCatalogLoaded]=useState(false)
  const [providerId,setProviderId]=useState(block.type==='tool' ? document.requirements.toolSlots[block.toolSlot]?.description ?? '' : '')
  useEffect(()=>{
    if(block.type!=='tool') return
    let active=true
    loadTools().then(items=>{
      if(active){setProviders(items.filter(item=>item.kind!=='skill'));setCatalogLoaded(true)}
    },error=>{if(active)setError(String(error))})
    return ()=>{active=false}
  },[block.type,variant,loadTools])
  const [toolMode, setToolMode] = useState<ToolRequirement['mode']>(block.type==='tool'?document.requirements.toolSlots[block.toolSlot]?.mode??(block.variant==='http'||block.variant==='agent'?'write':'read'):'read')
  const toolSlotIds = Object.keys(document.requirements.toolSlots)
  const slotRequirement=document.requirements.toolSlots[String(draft.toolSlot)]
  function usesSlotElsewhere(node:FlowBlock):boolean {
    if(node.id!==block.id && (node.type==='tool'&&node.toolSlot===draft.toolSlot ||
      node.type==='code'&&node.usesTools.includes(String(draft.toolSlot)) ||
      node.type==='llm'&&node.agentTools?.includes(String(draft.toolSlot))))return true
    return childLists(node).some(list=>list.some(usesSlotElsewhere))
  }
  const sharedSlot=block.type==='tool' && usesSlotElsewhere(document.execution.root)
  const toolNames=[...new Set(providers.filter(p=>!sharedSlot||slotRequirement?.tools.includes(p.name)&&
    slotRequirement.tools.every(name=>providers.some(other=>other.id===p.id&&other.name===name))).map(p=>p.name))]
  const modelSlotIds = Object.keys(document.requirements.modelSlots)
  const parsedBindings = useMemo(() => safeJsonParse<Record<string, unknown>>(bindingsText), [bindingsText])

  useEffect(() => {
    if (draft.type !== 'code' || draft.variant==='template' || draft.language==='python3' || typeof draft.source !== 'string') return
    const source = draft.source
    let active = true
    const timer = setTimeout(() => {
      void validateSource(source)
        .then(({error: resErr}) => {
          if (active) setSyntax(resErr ? `${L('Line', '第')} ${resErr.line} · ${resErr.message}` : '')
        })
        .catch((e) => {
          if (active) setSyntax(String(e))
        })
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [draft.type, draft.variant, draft.language, draft.source, validateSource, L])

  useLayoutEffect(() => {
    const next: Record<string, unknown> = structuredClone(draft)
    if ('inputBindings' in block) {
      const parsed = safeJsonParse(bindingsText)
      if (!parsed.ok) return setError(`inputBindings: ${parsed.error}`)
      next.inputBindings = parsed.value
    }
    if ('outputSchema' in block) {
      const parsed = safeJsonParse(schemaText)
      if (!parsed.ok) return setError(`outputSchema: ${parsed.error}`)
      next.outputSchema = parsed.value
    }
    if ('assertions' in block || block.type === 'llm' || block.type === 'code' || block.type === 'tool') {
      const parsed = safeJsonParse<unknown[]>(assertionsText)
      if (!parsed.ok) return setError(`assertions: ${parsed.error}`)
      if (Array.isArray(parsed.value) && parsed.value.length > 0) next.assertions = parsed.value
      else delete next.assertions
    }
    const slot=String(next.toolSlot)
    const current=document.requirements.toolSlots[slot]
    let requirement:ToolRequirement|undefined
    if(next.type==='tool'&&(variant?!!providerId:!current))
      requirement={kind:toolKind,mode:toolMode,tools:[String(next.toolName)],...(providerId?{description:providerId}:{})}
    else if(block.type==='tool'&&!variant&&current&&!sharedSlot&&next.toolName!==block.toolName&&!current.tools.includes(String(next.toolName)))
      requirement={...current,tools:[String(next.toolName)]}
    if(JSON.stringify(block)!==JSON.stringify(next)||requirement&&JSON.stringify(requirement)!==JSON.stringify(current)){
      apply(next as FlowBlock,requirement)
    }
  },[draft,bindingsText,schemaText,assertionsText,toolKind,toolMode,providerId])

  return (
    <div className="lg-glass wf-info-card">


      {(syntax || error) && (
        <div className="wf-alert-banner" role="alert">
          <ShieldAlert size={14} />
          <span>{syntax || error}</span>
        </div>
      )}

      {variant && parsedBindings.ok && <NodeFields types={refTypes} block={block} values={parsedBindings.value as FlowDocument['inputs']} schema={safeJsonParse<FlowDocument['outputs']>(schemaText).ok ? JSON.parse(schemaText) : {}} refs={refs} L={L} change={v=>setBindingsText(JSON.stringify(v))} updateSchema={v=>setSchemaText(JSON.stringify(v))}/>}
      {variant==='template'&&<>
        <label className="wf-field">{L('Code','代码')} · Jinja2
          <TextAreaField className="wf-mono" aria-label="Jinja2" rows={8} value={String(draft.source??'')} onChange={e=>setDraft({...draft,source:e.target.value})}/>
        </label>
        <details><summary>{L('Output variables','输出变量')}</summary><code>output · String</code></details>
      </>}
      {preset && parsedBindings.ok && <div className="wf-inspector-stack">
        <label className="wf-field">
          {preset === 'extract' ? L('Read fields from', '从哪份数据取值') : L('Text source', '要处理的内容')}
          <SelectField value={typeof parsedBindings.value.value === 'string' ? '@literal' : String((parsedBindings.value.value as {$ref?:string})?.$ref ?? '')}
            onChange={e => setBindingsText(JSON.stringify({...parsedBindings.value, value:e.target.value === '@literal' ? '' : {$ref:e.target.value}}))}>
            {preset !== 'extract' && <option value="@literal">{L('Enter text', '直接输入文本')}</option>}
            {refs.map(ref => <option key={ref} value={ref}>{ref === '$.inputs' ? L('All workflow inputs', '工作流的全部输入') : ref.replace('$.inputs.', L('Input · ', '开始节点 · ')).replace('$.steps.', L('Step · ', '步骤 · ')).replace('.outputs', L(' · output', ' · 输出'))}</option>)}
          </SelectField>
        </label>
        {typeof parsedBindings.value.value === 'string' && <TextAreaField aria-label={L('Original text','原文')} placeholder={L('Enter the original text','输入要处理的原文')} value={parsedBindings.value.value}
          onChange={e=>setBindingsText(JSON.stringify({...parsedBindings.value,value:e.target.value}))}/>}
        {preset === 'text' && <fieldset className="wf-operation-list"><legend>{L('How should the text change?', '怎么处理这段文字？')}</legend>
          {[
            ['prefix', L('Add text at the beginning','在开头加文字')], ['suffix', L('Add text at the end','在末尾加文字')],
            ['trim', L('Trim surrounding whitespace','去掉首尾空白')], ['upper', L('Uppercase letters','英文字母转大写')], ['lower', L('Lowercase letters','英文字母转小写')],
          ].map(([operation,label]) => <label key={operation}><input type="radio" name={'operation-'+block.id} checked={parsedBindings.value.operation === operation}
            onChange={()=>setBindingsText(JSON.stringify({...parsedBindings.value,operation}))}/>{label}</label>)}
        </fieldset>}
        {(preset !== 'text' || ['prefix','suffix'].includes(String(parsedBindings.value.operation))) && <label className="wf-field">
          {preset === 'template' ? L('Template · {{input}} inserts your content','模板正文 · 用 {{input}} 插入原文') : preset === 'extract' ? L('Field to extract','要取出的字段') : parsedBindings.value.operation === 'prefix' ? L('Text to prepend','在开头加什么') : L('Text to append','在末尾加什么')}
          <TextAreaField placeholder={preset === 'extract' ? 'order.total' : preset === 'template' ? '{{input}}' : undefined}
            value={String(parsedBindings.value[transforms[preset].field]??'')} onChange={e=>setBindingsText(JSON.stringify({...parsedBindings.value,[transforms[preset].field]:e.target.value}))}/>
        </label>}
        <small>{preset === 'extract' ? L('For nested fields, use a dot, e.g. order.total. The output keeps the field’s original type.', '例如 order.total 会取出订单中的 total。输出保留该字段的原始类型。') : L('Outputs text that the next step can use.', '输出一段文本，下一步可直接选用。')}</small>
      </div>}
      {draft.type === 'code' && !preset && !variant && (
        <>
          {parsedBindings.ok && <NamedVariables input values={parsedBindings.value as FlowDocument['inputs']} refs={refs} L={L} change={v=>setBindingsText(JSON.stringify(v))}/>}
          <label className="wf-field">{L('Language','语言')}
            <SelectField value={String(draft.language??'javascript')} onChange={e=>{
              sourceByLanguage.set(String(draft.language??'javascript'),String(draft.source??''))
              setSyntax('')
              setDraft({...draft,language:e.target.value,source:sourceByLanguage.get(e.target.value)??(e.target.value==='python3'
                ? 'def main(**inputs):\n    return inputs' : 'return inputs')})
            }}><option value="python3">PYTHON3</option><option value="javascript">JAVASCRIPT</option></SelectField>
          </label>
          <label className="wf-field">
            <span>{L('Code','代码')}</span>
            <TextAreaField
              className="wf-mono wf-code-editor"
              rows={8}
              spellCheck={false}
              value={String(draft.source ?? '')}
              onChange={(e) => setDraft({...draft, source: e.target.value})}
            />
          </label>
          <CodeOutputs raw={schemaText} change={setSchemaText} L={L}/>
          {draft.language!=='python3' && toolSlotIds.length > 0 && (
            <div className="wf-field">
              <span>{L('Allowed tools inside script', '脚本可调用的工具权限')}</span>
              <div className="wf-check-grid">
                {toolSlotIds.map((slot) => {
                  const selected = Array.isArray(draft.usesTools) && draft.usesTools.includes(slot)
                  return (
                    <label key={slot} className="wf-inline-check">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(e) => {
                          const curr = Array.isArray(draft.usesTools) ? [...draft.usesTools] : []
                          const next = e.target.checked ? [...new Set([...curr, slot])] : curr.filter((x) => x !== slot)
                          setDraft({...draft, usesTools: next})
                        }}
                      />
                      <span>{slot}</span>
                    </label>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}

      {block.type==='llm' && variant==='agent' && <AgentSettings value={draft as Extract<FlowBlock,{type:'llm'}>} change={setDraft} flow={document} loadTools={loadTools} L={L}/>}
      {draft.type === 'llm' && variant!=='agent' && (
        <>
          {!variant?<MessageFields node={draft as Extract<FlowBlock,{type:'llm'}>} change={messages=>setDraft({...draft,messages})} L={L}/>:<>
          <label className="wf-field">
            <span>{L('Instructions', '模型角色与规则')}</span>
            <TextAreaField
              rows={3}
              value={String(draft.instructions ?? '')}
              onChange={(e) => setDraft({...draft, instructions: e.target.value})}
            />
          </label>
          <label className="wf-field">
            <span>{L('Prompt template', '提示词模板')}</span>
            <TextAreaField
              rows={4}
              value={String(draft.promptTemplate ?? '')}
              onChange={(e) => setDraft({...draft, promptTemplate: e.target.value})}
            />
          </label>
          </>}
          {modelSlotIds.length > 0 && (
            <label className="wf-field">
              <span>{L('Model slot', '模型偏好')}</span>
              <SelectField
                value={String(draft.modelSlot ?? '')}
                onChange={(e) => setDraft({...draft, modelSlot: e.target.value})}
              >
                {!modelSlotIds.includes(String(draft.modelSlot ?? '')) && (
                  <option value={String(draft.modelSlot ?? '')}>{String(draft.modelSlot ?? '')}</option>
                )}
                {modelSlotIds.map((s) => (
                  <option key={s} value={s}>
                    {s} ({document.requirements.modelSlots[s]?.tier})
                  </option>
                ))}
              </SelectField>
            </label>
          )}
        </>
      )}

      {draft.type==='llm'&&!variant&&<StructuredOutputs raw={schemaText} change={setSchemaText} L={L}/>}
      {draft.type==='tool' && variant && <label className="wf-field">{L('Service','执行服务')}
        <SelectField value={providerId ? JSON.stringify([providerId,draft.toolName]) : ''} onChange={e=>{
          const [connection,name]=JSON.parse(e.target.value) as [string,string]
          setProviderId(connection)
          setToolKind(providers.find(t=>t.id===connection)?.kind==='mcp'?'mcp':'host_tool')
          setDraft({...draft,toolSlot:block.id,toolName:name})
        }}>
          <option value="" disabled>{L('Select a connected tool','选择已连接的工具')}</option>
          {providers.map(t=><option key={t.id+':'+t.name} value={JSON.stringify([t.id,t.name])}>{t.name} · {t.id}</option>)}
        </SelectField>
        {!providers.length && <small>{L('Connect a provider under Tools & MCP.','在「工具与 MCP」中连接提供此功能的服务。')}</small>}
      </label>}
      {draft.type === 'tool' && !variant && (
        <>
          <label className="wf-field">
            <span>{L('Workflow tool slot', '工作流工具槽位')}</span>
            <InputControl list="workflow-tool-slots" value={String(draft.toolSlot ?? '')}
              onChange={e => {
                const toolSlot = e.target.value
                const toolName = document.requirements.toolSlots[toolSlot]?.tools[0] ?? draft.toolName
                setDraft({...draft, toolSlot, toolName})
              }} />
            <datalist id="workflow-tool-slots">{toolSlotIds.map(slot => <option key={slot} value={slot} />)}</datalist>
          </label>
          {!document.requirements.toolSlots[String(draft.toolSlot)] && <>
            <label className="wf-field"><span>{L('Source type', '来源类型')}</span>
              <SelectField value={toolKind} onChange={e => setToolKind(e.target.value as ToolRequirement['kind'])}>
                <option value="host_tool">{L('Harness tool', 'Harness 工具')}</option><option value="mcp">MCP</option>
                <option value="connector">{L('Connector', '连接器')}</option><option value="browser">{L('Browser', '浏览器')}</option>
                <option value="sandbox_shell">{L('Sandbox shell', '沙箱终端')}</option>
              </SelectField>
            </label>
            <label className="wf-field"><span>{L('Access', '访问方式')}</span>
              <SelectField value={toolMode} onChange={e => setToolMode(e.target.value as ToolRequirement['mode'])}>
                <option value="read">{L('Read', '读取')}</option><option value="write">{L('Write', '写入')}</option>
              </SelectField>
            </label>
          </>}
          <label className="wf-field">
            <span>{L('Tool name', '具体工具动作')}</span>
              <SelectField
                value={String(draft.toolName ?? '')}
                onChange={(e) => setDraft({...draft, toolName: e.target.value})}
              >
                {!toolNames.includes(String(draft.toolName)) && <option disabled value={String(draft.toolName??'')}>
                  {catalogLoaded ? L('Unavailable','当前不可用') : L('Loading tools…','正在读取工具…')} · {String(draft.toolName??'')}
                </option>}
                {toolNames.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectField>
          </label>
        </>
      )}

      {draft.type==='approval'&&<HumanFields block={draft as Extract<FlowBlock,{type:'approval'}>} change={setDraft} L={L}/>}

      {draft.type === 'forEach' && (
        <>
          {draft.until ? <LoopFields loop={draft as Extract<FlowBlock,{type:'forEach'}>} flow={document} change={setDraft} L={L}/> : (          <label className="wf-field">
            <span>{L('List to loop over', '要遍历的数据列表')}</span>
            <SelectField
              value={String(draft.collectionRef ?? '')}
              onChange={(e) => setDraft({...draft, collectionRef: e.target.value})}
            >
              {!refs.includes(String(draft.collectionRef ?? '')) && (
                <option value={String(draft.collectionRef ?? '')}>{String(draft.collectionRef ?? '')}</option>
              )}
              {refs.map((ref) => (
                <option key={ref} value={ref}>
                  {ref}
                </option>
              ))}
            </SelectField>
          </label>)}
          {!draft.until&&block.type==='forEach'&&<>
            <label className="wf-field">{L('Output variable','输出变量')}
              <SelectField value={String(draft.resultRef??'')} onChange={e=>setDraft({...draft,resultRef:e.target.value||undefined})}>
                <option value="">{L('Last step output','最后一个步骤的输出')}</option>
                {['$.loop.item','$.loop.index',...flattenOrderedSteps(block.body,block.id).filter(n=>!['sequence','parallel'].includes(n.type)).map(n=>'$.steps.'+n.id+'.outputs')].map(path=><option key={path}>{path}</option>)}
              </SelectField>
            </label>
            <label className="wf-field">{L('Parallel mode','并行模式')}<input type="checkbox" checked={Number(draft.parallelism??1)>1} onChange={e=>setDraft({...draft,parallelism:e.target.checked?2:1})}/></label>
            {Number(draft.parallelism)>1&&<label className="wf-field">{L('Parallelism','最大并行数')}<InputControl type="number" min={2} max={10} value={String(draft.parallelism)} onChange={e=>setDraft({...draft,parallelism:Math.max(2,Math.min(10,Number(e.target.value)))})}/></label>}
            <label className="wf-field">{L('Error response method','错误响应方法')}
              <SelectField value={String(draft.iterationError??'terminate')} onChange={e=>setDraft({...draft,iterationError:e.target.value})}><option value="terminate">{L('Terminate on error','错误时终止')}</option><option value="continue">{L('Continue on error','忽略错误并继续')}</option><option value="remove">{L('Remove failed outputs','移除错误输出')}</option></SelectField>
            </label>
            <label className="wf-field">{L('Flatten output','扁平化输出')}<input type="checkbox" checked={draft.flatten===true} onChange={e=>setDraft({...draft,flatten:e.target.checked})}/></label>
          </>}
          <label className="wf-field">
            <span>{L('Max loop items', '单次最多循环次数')}</span>
            <InputControl
              type="number"
              min={1}
              max={1000}
              value={String(draft.maxIterations ?? 1)}
              onChange={(e) => setDraft({...draft, maxIterations: Math.max(1, e.target.valueAsNumber || 1)})}
            />
          </label>
        </>
      )}

      {draft.type === 'parallel' && (
        <label className="wf-field">
          <span>{L('Max parallel lanes', '最大并发路数')}</span>
          <InputControl
            type="number"
            min={1}
            max={32}
            value={String(draft.maxConcurrency ?? 2)}
            onChange={(e) => setDraft({...draft, maxConcurrency: Math.max(1, e.target.valueAsNumber || 1)})}
          />
        </label>
      )}

      {block.type === 'llm' && <label className="wf-field"><span>{L('Output repair attempts','输出修复次数')}</span>
        <InputControl type="number" min={0} max={3} value={Number((draft.repair as {maxAttempts:number}).maxAttempts)} onChange={e => setDraft({...draft,repair:{maxAttempts:Number(e.target.value)}})}/>
      </label>}
      {(block.type === 'code' || block.type === 'tool') && <label className="wf-field"><span>{L('On error','步骤失败时')}</span>
        <SelectField value={String(draft.onError ?? 'fail')} onChange={e => setDraft({...draft,onError:e.target.value})}>
          <option value="fail">{L('Stop','停止运行')}</option><option value="skip">{L('Skip step','跳过此步')}</option>
        </SelectField>
      </label>}
      {!variant && !preset && block.type!=='code' && 'inputBindings' in block && (
        <div className="wf-field">
          <span>{L('Variable wiring (Inputs from upstream)', '变量接收配置')}</span>
          {parsedBindings.ok && Object.keys(parsedBindings.value).length > 0 && (
            <div className="wf-wiring-pills">
              {Object.entries(parsedBindings.value).map(([k, v]) => {
                const refVal = v && typeof v === 'object' && '$ref' in v ? String((v as {$ref: string}).$ref) : JSON.stringify(v)
                return (
                  <div key={k} className="wf-wiring-chip">
                    <code title={k}>{k}</code>
                    <span>←</span>
                    <code title={refVal}>{refVal}</code>
                    <button
                      type="button"
                      className="wf-node-mini-btn"
                      aria-label={L('Remove binding', '删除绑定')}
                      onClick={() => {
                        const next = {...parsedBindings.value}
                        delete next[k]
                        setBindingsText(JSON.stringify(next, null, 2))
                      }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div className="wf-ref-bar">
            <InputControl
              placeholder={L('Variable alias (optional)', '变量别名（可选）')}
              value={bindKey}
              onChange={(e) => setBindKey(e.target.value)}
            />
            <SelectField
              aria-label={L('Output reference', '输出引用')}
              value=""
              onChange={(e) => {
                const ref = e.target.value
                if (!ref) return
                if (!parsedBindings.ok) return setError(parsedBindings.error)
                const name = bindKey.trim() || ref.split('.').at(-1)!
                if (Object.hasOwn(parsedBindings.value, name)) return setError(L('Variable name in use. Enter another alias.', '变量名已使用，请填写其他别名。'))
                setBindingsText(JSON.stringify({...parsedBindings.value, [name]: {$ref: ref}}, null, 2))
                setBindKey('')
                setError('')
              }}
            >
              <option value="">{L('Pick upstream source…', '选择上游数据来源…')}</option>
              {refs.map((ref) => (
                <option key={ref} value={ref}>
                  {ref}
                </option>
              ))}
            </SelectField>
          </div>
          <DisclosureRoot className="wf-sub-disclosure">
            <DisclosureSummary indicator>{L('Edit raw wiring JSON', '编辑原始变量映射 JSON')}</DisclosureSummary>
            <div className="wf-disclosure-form">
              <TextAreaField
                className="wf-mono"
                rows={4}
                spellCheck={false}
                value={bindingsText}
                onChange={(e) => setBindingsText(e.target.value)}
              />
            </div>
          </DisclosureRoot>
        </div>
      )}

      {'outputSchema' in block && (
        <DisclosureRoot className="wf-sub-disclosure">
          <DisclosureSummary indicator>{L('Output validation & assertions', '高级输出校验与断言')}</DisclosureSummary>
          <div className="wf-disclosure-form">
            <label className="wf-field">
              <span>{L('Output Schema', '输出 Schema')}</span>
              <TextAreaField
                className="wf-mono"
                rows={4}
                spellCheck={false}
                value={schemaText}
                onChange={(e) => setSchemaText(e.target.value)}
              />
            </label>
            <label className="wf-field">
              <span>{L('Assertions (JSON array)', '断言规则 (JSON 数组)')}</span>
              <TextAreaField
                className="wf-mono"
                rows={3}
                spellCheck={false}
                value={assertionsText}
                onChange={(e) => setAssertionsText(e.target.value)}
              />
            </label>
          </div>
        </DisclosureRoot>
      )}
    </div>
  )
}

function stepMarkerIcon(state: string) {
  if (state === 'passed') return <Check size={11} />
  if (state === 'running') return <Loader2 size={11} className="spin" />
  if (state === 'failed' || state === 'uncertain') return <AlertTriangle size={11} />
  if (state === 'waiting_approval' || state === 'paused') return <ShieldAlert size={11} />
  return <span className="wf-dot-pending" />
}

function summarizeVal(v: unknown): string {
  if (v === undefined) return ''
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > 64 ? `${s.slice(0, 64)}…` : s
}

export function WorkflowVerifyPanel({
  document,
  input,
  onInputChange,
  run,
  runningVerify,
  selectedNodeId,
  onSelectNode,
  onVerifyRun,
  onRunStep,
  onResumeStep,
  onDecideApproval,
  diagnostics,
  L,
}: {
  document: FlowDocument
  input: string
  onInputChange: (v: string) => void
  run?: FlowRunDetail
  runningVerify?: boolean
  selectedNodeId: string
  onSelectNode: (id: string) => void
  onVerifyRun: () => void
  onRunStep: () => void
  onResumeStep: () => void
  onDecideApproval: (approvalId: string, approve: boolean, actionId?:string) => void
  diagnostics: FlowCompileDiagnostic[]
  L: Labels
}) {
  const spotlight = useSpotlight()
  const [runTab,setRunTab] = useState<'result'|'detail'|'trace'>('result')
  const [expandedStep, setExpandedStep] = useState<string>('')
  const inputValid = safeJsonParse(input).ok

  const plannedSteps = useMemo(
    () => flattenOrderedSteps(document.execution.root, document.execution.root.id),
    [document.execution.root],
  )
  const timelineItems = (run?.steps ?? []).map(step => ({
    ...step, type: plannedSteps.find(plan => plan.id === step.nodeId)?.type ?? document.execution.root.type,
  }))

  const totalCount = Math.max(1, timelineItems.length)
  const doneCount = timelineItems.filter((s) => s.state === 'passed' || s.state === 'skipped').length
  const pct = runningVerify
    ? Math.min(90, Math.max(18, Math.round(((doneCount + 0.5) / totalCount) * 100)))
    : run?.state === 'passed'
      ? 100
      : run
        ? Math.max(15, Math.round((doneCount / totalCount) * 100))
        : 0

  const isWorking = runningVerify || run?.state === 'running'
  const isPassed = run?.state === 'passed'
  const isFailed = run?.state === 'failed' || run?.state === 'uncertain' || run?.state === 'cancelled'
  const isWaiting = run?.state === 'waiting_approval' || run?.state === 'paused'

  const autoFocusId = useMemo(
    () => timelineItems.find((s) => s.state === 'failed' || s.state === 'waiting_approval')?.nodeId ?? timelineItems.at(-1)?.nodeId ?? '',
    [timelineItems],
  )
  const activeStepId = expandedStep || String(timelineItems.findIndex(step => step.nodeId === autoFocusId))

  return (
    <div className="wf-inspector-stack">
          <nav className="wf-btn-row wf-run-tabs" aria-label={L('Test report','测试报告')}>
            {([['result',L('Result','结果')],['detail',L('Details','详情')],['trace',L('Trace','追踪')]] as const).map(([id,label]) =>
              <button type="button" className="lg-pill-btn" key={id} aria-pressed={runTab === id} onClick={() => setRunTab(id)}>{label}</button>)}
          </nav>
      <div className="lg-glass wf-info-card" hidden={!!run && runTab !== 'result'}>
        {document.fixtures.samples.length > 0 && (
          <div className="wf-sample-strip">
            <span className="wf-sub-label">{L('Quick test presets', '快速样例')}</span>
            <div className="wf-btn-row">
              {document.fixtures.samples.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="lg-pill-btn"
                  onClick={() => onInputChange(JSON.stringify(s.inputs, null, 2))}
                >
                  <FlaskConical size={11} />
                  <span>{s.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            onVerifyRun()
          }}
        >
          <FlowInputs key={document.executionDigest} schema={document.inputs} value={input} change={onInputChange} L={L} />
          <div className="wf-btn-row">
            <GlassButton
              type="submit"
              tone="primary"
              busy={runningVerify}
              disabled={!inputValid || diagnostics.length > 0}
              icon={<Play size={14} />}
            >
              <span>{L('Verify & Run', '运行验证效果')}</span>
            </GlassButton>
            {run?.state === 'paused' ? (
              <GlassButton tone="secondary" icon={<StepForward size={14} />} onClick={onResumeStep}>
                <span>{L('Next step', '继续下一步')}</span>
              </GlassButton>
            ) : (
              <GlassButton
                tone="secondary"
                disabled={!inputValid || diagnostics.length > 0 || runningVerify}
                icon={<StepForward size={14} />}
                onClick={onRunStep}
              >
                <span>{L('Step through', '逐步调试')}</span>
              </GlassButton>
            )}
          </div>
        </form>
      </div>

      {run?.state === 'waiting_approval' && run.approvalId && (
        <WorkflowApprovalCard
          kind="permission"
          id={run.approvalId}
          title={L('Workflow execution requires confirmation', '此步骤需要人工确认')}
          notice={run.pendingForm?.content??L('Approve to continue executing this step, or decline to stop.', '点击批准将继续执行下一步；拒绝则安全中止运行。')}
          status={L('Waiting approval', '待确认')}
          L={L}
        >
          <div className="wf-btn-row" style={{marginTop: 8}}>
            {run.pendingForm?run.pendingForm.actions.map(action=><GlassButton key={action.id} onClick={()=>onDecideApproval(run.approvalId!,true,action.id)}>{action.label}</GlassButton>):<GlassButton tone="primary" size="sm" icon={<Check size={14} />} onClick={() => onDecideApproval(run.approvalId!, true)}>
              <span>{L('Approve & continue', '批准继续')}</span>
            </GlassButton>}
            <GlassButton tone="danger" size="sm" icon={<X size={14} />} onClick={() => onDecideApproval(run.approvalId!, false)}>
              <span>{L('Decline', '拒绝')}</span>
            </GlassButton>
          </div>
        </WorkflowApprovalCard>
      )}

      {(run || runningVerify) && (
        <div
          className={`lg-glass lg-spotlight km-sheen-host wf-pipeline-card ${isWorking ? 'ah-glass-elevated' : ''}`}
          onPointerMove={spotlight.onPointerMove}
          onPointerLeave={spotlight.onPointerLeave}
        >
          {isWorking && <span className="km-sheen-beam" aria-hidden="true" />}

          <div className="wf-pipeline-head">
            <div className="wf-pipeline-summary-row">
              <CircularProgress
                value={pct}
                tone={isPassed ? 'success' : isFailed ? 'danger' : isWaiting ? 'warning' : 'info'}
                size={44}
              />
              <div className="wf-pipeline-summary-meta">
                <div className="wf-card-row">
                  <strong>
                    {isWorking
                      ? L('Verifying workflow steps…', '正在按时序检验步骤…')
                      : isPassed
                        ? L('Verification passed', '效果验证通过 · 已跑通')
                        : isWaiting
                          ? L('Paused at step gate', '流程已暂停')
                          : L('Verification failed', '执行校验未通过')}
                  </strong>
                  <span
                    className={`gate-risk-badge ${
                      isPassed ? 'is-approved' : isFailed ? 'is-denied' : ''
                    }`}
                  >
                    {isPassed ? <ShieldCheck size={11} /> : isFailed ? <ShieldAlert size={11} /> : null}
                    <span className="tabular">
                      {L('Current path · completed records', '本次路径 · 已完成记录')} {doneCount}/{timelineItems.length}
                    </span>
                  </span>
                </div>
                <LinearProgressBar
                  value={pct}
                  tone={isPassed ? 'success' : isFailed ? 'danger' : isWaiting ? 'warning' : 'info'}
                  shimmer={isWorking}
                />
              </div>
            </div>

            {run?.error && (
              <div className="wf-alert-banner" role="alert">
                <ShieldAlert size={14} />
                <span>{run.error}</span>
                <button className="lg-pill-btn" onClick={()=>setRunTab('trace')}>{L('Inspect trace','查看追踪')}</button>
              </div>
            )}
          </div>


          {run && runTab === 'detail' && <div className="wf-inspector-stack">
            <strong>{L('Run details','运行详情')}</strong>
            <span>{L('Recorded steps','已记录步骤')} · {timelineItems.length}</span>
            {run.started !== undefined && <span>{L('Started','开始时间')} · {new Date(run.started).toLocaleString()}</span>}
            {run.started !== undefined && run.ended !== undefined && <span>{L('Duration','耗时')} · {run.ended-run.started} ms</span>}
            <span>{L('Tool calls','工具调用')} · {run.toolCalls ?? 0}</span>
            <JsonTreeInspector value={run.inputs} title={L('Run input','本次输入')} defaultExpandDepth={2}/>
            {run.output != null && <JsonTreeInspector value={run.output} title={L('Run output','本次输出')} defaultExpandDepth={2}/>}
            <small>{L('Run ID','运行编号')} · {run.runId}</small>
          </div>}
          {runTab === 'trace' && <div className="ah-rv-steps">
            {!timelineItems.length && <p>{L('No steps recorded yet.', '尚无步骤记录。')}</p>}
            {timelineItems.map((step,index) => {
              const isOpen = activeStepId === String(index)
              const outSummary = summarizeVal(step.output)
              return (
                <div key={step.nodeId + index} className="ah-rv-step">
                  <div
                    className={`ah-rv-mark ${
                      step.state === 'passed'
                        ? 'is-done'
                        : step.state === 'running'
                          ? 'is-running'
                          : step.state === 'failed'
                            ? 'is-failed'
                            : ''
                    }`}
                  >
                    {stepMarkerIcon(step.state)}
                  </div>

                  <div className="wf-pipe-row-body">
                    <button
                      type="button"
                      className="wf-pipe-trigger"
                      aria-expanded={isOpen}
                      onClick={() => {
                        setExpandedStep(isOpen ? 'closed' : String(index))
                        onSelectNode(step.nodeId)
                      }}
                    >
                      <div className="wf-pipe-title">
                        <strong>{friendlyKindName(step.type, L)}</strong>
                        <span title={step.nodeId}>{document.meta?.nodeTitles?.[step.nodeId] ?? step.nodeId}</span>
                        {step.started !== undefined && step.ended !== undefined && <small>{step.ended-step.started} ms</small>}
                      </div>
                      <span className="wf-pipe-preview">
                        {step.error ? step.error : outSummary || (step.state === 'pending' ? L('Pending', '等待中') : step.state)}
                      </span>
                      <ChevronDown size={13} className={`trace-chevron ${isOpen ? 'is-open' : ''}`} />
                    </button>

                    <div className="ah-fold" data-open={isOpen && (step.inputs !== undefined || step.output !== undefined || !!step.error)}>
                      <div>
                        <div className="wf-pipe-detail">
                          {step.inputs !== undefined && (
                            <JsonTreeInspector value={step.inputs} title={L('Step inputs', '输入参数')} defaultExpandDepth={1} />
                          )}
                          {step.output !== undefined && (
                            <JsonTreeInspector value={step.output} title={L('Step output', '输出数据')} defaultExpandDepth={2} />
                          )}
                          {step.error && (
                            <div className="wf-io-snapshot">
                              <span className="wf-sub-label">{L('Error', '异常信息')}</span>
                              <pre className="trace-code-block">{step.error}</pre>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>}

          {runTab === 'result' && run?.output != null && (
            <div className="wf-pipeline-foot">
              <div className="wf-card-row">
                <span className="wf-sub-label">{L('Final workflow output', '工作流最终输出结果')}</span>
                {document.status === 'verified' && isPassed && (
                  <span className="gate-risk-badge is-approved">
                    <Check size={11} />
                    <span>{L('Verified', '已通过验证')}</span>
                  </span>
                )}
              </div>
              <JsonTreeInspector value={run.output} title={L('Final output', '最终结果')} defaultExpandDepth={2} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function CodeOutputs({raw,change,L}:{raw:string;change:(raw:string)=>void;L:Labels}){
  const parsed=safeJsonParse<FlowDocument['outputs']>(raw)
  if(!parsed.ok)return null
  const schema=parsed.value
  const entries=Object.entries((schema.properties??{}) as Record<string,FlowDocument['outputs']>)
  function write(rows:typeof entries){change(JSON.stringify({...schema,type:'object',properties:Object.fromEntries(rows),required:rows.map(([key])=>key)}))}
  return <section className="wf-field"><strong>{L('Output variables','输出变量')}</strong>
    {entries.map(([key,field],i)=><div className="wf-var-row" key={i}>
      <InputControl key={key} defaultValue={key} aria-label={L('Output name','输出变量名')} onBlur={e=>{
        const name=e.target.value.trim()
        if(!name||name!==key&&entries.some(([k])=>name===k)){e.target.value=key;return}
        write(entries.map(([k,v])=>[k===key?name:k,v]))
      }}/>
      <SelectField aria-label={L('Type','类型')} value={String(field.type??'string')} onChange={e=>write(entries.map(([k,v])=>[k,k===key?{type:e.target.value}:v]))}>
        {['string','number','boolean','object','array'].map(type=><option key={type}>{type}</option>)}
      </SelectField><button aria-label={L('Remove','移除')} onClick={()=>write(entries.filter(([k])=>k!==key))}><X size={14}/></button>
    </div>)}
    <button className="wf-branch-add" onClick={()=>{
      let name='result',i=2
      while(entries.some(([key])=>key===name))name='result'+i++
      write([...entries,[name,{type:'string'}]])
    }}><Plus size={14}/>{L('Add output variable','添加输出变量')}</button></section>
}
