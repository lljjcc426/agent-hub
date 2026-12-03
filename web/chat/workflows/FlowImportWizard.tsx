import {Check, ShieldAlert} from 'lucide-react'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import {SelectField} from '../../ui/controls.tsx'
import {GlassButton, GlassModal} from '../lumina/LuminaPrimitives.tsx'
import type {Labels} from './FlowCanvas.tsx'

export interface ImportSuggestions {
  models: Record<string, string[]>
  tools: Record<string, string[]>
  connectors: Record<string, string[]>
}

export interface ImportPreviewPayload {
  document: FlowDocument
  risks: string[]
  suggestions: ImportSuggestions
}

export type BindingChoices = {
  modelBindings: Record<string, {backendId: string}>
  toolBindings: Record<string, {connection: string}>
  connectorBindings: Record<string, string>
}

export function FlowImportWizard({
  suggestions,
  value,
  change,
  L,
}: {
  suggestions: ImportSuggestions
  value: BindingChoices
  change: (v: BindingChoices) => void
  L: Labels
}) {
  const groups = [
    {key: 'models' as const, label: L('Model connections', '模型匹配')},
    {key: 'tools' as const, label: L('Tools & MCP', '工具匹配')},
    {key: 'connectors' as const, label: L('Workspace sources', '数据来源匹配')},
  ]

  return (
    <div className="wf-binding-grid">
      {groups.map(({key: group, label}) => {
        const entries = Object.entries(suggestions[group])
        if (!entries.length) return null
        return (
          <div key={group} className="wf-binding-group">
            <h4>{label}</h4>
            {entries.map(([slot, items]) => {
              const selected =
                group === 'models'
                  ? value.modelBindings[slot]?.backendId
                  : group === 'tools'
                    ? value.toolBindings[slot]?.connection
                    : value.connectorBindings[slot]
              return (
                <label key={group + slot} className="wf-field">
                  <span>{slot}</span>
                  <SelectField
                    value={selected ?? ''}
                    onChange={(e) => {
                      const id = e.target.value
                      if (group === 'models') change({...value, modelBindings: {...value.modelBindings, [slot]: {backendId: id}}})
                      if (group === 'tools') change({...value, toolBindings: {...value.toolBindings, [slot]: {connection: id}}})
                      if (group === 'connectors') change({...value, connectorBindings: {...value.connectorBindings, [slot]: id}})
                    }}
                  >
                    <option value="">
                      {items.length ? L('Select option…', '请选择本机配置…') : L('Not configured on this host', '本机暂无可用项，请先在设置中配置')}
                    </option>
                    {items.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </SelectField>
                </label>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export function FlowImportDialog({
  open,
  onClose,
  preview,
  bindings,
  onBindingsChange,
  busy,
  error,
  onConfirm,
  L,
}: {
  open: boolean
  onClose: () => void
  preview?: ImportPreviewPayload
  bindings: BindingChoices
  onBindingsChange: (next: BindingChoices) => void
  busy: boolean
  error: string
  onConfirm: () => void
  L: Labels
}) {
  const allMapped = preview
    ? Object.keys(preview.suggestions.models).every((k) => !!bindings.modelBindings[k]?.backendId) &&
      Object.keys(preview.suggestions.tools).every((k) => !!bindings.toolBindings[k]?.connection) &&
      Object.keys(preview.suggestions.connectors).every((k) => !!bindings.connectorBindings[k])
    : false

  return (
    <GlassModal
      open={open}
      onClose={onClose}
      closeLabel={L('Close capability setup', '关闭能力配置')}
      title={L('Configure missing workflow capabilities', '补充本机执行能力以完成导入')}
      width="lg"
    >
      <div className="wf-dialog-stack">
        {preview && (
          <p className="wf-muted-text">
            {L(
              `Workflow "${preview.document.name}" references capabilities that need a local match before running.`,
              `工作流「${preview.document.name}」引用的部分外部模型或工具未在本机自动匹配，请确认替代项后完成启用：`,
            )}
          </p>
        )}

        {error && (
          <div className="wf-alert-banner" role="alert">
            <ShieldAlert size={14} />
            <span>{error}</span>
          </div>
        )}

        {preview && <FlowImportWizard suggestions={preview.suggestions} value={bindings} change={onBindingsChange} L={L} />}

        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={onClose} disabled={busy}>
            {L('Cancel', '取消')}
          </GlassButton>
          <GlassButton tone="primary" disabled={!allMapped} busy={busy} icon={<Check size={14} />} onClick={onConfirm}>
            <span>{L('Complete import', '完成导入')}</span>
          </GlassButton>
        </div>
      </div>
    </GlassModal>
  )
}
