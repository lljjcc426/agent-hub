import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { ROPPO_SPRING_SNAPPY, RoppoButton, RoppoInput, RoppoSegmented, RoppoSelect } from '../ui/RoppoPrimitives';
import { type BrandKey, BrandMark } from './BrandMark';
import { command } from '../../live/api';
import { SettingsNotice, SettingsSelect } from './SettingsControls';
import { OpenRouterLogin } from './OpenRouterLogin';
import { type ModelConnectionCheck, type ConfigurationView, useSettingsAction } from './settings-data';
import { applyCheckedPlan, applyModelConnection, CliConnection, SubscriptionConnection, type ModelDefinition, type ApiProtocol } from './ModelConnectionEditor';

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

type OpenCodeMode = 'local' | 'console' | 'go';
const openCodeModes = {
  local: {name:'OpenCode 本机', url:''},
  console: {name:'OpenCode Console', url:'https://opencode.ai/inference/openai/v1'},
  go: {name:'OpenCode Go', url:'https://opencode.ai/inference/go/openai/v1'},
};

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
    id: 'opencode',
    label: 'OpenCode',
    brand: 'opencode',
    baseUrl: '',
    protocol: 'openai-chat',
    keyPlaceholder: 'oc_sk_…',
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
  const [routerMode,setRouterMode] = useState('login');
  const routerLogin = apiPresetId==='openrouter' && routerMode==='login';
  const [verification,setVerification] = useState('');
  const [verifiedPlan,setVerifiedPlan] = useState<{id:string; expiresAt:number; model:string; name:string; revision:number}>();
  const [openCodeMode, setOpenCodeMode] = useState<OpenCodeMode>('local');
  const openCode = apiPresetId === 'opencode';
  const local = openCode && openCodeMode === 'local';
  const loadLocal = () => void listing.run(async () => {
    setVerifiedPlan(undefined);
    const result = await command<{models:string[]}>('/model-connections/models', {kind:'opencode-local'});
    if (!result.models.length) throw new Error('请先在 OpenCode 中连接模型服务商。');
    setModels(result.models);
    setApiModel(current => result.models.includes(current) ? current : result.models[0]);
  });
  const selectOpenCode = (mode: OpenCodeMode) => {
    setVerification('');setVerifiedPlan(undefined);
    setOpenCodeMode(mode);
    setApiName(openCodeModes[mode].name);
    setApiBaseUrl(openCodeModes[mode].url);
    setApiProtocol('openai-chat');
    setApiModel(''); setModels([]); setApiKey('');
    if (mode === 'local') loadLocal();
  };
  const selectApiPreset = (preset: ApiPreset) => {
    setVerification('');
    setRouterMode('login');
    setApiPresetId(preset.id);
    if (preset.id === 'opencode') return selectOpenCode('local');
    setApiName(preset.id === 'custom' ? '' : preset.label);
    setApiBaseUrl(preset.baseUrl);
    setApiProtocol(preset.protocol);
    setApiModel(''); setModels([]);
    setApiKey('');
  };

  const endpoint = {kind:'api' as const, protocol: apiProtocol, baseUrl: apiBaseUrl.trim(),
    ...(apiKey.trim() ? {apiKey:apiKey.trim()} : {})};
  const save = (connection:ModelDefinition) => void action.run(async () => {
    if (connection.kind==='opencode-local' && verifiedPlan && verifiedPlan.model===connection.model &&
      verifiedPlan.name===apiName && verifiedPlan.revision===config.current.revision && verifiedPlan.expiresAt>Date.now()) {
      await applyCheckedPlan(verifiedPlan.id);
    } else await applyModelConnection(config.current.revision, connection, (connection.kind==='api' || connection.kind==='opencode-local') ? apiName : undefined);
    setApiKey('');
    await applied();
    onCancel();
  }, conflict);
  const busy = action.busy || listing.busy;
  const canSave = !busy && !!apiModel.trim() && (local ? models.includes(apiModel)
    : !!endpoint.baseUrl && (!activeApiPreset.requiresKey || !!apiKey.trim()));
  const verifyLocal = () => void listing.run(async()=>{
    setVerification('');
    setVerifiedPlan(undefined);
    const revision=config.current.revision;
    const result = await command<ModelConnectionCheck & {verifiedPlan?:{id:string;expiresAt:number}}>(
      '/model-connections/opencode/test',{revision, model:apiModel, name:apiName});
    const failure = result.checks.find(item=>item.status!=='ok');
    if (!result.remoteVerified) throw Error(failure?.code==='api_rate_limited'?'OpenCode 额度或频率受限（429），可先保存连接，稍后再试。'
      : failure?.detail ?? '模型未能回复，请检查本机 OpenCode 的连接及额度。');
    if(result.verifiedPlan)setVerifiedPlan({...result.verifiedPlan, model:apiModel, name:apiName, revision});
    setVerification('模型已响应，可保存连接。');
  }, conflict);
  const fetchModels = () => void listing.run(async () => {
    setVerification('');
    const catalog = await command<{models:string[];verified?:boolean}>('/model-connections/models', endpoint);
    if (!catalog.models.length) throw new Error('服务未返回模型，请填写模型 ID');
    setModels(catalog.models);
    if(catalog.verified)setVerification('密钥已验证 · '+catalog.models.length+' 个可用模型，保存时将测试生成。');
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
          if (!routerLogin && canSave) save(local ? {kind:'opencode-local',model:apiModel} : {...endpoint,model:apiModel.trim()});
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

          {apiPresetId==='openrouter' && <RoppoSegmented id="openrouter-auth" ariaLabel="OpenRouter 接入方式"
            value={routerMode} disabled={busy} onChange={mode=>{setRouterMode(mode);setApiKey('');setApiModel('');setModels([]);}}
            items={[{value:'login',label:'登录授权'},{value:'manual',label:'API Key'}]}/>}
          {routerLogin ? <OpenRouterLogin revision={config.current.revision} applied={applied} conflict={conflict}
            onCancel={onCancel} busy={busy} run={action.run}/> : <>
          {openCode && <>
            <RoppoSegmented id="opencode-source" ariaLabel="OpenCode 来源" value={openCodeMode}
              disabled={busy} onChange={v=>selectOpenCode(v as OpenCodeMode)}
              items={[{value:'local',label:'本机'},{value:'console',label:'Console'},{value:'go',label:'Go'}]} />
            <div className="settings-drawer-note">
              {local ? '复用本机 OpenCode 2.x 登录。仅支持文本，工具由 Roppo 解析和审批。可先验证生成，也可直接保存。验证会发送一条短请求，可能消耗额度。'
                : openCodeMode==='go' ? '使用 OpenCode Go 订阅和 API Key，按订阅额度计费。'
                : '使用 OpenCode Console API Key，按量计费。免费模型请选择本机。'}
            </div>
          </>}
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
              {local ? models.length ? <SettingsSelect ariaLabel="本机 OpenCode 模型" disabled={busy}
                options={models.map(value=>({value,label:value}))} value={apiModel} onChange={value=>{setApiModel(value);setVerification('');}} />
                : <div className="settings-drawer-note">{listing.busy?'正在读取模型…':'未读取到模型'}</div>
                : <RoppoInput
                inputProps={{'aria-label':'新连接模型 ID',disabled:busy,autoComplete:'off'}} value={apiModel}
                onChange={setApiModel}
                placeholder="输入或拉取模型 ID"
                clearable={false}
              />}
            </div>
          </div>

          {!openCode && <div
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
          </div>}

          {!local && <div>
            <div style={subLabelStyle}>
              API Key{activeApiPreset.requiresKey ? '' : '（选填）'}
            </div>
            <RoppoInput
              type="password"
              inputProps={{'aria-label':'API Key',disabled:busy,autoComplete:'off'}} value={apiKey}
              onChange={v=>{setApiKey(v); setModels([]); setVerification('');}}
              placeholder={activeApiPreset.keyPlaceholder}
            />
          </div>}
          {!local && !!models.length && <SettingsSelect ariaLabel="服务商返回的模型" options={models.map(value=>({value,label:value}))} value={apiModel} onChange={setApiModel} />}
          {openCode && verification && <div className="settings-drawer-note" role="status">{verification}</div>}
          <div className="settings-form-footer" style={{flexWrap:'wrap'}}>
            {local && <RoppoButton type="button" variant="outline" size="sm" disabled={!canSave} onClick={verifyLocal}>{listing.busy?'检测中…':'验证生成'}</RoppoButton>}
            <RoppoButton type="button" variant="ghost" size="sm" style={{marginRight:"auto"}} disabled={busy || (!local && !endpoint.baseUrl)} onClick={local ? ()=>{setVerification('');loadLocal();} : fetchModels}>{local?'重新读取':openCode && apiKey.trim()?'验证密钥并拉取':'拉取模型'}</RoppoButton>
            <RoppoButton type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>取消</RoppoButton>
            <RoppoButton type="submit" variant="primary" size="sm" disabled={!canSave}>{local?'保存连接':'测试并保存'}</RoppoButton>
          </div>
          <SettingsNotice error={listing.error} />
          </>}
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
