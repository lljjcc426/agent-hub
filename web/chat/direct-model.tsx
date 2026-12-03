import { useMemo, useRef } from 'react'
import type { ChatSessions } from '../../src/chat.ts'
import type { Localize } from './composer-commands.tsx'
import { ModelOptions, type ModelChoice, type ModelPickerStore, type ModelSelection } from './router-model.tsx'

type Connections = ReturnType<ChatSessions['directModels']>
type Conversation = ReturnType<ChatSessions['chooseDirectModel']>

export function DirectModelPicker({ L, backend, model, load, save, onClose, onBack, onSaving, onSaved }: {
  L: Localize
  backend?: string
  model?: string
  load: (signal?: AbortSignal) => Promise<Connections>
  save: (choice: ModelChoice) => Promise<Conversation>
  onClose: () => void
  onBack?: () => void
  onSaving: (active: boolean) => void
  onSaved: () => Promise<void>
}) {
  const write = useRef(save)
  write.current = save
  const store = useMemo<ModelPickerStore<ModelSelection>>(() => ({
    async load(signal) {
      const rows = await load(signal)
      const selected = rows.find(row => row.selected) ?? rows[0]
      if (!selected) throw Error('model_unavailable')
      return {
        backend: selected.backend, model: selected.selected?.model ?? selected.model, effort: selected.selected?.effort,
        connections: Object.fromEntries(rows.map(row => [row.backend, {label: row.label, model: row.model}])),
      }
    },
    async save(current, choice) {
      const saved = await write.current(choice)
      return {...current, backend: saved.backend ?? choice.backend, model: saved.model, effort: saved.effort}
    },
    selection: state => state,
    connectionsUrl: '/configure#models',
    manualModel: true,
  }), [load])
  return <ModelOptions L={L} model={model} backend={backend} onClose={onClose} onBack={onBack}
    onSaving={onSaving} onSaved={onSaved} store={store}/>
}
