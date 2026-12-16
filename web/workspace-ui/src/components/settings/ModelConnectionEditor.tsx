import { useState } from 'react';
import { command } from '../../live/api';
import { RoppoCheckbox } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsField, SettingsInput, SettingsNotice, SettingsSegments, SettingsSelect } from './SettingsControls';
import { type BackendSettings, type ConfigurationView, type ModelConnectionCheck, useSettingsAction, useSettingsResource } from './settings-data';

export type ApiProtocol = 'openai-responses' | 'openai-chat' | 'anthropic' | 'gemini';
export type ModelDefinition =
  | {kind: 'api'; protocol: ApiProtocol; baseUrl: string; model: string; apiKey?: string}
  | {kind: 'opencode-local'; model: string}
  | {kind: 'codex'; command?: string; model?: string}
  | {kind: 'subscription'; account: string; model: string; owner: {source: string; actor: string}; backgroundAuthorized: true}
  | {kind: 'existing'; id: string; apiKey?: string};
interface SubscriptionAccount { id: string; email?: string; signedIn: boolean }

export async function applyModelConnection(revision: number, connection: ModelDefinition, name?: string) {
  const { id } = await command<{ id: string }>('/entry-setup/model/plan', {
    revision, connection, ...(name?.trim() ? { name: name.trim() } : {}), select: false,
  });
  await checkAndApplyModelPlan(id);
}

export async function checkAndApplyModelPlan(id: string) {
  const result = await command<ModelConnectionCheck>('/entry-setup/model/check', { id });
  if (!result.ok) {
    const failed = result.checks.find(check => check.status !== 'ok');
    throw new Error(failed?.detail ?? failed?.code ?? '连接检查未通过');
  }
  return applyCheckedPlan(id);
}

export async function applyCheckedPlan(id:string) {
  const receipt = await command<{ applied: boolean }>('/entry-setup/model/apply', { id });
  if (!receipt.applied) throw new Error('连接未保存');
}

type SaveProps = { save: (connection: ModelDefinition) => void; busy: boolean };
export function CliConnection({ save, busy }: SaveProps) {
  const [commandPath, setCommandPath] = useState('');
  const [model, setModel] = useState('');
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    save({ kind: 'codex', ...(commandPath.trim() ? { command: commandPath.trim() } : {}), ...(model.trim() ? { model: model.trim() } : {}) });
  }}>
    <div className="settings-drawer-note">Codex CLI · 使用宿主上的安装和登录状态</div>
    <SettingsField label="可执行文件">
      <SettingsInput label="Codex 可执行文件" value={commandPath} placeholder="使用宿主默认命令" onChange={setCommandPath} disabled={busy} />
    </SettingsField>
    <SettingsField label="模型（选填）">
      <SettingsInput label="CLI 模型 ID" value={model} placeholder="沿用 CLI 默认" onChange={setModel} disabled={busy} />
    </SettingsField>
    <div className="settings-form-footer">
      <SettingsButton type="submit" variant="primary" disabled={busy}>{busy ? '检测中…' : '检测并保存'}</SettingsButton>
    </div>
  </form>;
}
export function SubscriptionConnection({ config, save, busy }: SaveProps & { config: ConfigurationView }) {
  const accounts = useSettingsResource<SubscriptionAccount[]>('/subscription/accounts');
  const action = useSettingsAction();
  const [attempt, setAttempt] = useState<{ id: string; account: string; url: string }>();
  const [account, setAccount] = useState('');
  const [actor, setActor] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [background, setBackground] = useState(false);
  const owners = config.subscriptionOwners;
  const owner = owners.choices.find(choice => JSON.stringify([choice.source, choice.actor]) === actor) ?? owners.defaultOwner;
  const choices = accounts.value?.filter(candidate => candidate.signedIn) ?? [];
  const selected = choices.find(candidate => candidate.id === account) ?? choices[0];
  const start = () => void action.run(async () => {
    const next = await command<{attempt: string; account: string; url: string}>('/subscription/login', {});
    const url = new URL(next.url);
    if (url.origin !== 'https://auth.openai.com') throw new Error('未收到 ChatGPT 官方登录地址');
    setAttempt({ id: next.attempt, account: next.account, url: url.href });
  });
  const status = () => void action.run(async () => {
    if (!attempt) return;
    const result = await command<{ state: string }>('/subscription/status', { attempt: attempt.id });
    if (result.state !== 'connected') throw new Error(result.state === 'failed' ? '授权失败，请重新发起登录' : '还未完成授权');
    setAccount(attempt.account);
    setAttempt(undefined);
    accounts.reload();
  });
  const load = () => void action.run(async () => {
    if (!selected) return;
    type CatalogItem = string | { slug?: string; id?: string; visibility?: string };
    const result = await command<CatalogItem[] | { models?: CatalogItem[]; data?: CatalogItem[] }>(
      '/subscription/models', { account: selected.id });
    const items = Array.isArray(result) ? result : result.models ?? result.data;
    if (!Array.isArray(items)) throw new Error('账号没有返回模型目录，请填写可用模型 ID');
    const names = [...new Set(items.flatMap(item => {
      if (typeof item === 'string') return item.trim() ? [item.trim()] : [];
      if (item?.visibility !== undefined && item.visibility !== 'list') return [];
      const id = item?.slug ?? item?.id;
      return id?.trim() ? [id.trim()] : [];
    }))];
    if (!names.length) throw new Error('账号没有返回模型目录，请填写可用模型 ID');
    setModels(names);
    if (!model) setModel(names[0]);
  });
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (selected && owner && background && model.trim()) save({
      kind: 'subscription', account: selected.id, owner: { source: owner.source, actor: owner.actor }, model: model.trim(), backgroundAuthorized: true,
    });
  }}>
    <SettingsNotice error={accounts.error} reload={accounts.reload} loading={!accounts.value} />
    {choices.length > 0 && <SettingsField label="ChatGPT 订阅账号">
      <SettingsSelect ariaLabel="ChatGPT 订阅账号" value={selected?.id ?? ''}
        options={choices.map(choice => ({ value: choice.id, label: choice.email ?? choice.id }))} onChange={value => {
          setAccount(value); setModels([]); setModel('');
        }} disabled={busy || action.busy} />
    </SettingsField>}
    <div className="settings-form-footer">
      <SettingsButton disabled={busy || action.busy} onClick={start}>{choices.length ? '登录其他 ChatGPT 账号' : '使用 ChatGPT 登录'}</SettingsButton>
      {attempt && <>
        <a className="settings-button" href={attempt.url} target="_blank" rel="noopener noreferrer">打开 ChatGPT 授权</a>
        <SettingsButton disabled={action.busy} onClick={status}>我已完成登录</SettingsButton>
      </>}
    </div>
    {selected && <>
      {!owners.defaultOwner && <SettingsField label="允许的会话身份">
        <SettingsSelect ariaLabel="允许的会话身份" value={actor}
          options={[{ value: '', label: '请选择身份' }, ...owners.choices.map(choice => ({ value: JSON.stringify([choice.source, choice.actor]), label: choice.label }))]}
          onChange={setActor} disabled={busy} />
      </SettingsField>}
      <SettingsField label="订阅模型 ID"><SettingsInput label="订阅模型 ID" value={model} onChange={setModel} disabled={busy} /></SettingsField>
      {!!models.length && <SettingsSelect ariaLabel="订阅可用模型" options={models.map(value => ({ value, label: value }))}
        value={model} onChange={setModel} disabled={busy} />}
      <RoppoCheckbox checked={background} onChange={setBackground} label="允许使用这个订阅账号执行后台任务" disabled={busy} />
      <div className="settings-form-footer">
        <SettingsButton onClick={load} disabled={busy || action.busy}>拉取模型</SettingsButton>
        <SettingsButton type="submit" variant="primary" disabled={busy || !owner || !background || !model.trim()}>测试并保存</SettingsButton>
      </div>
    </>}
    <SettingsNotice error={action.error} />
  </form>;
}

export function ExistingModelConnection({ id, definition, label, save, rotateKey, busy }: {
  id: string; label: string; definition: BackendSettings; save: (backend: BackendSettings) => void;
  rotateKey: (definition: ModelDefinition) => void; busy: boolean;
}) {
  const [name, setName] = useState(definition.label ?? label);
  const [model, setModel] = useState(definition.model ?? '');
  const [key, setKey] = useState('');
  const ownKey = definition.kind !== 'codex' && definition.kind !== 'plugin' && !definition.subscription && definition.baseUrl !== 'opencode://local';
  const requiredModel = definition.kind !== 'codex' && definition.kind !== 'plugin';
  return <>
    <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      save({ ...definition, label: name.trim(), model: model.trim() || undefined });
    }}>
      <SettingsField label="显示名称"><SettingsInput label="模型连接显示名称" value={name} onChange={setName} maxLength={100} /></SettingsField>
      <SettingsField label="默认模型"><SettingsInput label="连接默认模型" value={model} onChange={setModel} maxLength={300} /></SettingsField>
      <div className="settings-form-footer">
        <SettingsButton type="submit" disabled={busy || !name.trim() || (requiredModel && !model.trim())}>保存模型配置</SettingsButton>
      </div>
    </form>
    {ownKey && <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      if (key.trim()) rotateKey({ kind: 'existing', id, apiKey: key.trim() });
    }}>
      <SettingsField label="更新 API Key"><SettingsInput label="新的 API Key" type="password" value={key} onChange={setKey} /></SettingsField>
      <div className="settings-form-footer"><SettingsButton type="submit" disabled={busy || !key.trim()}>验证并更新 API Key</SettingsButton></div>
    </form>}
  </>;
}
