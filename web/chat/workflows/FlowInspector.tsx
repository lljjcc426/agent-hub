import {transformKind,transforms} from './transforms.ts'
import {useEffect, useMemo, useState} from 'react'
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
  JsonTreeInspector,
  LinearProgressBar,
} from '../lumina/LuminaPrimitives.tsx'
import {WorkflowApprovalCard} from '../lumina/WorkflowApprovalCards.tsx'
import {useSpotlight} from '../lumina/use-spotlight.ts'
import {friendlyKindName, type Labels} from './FlowCanvas.tsx'
import {
  fieldsToSchema,
  safeJsonParse,
  schemaToFields,
  type SchemaFieldType,
  type VisualSchemaField,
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
  const properties = schema.properties
  const parsed = safeJsonParse<Record<string, unknown>>(value)
  const hasProps =
    !!properties && !Array.isArray(properties) && typeof properties === 'object' && Object.keys(properties).length > 0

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
        const type = meta.type
        const enumVals = Array.isArray(meta.enum) ? meta.enum.map(String) : undefined
        const required = Array.isArray(schema.required) && schema.required.includes(key)
        const desc = typeof meta.description === 'string' ? meta.description : undefined
        const update = (v: unknown) => change(JSON.stringify({...data, [key]: v}, null, 2))
        return (
          <label className="wf-field" key={key}>
            <span>
              {key}
              {desc ? <small className="wf-muted-inline"> · {desc}</small> : null}
              {required ? <em className="wf-req"> *</em> : null}
            </span>
            {enumVals ? (
              <SelectField
                value={data[key] === undefined ? '' : String(data[key])}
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
                value={data[key] === undefined ? '' : String(data[key])}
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
                value={typeof data[key] === 'number' ? String(data[key]) : ''}
                onChange={(e) => update(e.target.value === '' ? undefined : e.target.valueAsNumber)}
              />
            ) : type === 'string' ? (
              <InputControl
                required={required}
                value={typeof data[key] === 'string' ? data[key] : ''}
                onChange={(e) => update(e.target.value)}
              />
            ) : (
              <TextAreaField
                className="wf-mono"
                rows={3}
                required={required}
                spellCheck={false}
                defaultValue={data[key] === undefined ? '' : JSON.stringify(data[key], null, 2)}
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
  L,
}: {
  outputOnly?: boolean
  block?: FlowBlock
  document: FlowDocument
  apply: (value: unknown, toolRequirement?: FlowDocument['requirements']['toolSlots'][string]) => Promise<void>
  updateDocMeta?: (patch: Partial<FlowDocument>) => void
  validateSource: (source: string) => Promise<{error?: {message: string; line: number}}>
  L: Labels
}) {
  const spotlight = useSpotlight()
  const [name, setName] = useState(document.name)
  const [desc, setDesc] = useState(document.description)
  const [inputFields, setInputFields] = useState<VisualSchemaField[]>(() => schemaToFields(document.inputs).fields)
  const [inputsJson, setInputsJson] = useState(() => JSON.stringify(document.inputs, null, 2))
  const [outputsJson, setOutputsJson] = useState(() => JSON.stringify(document.outputs, null, 2))
  const [metaError, setMetaError] = useState('')

  useEffect(() => {
    setName(document.name)
    setDesc(document.description)
    setInputFields(schemaToFields(document.inputs).fields)
    setInputsJson(JSON.stringify(document.inputs, null, 2))
    setOutputsJson(JSON.stringify(document.outputs, null, 2))
    setMetaError('')
  }, [document.id, document.executionDigest, document.name, document.description, document.inputs, document.outputs])

  if (outputOnly) return <div className="wf-inspector-stack">
    <label className="wf-field">{L('Final output schema','最终结果的格式')}
      <TextAreaField rows={8} className="wf-mono" value={outputsJson} onChange={e=>setOutputsJson(e.target.value)}/>
    </label>
    <small>{L('The last step supplies the result. This schema validates it.', '最后一步产生工作流结果。运行结束时，按此格式校验结果。')}</small>
    {metaError && <p role="alert">{metaError}</p>}
    <GlassButton onClick={()=>{
      const result=safeJsonParse<FlowDocument['outputs']>(outputsJson)
      if (!result.ok) return setMetaError(result.error)
      setMetaError('')
      updateDocMeta?.({outputs:result.value})
    }}>{L('Apply','应用更改')}</GlassButton>
  </div>
  if (!block) {
    const modelEntries = Object.entries(document.requirements.modelSlots)
    const toolEntries = Object.entries(document.requirements.toolSlots)
    const connEntries = Object.entries(document.requirements.connectorSlots)
    const canSimpleFields = schemaToFields(document.inputs).simple

    return (
      <div className="wf-inspector-stack">
        <div
          className="lg-glass lg-spotlight wf-info-card"
          onPointerMove={spotlight.onPointerMove}
          onPointerLeave={spotlight.onPointerLeave}
        >
          <div className="wf-card-row">
            <strong>{L('Workflow overview', '工作流基本信息')}</strong>
            <span className={`gate-risk-badge ${document.status === 'verified' ? 'is-approved' : ''}`}>
              {document.status === 'verified' ? <Check size={11} /> : null}
              <span>{document.status === 'verified' ? L('Verified', '已验证') : L('Unverified', '待验证')}</span>
            </span>
          </div>

          <label className="wf-field">
            <span>{L('Name', '名称')}</span>
            <InputControl value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="wf-field">
            <span>{L('Description', '功能说明')}</span>
            <TextAreaField rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </label>

          {canSimpleFields && (
            <div className="wf-field">
              <div className="wf-card-row">
                <span>{L('Input parameters', '工作流输入参数')}</span>
                <button
                  type="button"
                  className="lg-pill-btn"
                  onClick={() =>
                    setInputFields((prev) => [
                      ...prev,
                      {name: `param_${prev.length + 1}`, type: 'string', required: true},
                    ])
                  }
                >
                  <Plus size={12} />
                  <span>{L('Add param', '添加参数')}</span>
                </button>
              </div>
              {inputFields.length === 0 ? (
                <p className="wf-muted-text">{L('No input fields defined.', '当前无需入参，点击上方可添加。')}</p>
              ) : (
                <div className="wf-param-rows">
                  {inputFields.map((field, idx) => (
                    <div key={idx} className="wf-param-row">
                      <InputControl
                        placeholder={L('Field key', '字段名')}
                        value={field.name}
                        onChange={(e) => {
                          const next = [...inputFields]
                          next[idx] = {...field, name: e.target.value}
                          setInputFields(next)
                          setInputsJson(JSON.stringify(fieldsToSchema(next, document.inputs), null, 2))
                        }}
                      />
                      <SelectField
                        aria-label={L('Field type', '类型')}
                        value={field.type}
                        onChange={(e) => {
                          const next = [...inputFields]
                          next[idx] = {...field, type: e.target.value as SchemaFieldType}
                          setInputFields(next)
                          setInputsJson(JSON.stringify(fieldsToSchema(next, document.inputs), null, 2))
                        }}
                      >
                        <option value="string">{L('Text', '文本')}</option>
                        <option value="number">{L('Number', '数字')}</option>
                        <option value="boolean">{L('Boolean', '布尔')}</option>
                        <option value="array">{L('List', '列表')}</option>
                        <option value="object">{L('Object', '对象')}</option>
                      </SelectField>
                      <label className="wf-check-compact" title={L('Required', '必填')}>
                        <input
                          type="checkbox"
                          checked={field.required}
                          onChange={(e) => {
                            const next = [...inputFields]
                            next[idx] = {...field, required: e.target.checked}
                            setInputFields(next)
                            setInputsJson(JSON.stringify(fieldsToSchema(next, document.inputs), null, 2))
                          }}
                        />
                        <span>{L('Req', '必填')}</span>
                      </label>
                      <button
                        type="button"
                        className="wf-node-mini-btn wf-node-mini-danger"
                        aria-label={L('Remove parameter', '移除参数')}
                        onClick={() => {
                          const next = inputFields.filter((_, i) => i !== idx)
                          setInputFields(next)
                          setInputsJson(JSON.stringify(fieldsToSchema(next, document.inputs), null, 2))
                        }}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {metaError && (
            <p className="wf-field-error" role="alert">
              {metaError}
            </p>
          )}

          {updateDocMeta && (
            <GlassButton
              tone="primary"
              onClick={() => {
                const nextIn = canSimpleFields
                  ? fieldsToSchema(inputFields, document.inputs)
                  : (() => {
                      const p = safeJsonParse<FlowDocument['inputs']>(inputsJson)
                      if (!p.ok) {
                        setMetaError(`inputs: ${p.error}`)
                        return null
                      }
                      return p.value
                    })()
                if (!nextIn) return
                const pOut = safeJsonParse<FlowDocument['outputs']>(outputsJson)
                if (!pOut.ok) return setMetaError(`outputs: ${pOut.error}`)
                setMetaError('')
                updateDocMeta({name: name.trim() || document.name, description: desc, inputs: nextIn as FlowDocument['inputs'], outputs: pOut.value})
              }}
            >
              {L('Apply workflow settings', '应用概览与入参设置')}
            </GlassButton>
          )}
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
                  <dd className="tabular">{document.execution.limits.maxWallMs} ms</dd>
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
              <GlassButton
                tone="secondary"
                size="sm"
                onClick={() => {
                  const pIn = safeJsonParse<FlowDocument['inputs']>(inputsJson)
                  const pOut = safeJsonParse<FlowDocument['outputs']>(outputsJson)
                  if (!pIn.ok) return setMetaError(`inputs: ${pIn.error}`)
                  if (!pOut.ok) return setMetaError(`outputs: ${pOut.error}`)
                  setMetaError('')
                  updateDocMeta({name: name.trim() || document.name, description: desc, inputs: pIn.value, outputs: pOut.value})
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
      L={L}
    />
  )
}

function NodeBlockEditor({
  block,
  document,
  apply,
  validateSource,
  L,
}: {
  block: FlowBlock
  document: FlowDocument
  apply: (value: unknown, toolRequirement?: FlowDocument['requirements']['toolSlots'][string]) => Promise<void>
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
  const [casesText, setCasesText] = useState(() =>
    block.type === 'branch' ? JSON.stringify(block.cases.map((c) => c.when), null, 2) : '[]',
  )
  const [bindKey, setBindKey] = useState('')
  const preset = transformKind(block)
  const [syntax, setSyntax] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const refs = useMemo(() => validateGraphSemantics(document, block.id).availableRefs, [document, block.id])
  type ToolRequirement = FlowDocument['requirements']['toolSlots'][string]
  const [toolKind, setToolKind] = useState<ToolRequirement['kind']>('host_tool')
  const [toolMode, setToolMode] = useState<ToolRequirement['mode']>('read')
  const toolSlotIds = Object.keys(document.requirements.toolSlots)
  const modelSlotIds = Object.keys(document.requirements.modelSlots)
  const parsedBindings = useMemo(() => safeJsonParse<Record<string, unknown>>(bindingsText), [bindingsText])

  useEffect(() => {
    if (draft.type !== 'code' || typeof draft.source !== 'string') return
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
  }, [draft.type, draft.source, validateSource, L])

  const submit = async () => {
    setError('')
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
    if (block.type === 'branch') {
      const parsed = safeJsonParse<unknown[]>(casesText)
      if (!parsed.ok || !Array.isArray(parsed.value)) return setError(`cases: ${parsed.ok ? 'must be array' : parsed.error}`)
      next.cases = block.cases.map((c, idx) => ({...c, when: parsed.value[idx] ?? c.when}))
    }
    setSaving(true)
    try {
      const newRequirement = next.type === 'tool' && !document.requirements.toolSlots[String(next.toolSlot)]
        ? {kind: toolKind, mode: toolMode, tools: [String(next.toolName)]}
        : undefined
      await apply(next, newRequirement)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="lg-glass wf-info-card">
      <div className="wf-card-row">
        <div>
          <h3>{friendlyKindName(preset ?? block.type, L)}</h3>
        </div>
        <GlassButton tone="primary" size="sm" busy={saving} onClick={() => void submit()}>
          {L('Apply node', '应用更改')}
        </GlassButton>
      </div>

      {(syntax || error) && (
        <div className="wf-alert-banner" role="alert">
          <ShieldAlert size={14} />
          <span>{syntax || error}</span>
        </div>
      )}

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
      {draft.type === 'code' && !preset && (
        <>
          <label className="wf-field">
            <span>{L('JavaScript Logic', '执行脚本 (JS)')}</span>
            <TextAreaField
              className="wf-mono wf-code-editor"
              rows={8}
              spellCheck={false}
              value={String(draft.source ?? '')}
              onChange={(e) => setDraft({...draft, source: e.target.value})}
            />
          </label>
          {toolSlotIds.length > 0 && (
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

      {draft.type === 'llm' && (
        <>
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

      {draft.type === 'tool' && (
        <>
          <label className="wf-field">
            <span>{L('Tool slot', '工具来源')}</span>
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
            {document.requirements.toolSlots[String(draft.toolSlot ?? '')]?.tools.length ? (
              <SelectField
                value={String(draft.toolName ?? '')}
                onChange={(e) => setDraft({...draft, toolName: e.target.value})}
              >
                {document.requirements.toolSlots[String(draft.toolSlot ?? '')]!.tools.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectField>
            ) : (
              <InputControl
                value={String(draft.toolName ?? '')}
                onChange={(e) => setDraft({...draft, toolName: e.target.value})}
              />
            )}
          </label>
        </>
      )}

      {draft.type === 'approval' && (
        <>
          <label className="wf-field">
            <span>{L('Approval prompt', '确认弹窗说明')}</span>
            <TextAreaField
              rows={3}
              value={String(draft.summaryTemplate ?? '')}
              onChange={(e) => setDraft({...draft, summaryTemplate: e.target.value})}
            />
          </label>
          <label className="wf-field">
            <span>{L('Risk level', '风险等级')}</span>
            <SelectField
              value={String(draft.riskLevel ?? 'normal')}
              onChange={(e) => setDraft({...draft, riskLevel: e.target.value})}
            >
              <option value="normal">{L('Normal confirmation', '普通确认')}</option>
              <option value="high">{L('High-risk warning', '高风险强警示')}</option>
            </SelectField>
          </label>
        </>
      )}

      {draft.type === 'forEach' && (
        <>
          <label className="wf-field">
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
          </label>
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

      {block.type === 'branch' && <>
        {(() => {
          const parsed = safeJsonParse<Array<{op:string;args:unknown[]}>>(casesText)
          if (!parsed.ok || !Array.isArray(parsed.value)) return null
          return parsed.value.map((condition,index) => {
            if (!condition || !['exists','eq','ne','contains','gt','lt'].includes(condition.op) || !Array.isArray(condition.args)) return null
            const variable = condition.args[0] as {$ref?:string}|null
            if (!variable?.$ref) return null
            const change = (op:string,ref:string,value:unknown) => setCasesText(JSON.stringify(parsed.value.map((c,i)=>i===index?{op,args:op==='exists'?[{$ref:ref}]:[{$ref:ref},value]}:c),null,2))
            return <fieldset className="wf-fieldset" key={index}><legend>{L('Condition','条件')} {index+1}</legend>
              <SelectField aria-label={L('Input variable','输入变量')} value={variable.$ref} onChange={e=>change(condition.op,e.target.value,condition.args[1])}>{[...new Set([variable.$ref,...refs])].map(ref=><option key={ref}>{ref}</option>)}</SelectField>
              <SelectField aria-label={L('Operator','判断方式')} value={condition.op} onChange={e=>change(e.target.value,variable.$ref!,['gt','lt'].includes(e.target.value)?0:'')}>{['exists','eq','ne','contains','gt','lt'].map((op,i)=><option key={op} value={op}>{L(op,['存在','等于','不等于','包含','大于','小于'][i]!)}</option>)}</SelectField>
              {condition.op!=='exists' && <InputControl aria-label={L('Compare with','比较值')} value={String(condition.args[1]??'')} onChange={e=>change(condition.op,variable.$ref!,['gt','lt'].includes(condition.op)?Number(e.target.value):e.target.value)}/>}
            </fieldset>
          })
        })()}
        <DisclosureRoot className="wf-sub-disclosure"><DisclosureSummary indicator>{L('Condition expressions','条件表达式')}</DisclosureSummary>
          <TextAreaField className="wf-mono" rows={4} value={casesText} onChange={e=>setCasesText(e.target.value)} />
        </DisclosureRoot>
      </>}
      {block.type === 'llm' && <label className="wf-field"><span>{L('Output repair attempts','输出修复次数')}</span>
        <InputControl type="number" min={0} max={3} value={Number((draft.repair as {maxAttempts:number}).maxAttempts)} onChange={e => setDraft({...draft,repair:{maxAttempts:Number(e.target.value)}})}/>
      </label>}
      {(block.type === 'code' || block.type === 'tool') && <label className="wf-field"><span>{L('On error','步骤失败时')}</span>
        <SelectField value={String(draft.onError ?? 'fail')} onChange={e => setDraft({...draft,onError:e.target.value})}>
          <option value="fail">{L('Stop','停止运行')}</option><option value="skip">{L('Skip step','跳过此步')}</option>
        </SelectField>
      </label>}
      {!preset && 'inputBindings' in block && (
        <div className="wf-field">
          <span>{L('Variable wiring (Inputs from upstream)', '变量接收配置')}</span>
          {parsedBindings.ok && Object.keys(parsedBindings.value).length > 0 && (
            <div className="wf-wiring-pills">
              {Object.entries(parsedBindings.value).map(([k, v]) => {
                const refVal = v && typeof v === 'object' && '$ref' in v ? String((v as {$ref: string}).$ref) : JSON.stringify(v)
                return (
                  <div key={k} className="wf-wiring-chip">
                    <code>{k}</code>
                    <span>←</span>
                    <code>{refVal}</code>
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
  onDecideApproval: (approvalId: string, approve: boolean) => void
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
          notice={L('Approve to continue executing this step, or decline to stop.', '点击批准将继续执行下一步；拒绝则安全中止运行。')}
          status={L('Waiting approval', '待确认')}
          L={L}
        >
          <div className="wf-btn-row" style={{marginTop: 8}}>
            <GlassButton tone="primary" size="sm" icon={<Check size={14} />} onClick={() => onDecideApproval(run.approvalId!, true)}>
              <span>{L('Approve & continue', '批准继续')}</span>
            </GlassButton>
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
                      {doneCount}/{timelineItems.length} {L('steps', '步')}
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
            {run.output !== undefined && <JsonTreeInspector value={run.output} title={L('Run output','本次输出')} defaultExpandDepth={2}/>}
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
                        <code>{step.nodeId}</code>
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

          {runTab === 'result' && run?.output !== undefined && (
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
