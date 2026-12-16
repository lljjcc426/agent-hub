import { useState } from 'react';
import { command } from '../../live/api';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSegments, SettingsSelect } from './SettingsControls';
import { saveConfiguration, useSettingsAction, useSettingsResource, type ConfigurationRevision, type DecisionSettings } from './settings-data';

interface RecordSummary {
  id: string; at: number; status: string; provider?: string; model?: string; latencyMs?: number; code?: string;
  decisions?: {action:string}[];
}
function resultText(record: RecordSummary) {
  return [record.model, record.decisions?.map(item=>item.action).join(' / ') || record.code || record.status,
    record.latencyMs != null && record.latencyMs + ' ms'].filter(Boolean).join(' · ');
}
type Method = 'rules' | 'jev' | 'local' | 'external' | 'backend';
function choice(settings:DecisionSettings): Method {
  const p=settings.provider;
  if (!p || settings.mode==='off') return 'rules';
  if (p.kind==='jev' || p.kind==='backend') return p.kind;
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(p.baseUrl ?? '')?'local':'external';
}
export function DecisionLayerSection({current,reload}:{current:ConfigurationRevision;reload:()=>void}) {
  const saved=current.config.decision;
  const [draft,set]=useState(saved);
  const [method,setMethod]=useState<Method>(()=>choice(saved));
  const [probe,setProbe]=useState('');
  const [verdict,setVerdict]=useState<RecordSummary>();
  const history=useSettingsResource<RecordSummary[]>('/decision/calls');
  const action=useSettingsAction();
  const options=Object.entries(current.config.backends).filter(([,def])=>!['codex','plugin'].includes(def.kind)&&!def.subscription&&def.baseUrl!=='opencode://local')
    .map(([value,def])=>({value,label:def.label ?? value}));
  const provider=draft.provider;
  const patch=(changes:Partial<DecisionSettings>)=>{set({...draft,...changes});setVerdict(undefined);};
  const update=(field:string,value:string)=>{if (provider) patch({provider:{...provider,[field]:value||undefined}});};
  const select=(value:Method)=>{
    setMethod(value);
    if(value===choice(saved)) {set(saved);setVerdict(undefined);return;}
    const next=value==='rules'?undefined:value==='backend'?{kind:'backend',id:options[0]?.value}
      :value==='jev'?{kind:'jev',model:'jev-latest',baseUrl:'https://api.typesafe.ai/v1',apiKeyEnv:'TYPESAFE_API_KEY'}
      :{kind:'openai-chat',baseUrl:value==='local'?'http://127.0.0.1:11434/v1':'',model:''};
    patch({provider:next,...(value==='jev' && {parameters:{}, effort:undefined}),mode:value==='rules'?'off':draft.mode==='off'?'shadow':draft.mode});
  };
  const valid=method==='rules'||(method==='backend'?!!provider?.id:!!provider?.model?.trim()&&!!provider.baseUrl?.trim());
  const changed=JSON.stringify(draft)!==JSON.stringify(saved);
  const fields=<div className="settings-form">
    <SettingsField label="服务地址"><SettingsInput label="决策服务地址" value={provider?.baseUrl??''} onChange={v=>update('baseUrl',v)} /></SettingsField>
    <SettingsField label="模型"><SettingsInput label="决策模型 ID" value={provider?.model??''} onChange={v=>update('model',v)} /></SettingsField>
    {method!=='jev' && <SettingsSelect ariaLabel="决策协议" value={provider?.kind??''} onChange={v=>update('kind',v)}
      options={['openai-chat','openai-responses','anthropic','gemini'].map(value=>({value,label:value}))} />}
  </div>;
  return <SettingsSection title="决策层 · 消息前置判断" hint="在唤醒主模型前快速判定消息意图">
    <SettingsRow title="判断方式" description={method==='rules'?'不调用额外模型，沿用宿主路由规则':'使用独立模型进行前置意图分类'}>
      <SettingsSegments label="判断方式" choices={[[ 'rules','规则'],['jev','Jev'],['local','本地'],['external','外接'],...(options.length ? [['backend','已连接'] as const] : [])]}
        value={method} onChange={v=>select(v as Method)} disabled={action.busy} />
    </SettingsRow>
    {method==='backend' && <SettingsRow title="决策模型"><SettingsSelect ariaLabel="决策模型" value={provider?.id??''} options={options}
      onChange={id=>patch({provider:{kind:'backend',id}})} /></SettingsRow>}
    {method!=='rules' && method!=='backend' && <>
      <SettingsRow title="密钥变量名" description="从宿主环境变量中读取访问密钥">
        <div className="settings-model-menu"><SettingsInput label="密钥变量名" value={provider?.apiKeyEnv??''} onChange={v=>update('apiKeyEnv',v)} /></div>
      </SettingsRow>
      {method==='jev'?<SettingsDisclosure title="自定义服务地址与模型">{fields}</SettingsDisclosure>:<div className="settings-drawer">{fields}</div>}
    </>}
    {method!=='rules' && <>
      <SettingsRow title="如何使用判断结果" description="建议模式会将前置意图判断作为参考交给 Router">
        <SettingsSegments label="如何使用判断结果" choices={[[ 'shadow','只记录判断'],['advisory','给 Router 建议']]}
          value={draft.mode} onChange={mode=>patch({mode})} />
      </SettingsRow>
      <SettingsDisclosure title="前置判断指令"><textarea rows={3} maxLength={4000} aria-label="前置判断指令" value={draft.instructions}
        onChange={e=>patch({instructions:e.target.value})} /></SettingsDisclosure>
      <SettingsDisclosure title="试一条消息">
        <div className="settings-form"><SettingsInput label="决策层测试消息" value={probe} onChange={v=>{setProbe(v);setVerdict(undefined);}} maxLength={4000} />
          <div className="settings-form-footer"><SettingsButton disabled={action.busy||!valid||!probe.trim()}
            onClick={()=>void action.run(async()=>{
              setVerdict(await command<RecordSummary>('/decision/probe',{config:draft,text:probe.trim()}));
              history.reload();
            })}>测试判断</SettingsButton></div>
          {verdict && <p role="status">{resultText(verdict)}</p>}
        </div>
      </SettingsDisclosure>
    </>}
    <SettingsDisclosure title={'最近判断记录 · '+(history.value?.length??0)}>
      <SettingsNotice error={history.error} reload={history.reload} loading={!history.value}/>
      {history.value?.length===0 && <p>暂无判断记录</p>}
      {history.value?.slice(0,10).map(row=><p key={row.id}>{new Date(row.at).toLocaleString()} · {resultText(row)}</p>)}
    </SettingsDisclosure>
    {changed && <div className="settings-form-footer settings-pad"><SettingsButton disabled={action.busy} onClick={()=>select(choice(saved))}>取消</SettingsButton>
      <SettingsButton variant="primary" disabled={!valid||action.busy} onClick={()=>void action.run(async()=>{
        await saveConfiguration(current.revision,{decision:draft});reload();
      },reload)}>保存决策层</SettingsButton></div>}
    <SettingsNotice error={action.error} />
  </SettingsSection>;
}
