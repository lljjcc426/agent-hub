import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { ChatSessions } from '../../src/chat.ts';
import { Button, InputControl, SelectField } from '../ui';
import type { Localize } from './composer-commands.tsx';

type Connections = ReturnType<ChatSessions['directModels']>;

/**
 * Unified Direct Harness model picker built with custom SelectField, InputControl, and Button.
 */
export function DirectModelPicker({
  backend,
  model,
  started,
  load,
  save,
  onClose,
  L,
}: {
  backend?: string;
  model?: string;
  started: boolean;
  L: Localize;
  load: (signal: AbortSignal) => Promise<Connections>;
  save: (backend: string, model?: string) => Promise<void>;
  onClose?: () => void;
}) {
  const [connections, setConnections] = useState<Connections>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(backend ?? '');
  const [name, setName] = useState(model ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void load(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setConnections(list);
        if (list[0] && !list.some(connection => connection.backend === selected)) {
          setSelected(list[0].backend);
          setName(list[0].model ?? '');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(L('Connections unavailable', '无法加载模型连接'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [load, L]);

  const activeConn = connections.find((c) => c.backend === selected);

  if (loading && !connections.length) {
    return (
      <div className="direct-model-loading">
        <LoaderCircle size={16} className="spin" aria-hidden="true" />
        <span>{L('Loading connections…', '正在加载模型连接…')}</span>
      </div>
    );
  }

  return (
    <div className="direct-model-panel">
      <div className="direct-model-field">
        <span>{L('Connection', '模型连接')}</span>
        <SelectField
          label={L('Model connection', '模型连接')}
          value={selected}
          disabled={!connections.length || busy}
          onChange={(e) => {
            const nextBackend = e.target.value;
            setSelected(nextBackend);
            setName(connections.find((c) => c.backend === nextBackend)?.model ?? '');
          }}
        >
          {connections.map((c) => (
            <option key={c.backend} value={c.backend}>
              {c.label}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="direct-model-field">
        <span>{L('Model', '模型')}</span>
        <InputControl
          aria-label={L('Model', '模型')}
          value={name}
          disabled={busy}
          placeholder={activeConn?.model || L('Connection default', '使用连接默认模型')}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {error && (
        <p className="direct-model-error" role="alert">
          {error}
        </p>
      )}
      <Button
        tone="primary"
        busy={busy}
        disabled={busy || !selected || !connections.length}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await save(selected, name.trim() || undefined);
            onClose?.();
          } catch {
            setError(L('Could not select this model', '无法切换此模型'));
          } finally {
            setBusy(false);
          }
        }}
      >
        {started ? L('Start new thread with model', '用此模型新建线程') : L('Use model', '应用模型')}
      </Button>
    </div>
  );
}
