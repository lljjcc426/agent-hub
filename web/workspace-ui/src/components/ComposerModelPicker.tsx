import { useEffect, useId, useState, type CSSProperties } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, Settings, Box, Check, ChevronDown } from 'lucide-react';
import { EFFORT_LABELS, MODEL_CONNECTIONS, type ReasoningEffort } from '../data/harness';
import { useWorkspaceData } from '../live/WorkspaceData';
import { RoppoSelect } from './ui/RoppoPrimitives';
import './composer-model-picker.css';

interface ComposerModelPickerProps {
  browsing: boolean;
  backendId: string;
  modelId: string;
  effort: ReasoningEffort | null;
  onBrowse: (browsing: boolean) => void;
  onOpenSettings?: () => void;
  onBackToCommands?: () => void;
  onChooseModel: (backendId: string, modelId: string) => void;
  onChooseEffort: (effort: ReasoningEffort | null) => void;
}

export function ComposerModelPicker({
  browsing, backendId, modelId, effort, onBrowse, onOpenSettings, onBackToCommands, onChooseModel, onChooseEffort,
}: ComposerModelPickerProps) {
  const live = useWorkspaceData();
  const connections = live?.modelCatalog ?? MODEL_CONNECTIONS;
  const loadCapabilities = live?.loadCapabilities;
  const report = live?.report;
  const [browsingBackend, setBrowsingBackend] = useState(backendId);
  const reducedMotion = useReducedMotion();
  const listId = useId();
  const connection = connections.find(item => item.id === backendId);
  const browsedConnection = connections.find(item => item.id === browsingBackend) ?? connection ?? connections[0];
  const requestBackend = browsing ? browsedConnection?.id : connection?.id;
  const selectedModel = connection?.models.find(model => model.id === modelId);
  const supported = selectedModel?.efforts ?? [];
  const efforts = [null, ...supported, ...(effort && !supported.includes(effort) ? [effort] : [])];

  useEffect(() => {
    if (requestBackend && loadCapabilities)
      void loadCapabilities(requestBackend).catch(error => report?.(error.message));
  }, [loadCapabilities, report, requestBackend]);

  return (
    <section className="roppo-model-picker" aria-label="模型设置">
      <div className="roppo-model-picker__page">
        <div className="roppo-model-picker__current-row">
          {onBackToCommands && (
            <button type="button" className="roppo-model-picker__back" aria-label="返回对话操作" onClick={onBackToCommands}>
              <ArrowLeft size={15} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="roppo-model-picker__current"
            aria-label={`切换模型，当前 ${modelId || '未配置'}`}
            aria-expanded={browsing} aria-controls={listId} disabled={!connections.length}
            onClick={() => {
              if (!browsing) setBrowsingBackend(backendId);
              onBrowse(!browsing);
            }}>
            <span className="roppo-model-picker__model-icon"><Box size={15} aria-hidden="true" /></span>
            <span className="roppo-model-picker__identity">
              <strong title={modelId}>{modelId || '未配置模型'}</strong>
              {connection?.label && <span>{connection.label}</span>}
            </span>
            <ChevronDown className="roppo-model-picker__chevron" size={15} aria-hidden="true" />
          </button>
        </div>
        <AnimatePresence initial={false}>
          {browsing && browsedConnection && (
            <motion.div
              id={listId}
              className="roppo-model-picker__disclosure"
              initial={{ height: 0, opacity: 0, overflow: 'hidden' }}
              animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } }}
              exit={{ height: 0, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
              transition={{ duration: reducedMotion ? 0 : 0.17, ease: [0.24, 0.73, 0.3, 1] }}
            >
              <div className="roppo-model-picker__models">
                <RoppoSelect
                  ariaLabel={`模型服务商，当前 ${browsedConnection.label}`}
                  options={connections.map(item => ({value: item.id, label: item.label}))}
                  value={browsedConnection.id}
                  onChange={setBrowsingBackend}
                />
                <div className="roppo-model-picker__results clean-scroll">
                  {browsedConnection.models.map(model => {
                    const selected = browsedConnection.id === backendId && model.id === modelId;
                    return (
                      <button className="roppo-model-picker__option" key={model.id} type="button" aria-current={selected || undefined}
                        onClick={() => onChooseModel(browsedConnection.id, model.id)}>
                        <span title={model.id}>{model.id}</span>
                        {selected && <Check size={14} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
                <details className="roppo-model-picker__custom" key={browsedConnection.id}>
                  <summary>输入模型 ID</summary>
                  <form onSubmit={event => {
                    event.preventDefault();
                    const model = String(new FormData(event.currentTarget).get('model') ?? '').trim();
                    if (model) onChooseModel(browsedConnection.id, model);
                  }}>
                    <input name="model" aria-label="模型 ID" required autoComplete="off" />
                    <button type="submit">使用</button>
                  </form>
                </details>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="roppo-model-picker__reasoning">
          <span>{supported.includes('enabled') ? '思考' : '思考强度'}</span>
          {efforts.length === 1 ? <span className="roppo-model-picker__default">{selectedModel?.mandatory ? '始终开启' : '模型默认'}</span> : (
            <div className="roppo-model-picker__efforts" role="group" aria-label="思考强度"
              style={{ '--effort-stops': efforts.length, '--effort-index': efforts.indexOf(effort) } as CSSProperties}>
              <span className="roppo-model-picker__effort-pill" aria-hidden="true" />
              {efforts.map(value => (
                <button type="button" key={value ?? 'default'} aria-pressed={effort === value}
                  onClick={() => { if (value !== effort) onChooseEffort(value); }}>
                  {value === null ? '默认' : EFFORT_LABELS[value]}
                </button>
              ))}
            </div>
          )}
        </div>
        {onOpenSettings && <button type="button" className="roppo-model-picker__configure" aria-haspopup="dialog"
          onClick={onOpenSettings}>
          模型连接设置 <Settings size={13} aria-hidden="true" />
        </button>}
      </div>
    </section>
  );
}
