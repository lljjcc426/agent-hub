import { useCallback, useEffect, useState } from 'react';
import type { ConnectorItem } from '../data/harness';
import { command, request } from './api';

interface Source {
  id: string;
  kind: string;
  label: string;
  enabled: boolean;
  liveStatus?: string;
}
interface Inventory {
  revision: number;
  instances: Source[];
  github?: { status: string };
  officeApps?: Array<{ kind: string; label: string; status: string }>;
}
interface Probe {
  status: string;
  startedAt: number;
  finishedAt?: number;
}

const appStatus: Record<string, string> = {
  connected: '已连接',
  disconnected: '未连接',
  auth_required: '需要重新授权',
  preparing: '正在准备授权',
  checking: '正在验证',
  authorize: '等待授权',
  failed: '连接失败',
};

const path = '/api/connectors';

export function useConnectors(enabled: boolean, tools: ConnectorItem[], report?: (message: string) => void) {
  const [inventory, setInventory] = useState<Inventory>();
  const [testing, setTesting] = useState('');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string>();
  const reload = useCallback(() => {
    setInventory(undefined);
    setError(undefined);
    setVersion(current => current + 1);
  }, []);
  const [measurements, setMeasurements] = useState<Record<string, Pick<ConnectorItem, 'statusText' | 'latencyMs'>>>({});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    request<Inventory>(path, { signal: controller.signal })
      .then(value => {
        if (controller.signal.aborted) return;
        setError(undefined);
        setInventory(value);
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        setError(cause.message);
        report?.(cause.message);
      });
    return () => controller.abort();
  }, [enabled, report, version]);

  const connectors = [
    ...tools,
    ...(inventory?.instances ?? []).map((source): ConnectorItem => ({
      id: 'source:' + source.id, name: source.label, category: source.kind, connected: source.enabled,
      statusText: source.enabled ? '已启用' : '已停用', latencyMs: 0,
    })),
    ...(inventory?.github?.status === 'connected'
      ? [{ id: 'app:github', name: 'GitHub', category: 'GitHub', connected: true, statusText: '已连接', latencyMs: 0 }] : []),
    ...(inventory?.officeApps ?? []).map((app): ConnectorItem => ({
      id: 'app:' + app.kind, name: app.label, category: app.kind,
      connected: app.status === 'connected', statusText: appStatus[app.status] ?? '状态未知', latencyMs: 0,
    })),
  ].map(item => ({ ...item, ...measurements[item.id] }));

  const sourceFor = (id: string) => inventory?.instances.find(item => 'source:' + item.id === id);
  const toggle = async (id: string) => {
    const source = sourceFor(id);
    if (!source || !inventory) return;
    await command(path + '/control', { sourceId: source.id, revision: inventory.revision,
      enabled: !source.enabled, requestId: crypto.randomUUID() });
    setInventory(await request<Inventory>(path));
    setMeasurements(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
  };
  const test = async (id: string) => {
    const source = sourceFor(id);
    if (!source || !inventory) return;
    if (testing) return;
    setTesting(id);
    try {
      const value = await command<Probe>(path + '/probe',
        { sourceId: source.id, revision: inventory.revision, level: 'reachable', requestId: crypto.randomUUID() });
      const statusText = value.status === 'passed' ? '可达' : value.status === 'unsupported' ? '此连接器不支持探测' : '未确认可达';
      const latencyMs = value.status === 'passed' && value.finishedAt ? value.finishedAt - value.startedAt : 0;
      setMeasurements(previous => ({ ...previous, [id]: { statusText, latencyMs } }));
    } finally {
      setTesting('');
    }
  };
  return { connectors, testing, toggle, test, canControl: (id: string) => !!sourceFor(id), ready: !!inventory, error, reload };
}
