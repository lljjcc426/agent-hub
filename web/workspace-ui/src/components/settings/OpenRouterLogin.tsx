import { useEffect, useRef, useState } from 'react';
import { command } from '../../live/api';
import { checkAndApplyModelPlan } from './ModelConnectionEditor';
import { SettingsButton, SettingsField, SettingsInput, SettingsNotice, SettingsSelect } from './SettingsControls';
import { useSettingsAction } from './settings-data';

type Attempt = {id:string; url:string; expires:number};
const route = '/model-connections/openrouter/';
const cancel = (id:string) => void command(route+'cancel',{id}).catch(()=>{});

export function OpenRouterLogin({revision, applied, conflict, onCancel, busy, run}:{
  revision:number; applied:()=>Promise<void>; conflict:()=>void; onCancel:()=>void;
  busy:boolean; run:ReturnType<typeof useSettingsAction>['run'];
}) {
  const [attempt,setAttempt] = useState<Attempt>();
  const [connected,setConnected] = useState(false);
  const [name,setName] = useState('OpenRouter');
  const [models,setModels] = useState<string[]>([]);
  const [model,setModel] = useState('');
  const [error,setError] = useState('');
  const current = useRef<string|undefined>(undefined);
  const listing = useSettingsAction();

  useEffect(()=>()=>{if(current.current)cancel(current.current);current.current=undefined;},[]);
  const load = (id:string) => void listing.run(async()=>{
    const result=await command<{models:string[]}>(route+'models',{id});
    if (!result.models.length) throw Error('未找到可用模型，请检查 OpenRouter 账号权限。');
    const sorted=result.models.slice().sort((a,b)=>Number(b.endsWith(':free'))-Number(a.endsWith(':free')));
    setModels(sorted);
    setModel(previous=>sorted.includes(previous)?previous:sorted.find(m=>m.endsWith(':free'))??'');
  });

  const start = () => {
    // Reserve a tab within the click gesture, then isolate the provider from its opener.
    const tab=window.open('about:blank','_blank');
    if(tab)tab.opener=null;
    setError('');
    void run(async()=>{
      try{
        const next=await command<Attempt>(route+'start',{});
        if(new URL(next.url).origin!=='https://openrouter.ai')throw Error('OpenRouter 授权地址无效。');
        current.current=next.id;
        setAttempt(next);
        tab?.location.replace(next.url);
      }catch(cause){tab?.close();throw cause;}
    });
  };

  useEffect(()=>{
    if(!attempt||connected)return;
    let stopped=false,checking=false,timer:number|undefined;
    const poll=async()=>{
      if(stopped||checking||document.hidden)return;
      checking=true;
      window.clearTimeout(timer);
      try{
        const {state}=await command<{state:string}>(route+'status',{id:attempt.id});
        if(stopped)return;
        if(state==='connected'){
          setConnected(true);
          load(attempt.id);
          return;
        }
        if(state==='failed'||state==='expired'||Date.now()>=attempt.expires){
          setError('授权未完成或已过期，请重新登录。');
          setAttempt(undefined);
          cancel(attempt.id);
          current.current=undefined;
          return;
        }
      }catch{
        if(Date.now()>=attempt.expires){setAttempt(undefined);setError('授权已过期，请重试。');return;}
      }finally{checking=false;}
      if(!stopped)timer=window.setTimeout(poll,2500);
    };
    void poll();
    window.addEventListener('focus',poll);
    document.addEventListener('visibilitychange',poll);
    return ()=>{stopped=true;window.clearTimeout(timer);window.removeEventListener('focus',poll);document.removeEventListener('visibilitychange',poll);};
  },[attempt,connected]);

  const save=()=>void run(async()=>{
    if(!attempt||!model)return;
    const plan=await command<{id:string}>(route+'plan',{id:attempt.id,revision,name,model});
    await checkAndApplyModelPlan(plan.id);
    await applied();
    onCancel();
  },conflict);
  const pending=busy||listing.busy;
  const restart=()=>{
    if(current.current)cancel(current.current);
    current.current=undefined;
    setAttempt(undefined);
    setConnected(false);
    setModels([]);setModel('');setError('');
  };
  return <>
    {!attempt && <div className="settings-drawer-note">在 OpenRouter 官网授权，回来后选择模型。不会更改当前默认模型。</div>}
    {attempt && !connected && <div role="status" className="settings-drawer-note">
      等待授权，完成后请回到此页。<a href={attempt.url} target="_blank" rel="noreferrer">重新打开授权页</a>
    </div>}
    {connected && <>
      <div className="settings-drawer-note" role="status">已授权 · {listing.busy?'正在读取模型…':'免费模型优先显示，测试选中的模型可能产生费用。'}</div>
      <SettingsField label="连接名称"><SettingsInput label="OpenRouter 连接名称" value={name} onChange={setName} maxLength={100} disabled={pending}/></SettingsField>
      {!!models.length && <SettingsField label="默认模型"><SettingsSelect ariaLabel="OpenRouter 模型" value={model}
        disabled={pending} onChange={setModel} options={[...(!model?[{value:'',label:'请选择模型'}]:[]),...models.map(value=>({value,label:value}))]}/></SettingsField>}
    </>}
    <SettingsNotice error={error||listing.error}/>
    <div className="settings-form-footer" style={{flexWrap:'wrap'}}>
      {connected && attempt && <SettingsButton type="button" disabled={pending} onClick={()=>load(attempt.id)}>重新读取</SettingsButton>}
      {attempt && <SettingsButton type="button" disabled={pending} onClick={restart}>重新登录</SettingsButton>}
      <SettingsButton type="button" disabled={busy} onClick={onCancel}>取消</SettingsButton>
      {!attempt && <SettingsButton type="button" disabled={busy} variant="primary" onClick={start}>登录 OpenRouter</SettingsButton>}
      {connected && <SettingsButton type="button" variant="primary" disabled={pending||!model} onClick={save}>测试并保存</SettingsButton>}
    </div>
  </>;
}
