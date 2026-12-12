import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { ROPPO_SPRING_SNAPPY, RoppoButton, RoppoInput, RoppoSegmented, RoppoSelect } from '../ui/RoppoPrimitives';
import { type BrandKey, BrandMark } from './BrandMark';
import { command } from '../../live/api';
import { SettingsNotice, SettingsSelect } from './SettingsControls';
import { type ConfigurationView, useSettingsAction } from './settings-data';
import { applyModelConnection, CliConnection, SubscriptionConnection, type ModelDefinition, type ApiProtocol } from './ModelConnectionEditor';

type ModelConnectionKind = 'api' | 'cli' | 'subscription';
interface ApiPreset {
  id: string;
  label: string;
  brand: BrandKey;
  baseUrl: string;
  protocol: ApiProtocol;
  keyPlaceholder: string;
  requiresKey: boolean;
}

const API_PRESETS: ApiPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    brand: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    keyPlaceholder: 'sk-proj-…',
    requiresKey: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    brand: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    keyPlaceholder: 'sk-ant-…',
    requiresKey: true,
  },
  {
    id: 'gemini',
    label: 'Gemini',
    brand: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'gemini',
    keyPlaceholder: 'AIzaSy…',
    requiresKey: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    brand: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai-chat',
    keyPlaceholder: 'sk-…',
    requiresKey: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    brand: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-chat',
    keyPlaceholder: 'sk-or-v1-…',
    requiresKey: true,
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    brand: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    protocol: 'openai-chat',
    keyPlaceholder: '本地服务无需 Key（选填）',
    requiresKey: false,
  },
  {
    id: 'custom',
    label: '自定义 API',
    brand: 'custom',
    baseUrl: '',
    protocol: 'openai-chat',
    keyPlaceholder: 'API Key',
    requiresKey: false,
  },
];


export function ModelConnectionCreator({config, applied, conflict, onCancel}: {
  config: ConfigurationView; applied: () => Promise<void>; conflict: () => void; onCancel: () => void;
}) {
  const [kind, setKind] = useState<ModelConnectionKind>('api');
  const action = useSettingsAction();
  const listing = useSettingsAction();
  const [models, setModels] = useState<string[]>([]);
  const [apiModel, setApiModel] = useState('');
  const [apiProtocol, setApiProtocol] = useState<ApiProtocol>('openai-responses');
  const [apiPresetId, setApiPresetId] = useState<string>('openai');
  const [apiName, setApiName] = useState('OpenAI');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const activeApiPreset =
    API_PRESETS.find((p) => p.id === apiPresetId) ?? API_PRESETS[0];
  const selectApiPreset = (preset: ApiPreset) => {
    setApiPresetId(preset.id);
    setApiName(preset.id === 'custom' ? '' : preset.label);
    setApiBaseUrl(preset.baseUrl);
    setApiProtocol(preset.protocol);
    setApiModel(''); setModels([]);
    setApiKey('');
  };

  const endpoint = {kind:'api' as const, protocol: apiProtocol, baseUrl: apiBaseUrl.trim(),
    ...(apiKey.trim() ? {apiKey:apiKey.trim()} : {})};
  const save = (connection:ModelDefinition) => void action.run(async () => {
    await applyModelConnection(config.current.revision, connection, connection.kind==='api' ? apiName : undefined);
    setApiKey('');
    await applied();
    onCancel();
  }, conflict);
  const busy = action.busy || listing.busy;
  const fetchModels = () => void listing.run(async () => {
    const catalog = await command<{models:string[]}>('/model-connections/models', endpoint);
    if (!catalog.models.length) throw new Error('服务未返回模型，请填写模型 ID');
    setModels(catalog.models);
    if (!apiModel || !catalog.models.includes(apiModel)) setApiModel(catalog.models[0]);
  });
  return (
    <div className="settings-creator"
      style={{
        padding: 15,
        borderRadius: 16,
        border: '1px solid var(--settings-line)',
        background: 'var(--settings-alt)',
        display: 'flex',
        flexDirection: 'column',
        gap: 13,
      }}
    >
      {/* Header + 3-mode Switcher */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--settings-ink)' }}>
            新建模型连接
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--settings-muted)', marginTop: 1 }}>
            选择接入方式与预设服务商，保存后立即在模型列表中可用
          </div>
        </div>
        <RoppoSegmented
          id="new-model-conn-kind"
          value={kind}
          disabled={busy} ariaLabel="连接类型" onChange={(v) => setKind(v as ModelConnectionKind)}
          items={[
            { value: 'api', label: 'API' },
            { value: 'cli', label: 'CLI' },
            { value: 'subscription', label: '订阅' },
          ]}
        />
      </div>

      {/* MODE 1: API */}
      {kind === 'api' && (
        <form className="settings-form" onSubmit={event=>{
          event.preventDefault();
          if (!busy && apiModel.trim() && endpoint.baseUrl) save({...endpoint,model:apiModel.trim()});
        }}>
          <div>
            <div style={subLabelStyle}>预设服务商</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {API_PRESETS.map((preset) => {
                const active = preset.id === apiPresetId;
                return (
                  <motion.button
                    key={preset.id}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={ROPPO_SPRING_SNAPPY}
                    aria-pressed={active} disabled={busy} onClick={() => selectApiPreset(preset)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '6px 11px 6px 8px',
                      borderRadius: 999,
                      border: active
                        ? '1.5px solid var(--settings-ink)'
                        : '1px solid var(--settings-line)',
                      background: active ? 'var(--settings-selection)' : 'var(--settings-alt)',
                      color: active ? 'var(--settings-ink)' : 'var(--settings-muted)',
                      fontSize: 12,
                      fontWeight: active ? 600 : 500,
                      boxShadow: active
                        ? '0 1px 4px rgba(0,0,0,0.06)'
                        : 'none',
                    }}
                  >
                    <BrandMark brand={preset.brand} size={15} framed={false} />
                    <span>{preset.label}</span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 9,
            }}
          >
            <div>
              <div style={subLabelStyle}>连接名称</div>
              <RoppoInput
                inputProps={{'aria-label':'连接名称',disabled:busy,autoComplete:'off'}} value={apiName}
                onChange={setApiName}
                placeholder={activeApiPreset.label}
                clearable={false}
              />
            </div>
            <div>
              <div style={subLabelStyle}>默认模型</div>
              <RoppoInput
                inputProps={{'aria-label':'新连接模型 ID',disabled:busy,autoComplete:'off'}} value={apiModel}
                onChange={setApiModel}
                placeholder="输入或拉取模型 ID"
                clearable={false}
              />
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.35fr 1fr',
              gap: 9,
            }}
          >
            <div>
              <div style={subLabelStyle}>API Base URL</div>
              <RoppoInput
                inputProps={{'aria-label':'API 地址',disabled:busy,autoComplete:'off'}} value={apiBaseUrl}
                onChange={v=>{setApiBaseUrl(v); setApiKey(''); setModels([]);}}
                placeholder="https://api.example.com/v1"
                clearable={false}
              />
            </div>
            <div>
              <div style={subLabelStyle}>接口协议</div>
              <RoppoSelect
                fitDialog ariaLabel="模型协议" disabled={busy} value={apiProtocol}
                onChange={v=>{setApiProtocol(v as ApiProtocol); setModels([]);}}
                options={[
                  { value: 'openai-responses', label: 'OpenAI Responses' },
                  { value: 'openai-chat', label: 'OpenAI Chat' },
                  { value: 'anthropic', label: 'Anthropic Messages' },
                  { value: 'gemini', label: 'Google Gemini' },
                ]}
              />
            </div>
          </div>

          <div>
            <div style={subLabelStyle}>
              API Key{activeApiPreset.requiresKey ? '' : '（选填）'}
            </div>
            <RoppoInput
              type="password"
              inputProps={{'aria-label':'API Key',disabled:busy,autoComplete:'off'}} value={apiKey}
              onChange={v=>{setApiKey(v); setModels([]);}}
              placeholder={activeApiPreset.keyPlaceholder}
            />
          </div>
          {!!models.length && <SettingsSelect ariaLabel="服务商返回的模型" options={models.map(value=>({value,label:value}))} value={apiModel} onChange={setApiModel} />}
          <div className="settings-form-footer">
            <RoppoButton type="button" variant="ghost" size="sm" style={{marginRight:"auto"}} disabled={busy || !endpoint.baseUrl} onClick={fetchModels}>拉取模型</RoppoButton>
            <RoppoButton type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>取消</RoppoButton>
            <RoppoButton type="submit" variant="primary" size="sm" disabled={busy || !apiModel.trim() || !endpoint.baseUrl || (activeApiPreset.requiresKey && !apiKey.trim())}>测试并保存</RoppoButton>
          </div>
          <SettingsNotice error={listing.error} />
        </form>
      )}
      {kind === 'cli' && <CliConnection save={save} busy={busy} />}
      {kind === 'subscription' && <SubscriptionConnection save={save} config={config} busy={busy} />}
      <SettingsNotice error={action.error} />
    </div>
  );
}
const subLabelStyle: React.CSSProperties = {
  fontSize: 11.5,
  fontWeight: 550,
  color: 'var(--settings-muted)',
  marginBottom: 6,
};
