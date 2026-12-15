import { useEffect, useMemo, useState } from 'react';
import { connectorQr } from '../../../../shared/connector-qr';
import { command, request } from '../../live/api';
import { CopyPillButton, RoppoCheckbox } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsField, SettingsInput, SettingsNotice } from './SettingsControls';
import { useSettingsAction } from './settings-data';

export type PairingKind = 'feishu' | 'dingtalk' | 'wecom' | 'wechat' | 'qq';
type PairingGroup = { id: string; label?: string };
type PairingView =
  | { stage: 'idle' }
  | { stage: 'preparing' | 'saved' | 'checking' | 'starting' | 'applying'; id: string }
  | { stage: 'scan'; id: string; url?: string; qrUrl?: string; pageUrl?: string }
  | { stage: 'pin'; id: string }
  | { stage: 'groups'; id: string; code?: string; groups: PairingGroup[]; selected?: string[] }
  | { stage: 'failed'; id: string; code: string; saved?: boolean }
  | { stage: 'connected'; id: string; sourceId: string; groupCount: number };

export function ConnectorPairing({ kind, sourceId, onClose, onConnected }: {
  kind: PairingKind; sourceId?: string; onClose: () => void; onConnected: () => void;
}) {
  const path = '/api/connectors/' + kind + '/setup';
  const [view, setView] = useState<PairingView>({ stage: 'idle' });
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [pin, setPin] = useState('');
  const personal = kind === 'wechat' || kind === 'qq';
  const prompt = kind === 'wechat' ? '在手机微信中搜索「微信 ClawBot」，打开会话并发送确认码'
    : kind === 'qq' ? '私聊 QQ 机器人或在群里 @机器人，发送确认码' : '向已加入群聊的机器人发送确认码';
  const [error, setError] = useState<string>();
  const action = useSettingsAction();
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: number | undefined;
    let attempt: string | undefined;
    let initialized = false;
    async function refresh(begin: boolean) {
      try {
        const current = await request<PairingView>(path, { signal });
        let next = current;
        if (begin && (kind !== 'feishu' || current.stage === 'idle' || current.stage === 'connected' || retry > 0 && current.stage === 'failed' && !current.saved)) {
          next = await command(path + '/start', kind === 'feishu' ? {} : { sourceId, reset: retry > 0 });
        }
        if (next.stage === 'saved') next = await command(path + '/refresh', { id: next.id });
        if (signal.aborted) return;
        if ('id' in next && attempt && next.id !== attempt) throw new Error('二维码已在另一个设置窗口更新，请重新连接。');
        if ('id' in next) attempt = next.id;
        setView(next);
        if (next.stage === 'groups' && !initialized) {
          setSelected(next.selected ?? []);
          initialized = true;
        }
        if (['scan', 'preparing', 'checking', 'starting', 'applying', 'pin'].includes(next.stage) || (next.stage === 'groups' && next.code))
          timer = window.setTimeout(() => void refresh(false), 1100);
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : '连接请求失败');
      }
    }
    setError(undefined);
    setView({ stage: 'idle' });
    void refresh(true);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [kind, path, retry, sourceId]);

  const qrUrl = view.stage === 'scan' ? view.qrUrl ?? view.url : undefined;
  const qr = useMemo(() => qrUrl ? connectorQr(qrUrl) : undefined, [qrUrl]);
  const apply = (id: string, documentsOnly = false) => void action.run(async () => {
    await command(path + '/apply', { id, groups: documentsOnly ? [] : selected, ...(documentsOnly ? { documentsOnly } : {}) });
    onConnected();
  });
  return <div className="settings-form">
    {qr && view.stage === 'scan' && <div className="connector-scan">
      <img src={qr} alt="连接二维码" width={196} height={196} />
      <p>使用对应应用扫码并确认</p>
      <a href={view.pageUrl ?? view.url} target="_blank" rel="noopener noreferrer" className="settings-button">打开官方授权页</a>
    </div>}
    {view.stage === 'pin' && <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        setView(await command<PairingView>(path + '/verify', { id: view.id, pin }));
        setPin('');
      });
    }}>
      <SettingsField label="微信手机端显示的验证码">
        <SettingsInput label="微信验证码" value={pin} onChange={setPin} maxLength={12} />
      </SettingsField>
      <SettingsButton type="submit" disabled={action.busy || !/^\d+$/.test(pin)}>提交验证码</SettingsButton>
    </form>}
    {view.stage === 'groups' && <>
      {view.code && <p>{prompt} <code>{view.code}</code> <CopyPillButton textToCopy={view.code} label="复制确认码" /></p>}
      {kind === 'wechat' && !view.groups.length && <p>找不到会话？在扫码的微信账号中打开「我 → 设置 → 插件 → 微信 ClawBot」查看绑定状态。</p>}
      <div className="connector-group-options">{view.groups.map(group => <RoppoCheckbox key={group.id} label={group.label ?? group.id} checked={selected.includes(group.id)}
        onChange={value => setSelected(previous => value && previous.length < 50 ? [...previous, group.id] : previous.filter(id => id !== group.id))} />)}</div>
      <div className="settings-form-footer">
        {kind === 'feishu' && !selected.length && <SettingsButton disabled={action.busy} onClick={() => apply(view.id, true)}>仅连接文档</SettingsButton>}
        {kind === 'feishu' && <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
          const next = await command<PairingView>(path + '/refresh', { id: view.id });
          setView(next);
        })}>刷新群列表</SettingsButton>}
        <SettingsButton variant="primary" disabled={action.busy || !selected.length} onClick={() => apply(view.id)}>连接所选{personal ? '会话' : '群聊'}</SettingsButton>
      </div>
    </>}
    {view.stage === 'connected' && <p role="status">已连接 · {view.groupCount} 个{personal ? '会话' : '群'}</p>}
    {['idle', 'preparing', 'checking', 'starting', 'applying', 'saved'].includes(view.stage) && !error && <p role="status">正在读取连接状态…</p>}
    <SettingsNotice error={action.error ?? error ?? (view.stage === 'failed' ? view.code : undefined)} />
    <div className="settings-form-footer">
      {(view.stage === 'failed' || error) && <SettingsButton onClick={() => setRetry(value => value + 1)}>重试连接</SettingsButton>}
      <SettingsButton disabled={action.busy} onClick={onClose}>收起扫码设置</SettingsButton>
    </div>
  </div>;
}
