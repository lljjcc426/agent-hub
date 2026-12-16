import { useEffect, useState } from 'react';
import { Plus, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { BrandMark, ConnectionTypeBadge, resolveBrandKey } from './BrandMark';
import { ModelConnectionCreator } from './ModelConnectionCreator';
import { DecisionLayerSection } from './DecisionLayerSection';
import { EFFORT_LABELS, type ReasoningEffort } from '../../data/harness';
import { command } from '../../live/api';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSelect, SettingsSegments } from './SettingsControls';
import { applyModelConnection, ExistingModelConnection } from './ModelConnectionEditor';
import { type ConfigurationResource, type DecisionSettings, type ModelConnectionCheck, saveConfiguration, useConfiguration, useSettingsAction } from './settings-data';

export function ModelSettings() {
  const workspace = useWorkspaceData();
  const config = useConfiguration();
  const selection = useSettingsAction();
  const edit = useSettingsAction();
  const test = useSettingsAction();
  const [testingId, setTestingId] = useState('');
  const [capabilityError, setCapabilityError] = useState<string>();
  const catalog = workspace?.modelCatalog ?? [];
  const conversation = workspace?.selectedRow;
  const connection = catalog.find(item => item.id === conversation?.backend) ?? catalog[0];
  const backend = conversation?.backend ?? connection?.id;
  const model = conversation?.model ?? connection?.defaultModel ?? '';
  const effort = workspace?.effort ?? null;
  const unavailable = !!backend && connection?.id !== backend;
  const selectedModel = unavailable ? undefined : connection?.models.find(option => option.id === model);
  const supported = selectedModel?.efforts ?? [];
  const budget = typeof conversation?.reasoningControl === 'number' ? String(conversation.reasoningControl) : '';
  const [tokens, setTokens] = useState(budget);
  useEffect(() => setTokens(budget), [backend, model, conversation?.id, budget]);
  const efforts = [...new Set([...supported, ...(effort ? [effort] : [])])];
  const load = workspace?.loadCapabilities;

  useEffect(() => {
    if (!backend || !load) return;
    let active = true;
    setCapabilityError(undefined);
    void load(backend).catch(error => { if (active) setCapabilityError(error.message); });
    return () => { active = false; };
  }, [load, backend]);

  const choose = (id: string, name: string, value: ReasoningEffort | null) => {
    if (workspace) void selection.run(() => workspace.chooseModel(id, name, value));
  };
  const runTest = (id: string) => {
    if (!config.value || test.busy) return;
    const revision = config.value.current.revision;
    setTestingId(id);
    void test.run(async () => {
      await command<ModelConnectionCheck>('/model-connections/check', { id, revision });
      config.reload();
    }, config.reload).finally(() => setTestingId(''));
  };
  const current = config.value?.current;
  const refresh = async () => {
    config.reload();
    await workspace?.reloadModels();
  };

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState('');
  const [removing, setRemoving] = useState<{id:string;revision:number}>();
  const removal = useSettingsAction();
  const busy = edit.busy || test.busy || removal.busy;
  const remove = () => {
    if (!removing || busy) return;
    void removal.run(async () => {
      await command('/model-connections/remove', removing);
      setRemoving(undefined);
      setEditing(open => open === removing.id ? '' : open);
      await refresh();
    }, () => { setRemoving(undefined); void refresh().catch(error => workspace?.report(error.message)); });
  };
  const menu = catalog.flatMap(item => {
    const ids = [...new Set([...(item.id === backend ? [model] : []), item.defaultModel,
      ...item.models.map(option=>option.id)].filter(Boolean))];
    if (!ids.length || (item.id === backend && !model)) ids.unshift('');
    return ids.map(id=>({value:JSON.stringify([item.id,id]), label:id || item.label, hint:id ? item.label : '默认模型'}));
  });
  const quickBackend = current?.config.execution.roles?.subagent;
  const quickModel = current?.config.models?.subagent;
  const quick = quickBackend || quickModel ? JSON.stringify([quickBackend ?? backend,quickModel ?? '']) : '';
  const quickMenu = [{value:'',label:'跟随主助理'}, ...menu];
  if (quick && !quickMenu.some(item=>item.value===quick)) quickMenu.push({value:quick,label:quickModel || quickBackend || '默认'});
  return (
    <>
      <SettingsSection title="默认路由（与输入框模型选择实时同步）">
        {connection && backend ? <>
          <SettingsRow title="主助理默认模型" description="与当前会话输入框的模型选择同步">
            <div className="settings-model-menu"><SettingsSelect ariaLabel="主助理默认模型" options={menu} placeholder="请重新选择模型"
              disabled={selection.busy || removal.busy} value={JSON.stringify([backend,model])}
              onChange={value=>{const [id,name] = JSON.parse(value); choose(id,name,null);}} /></div>
          </SettingsRow>
          {!unavailable && <SettingsRow title={supported.includes('enabled') ? '思考' : '默认思考强度'}
            description={supported.includes('enabled') ? '此模型只提供开关，开启后由模型决定强度' : '复杂规划与调试时分配的推理预算'}>
            {efforts.length ? <SettingsSegments label="思考强度" value={effort ?? 'default'}
              choices={[[ 'default', '默认'], ...efforts.map(value=>[value,EFFORT_LABELS[value]] as const)]}
              disabled={selection.busy} onChange={value=>choose(backend,model,value === 'default'?null:value)} />
              : <span className="settings-value">{selectedModel?.mandatory ? '始终开启' : '模型默认'}</span>}
          </SettingsRow>}
          {selectedModel?.supportsMaxTokens && backend && <SettingsRow title="自定义思考上限"
            description="按 token 设置，需低于输出上限。选择其他强度可取消上限。">
            <SettingsInput label="思考 token 上限" value={tokens} onChange={setTokens} placeholder="输入正整数" maxLength={9} />
            <SettingsButton disabled={selection.busy || !/^[1-9]\d*$/.test(tokens) || tokens === budget}
              onClick={() => void selection.run(() => workspace!.chooseModel(backend, model, 'budget', Number(tokens)))}>应用</SettingsButton>
          </SettingsRow>}
          {current && <SettingsRow title="快速子任务模型" description="未指定模型的独立子任务使用，角色配置优先">
            <div className="settings-model-menu"><SettingsSelect ariaLabel="快速子任务模型" value={quick} options={quickMenu}
              disabled={edit.busy} onChange={value=>void edit.run(async()=>{
                const [subagent,subModel] = value ? JSON.parse(value) : [];
                const {execution,models} = current.config;
                await saveConfiguration(current.revision,{execution:{...execution,roles:{...execution.roles,subagent}},
                  models:{...models,subagent:subModel || undefined}});
                config.reload();
              },config.reload)}/></div>
          </SettingsRow>}
        </> : <SettingsRow title="还没有可选模型" />}
        <SettingsNotice error={selection.error ?? capabilityError} />
      </SettingsSection>
      <SettingsNotice error={config.error} reload={config.reload} loading={!current} />
      {current && <DecisionLayerSection key={current.revision} current={current} reload={config.reload} />}
      <section className="settings-section">
        <div className="settings-section-head"><h3>模型服务商连接</h3>
          <SettingsButton variant="secondary" icon={adding ? <X size={12}/> : <Plus size={12}/>}
            disabled={!current} aria-expanded={adding} onClick={()=>setAdding(!adding)}>{adding?'收起':'添加连接'}</SettingsButton></div>
        <AnimatePresence initial={false}>
          {adding && config.value && <motion.div initial={{ opacity:0,height:0 }} animate={{ opacity:1,height:'auto' }}
            exit={{ opacity:0,height:0 }} style={{overflow:'hidden',marginBottom:12}}>
            <ModelConnectionCreator config={config.value} onCancel={()=>setAdding(false)} applied={refresh} conflict={config.reload} />
          </motion.div>}
        </AnimatePresence>
        <div className="settings-card">
        {config.value && current && <>
          {config.value.backendCatalog.map(item => {
            const check = config.value?.connectionChecks[item.id];
            const failed = check?.checks.find(entry => entry.status !== 'ok');
            const connection = catalog.find(value => value.id === item.id);
            const definition = current.config.backends[item.id] ?? { kind: 'codex' };
            const label = definition.label ?? connection?.label ?? item.id;
            const localOpenCode = definition.baseUrl === 'opencode://local';
            let status = '尚未测试';
            if (check?.ok) {
              status = check.remoteVerified ? '模型已响应' : localOpenCode ? '已读取模型' : '连接检查通过';
            } else if (check) {
              status = failed?.detail || failed?.code || '连接检查未通过';
              if (localOpenCode && failed?.code === 'api_rate_limited') status = 'OpenCode 额度或频率受限（429），请稍后重试';
              if (localOpenCode && failed?.code === 'connection_unreachable') status = '请检查本机 OpenCode 是否正在运行';
            }

            const opened = editing===item.id;
            const confirming = removing?.id === item.id && removing.revision === current.revision;
            return <div key={item.id}>
              <div className="settings-provider">
                <BrandMark brand={resolveBrandKey(label+' '+item.kind)} size={17} />
                <div className="settings-row-copy">
                  <div className="settings-provider-name"><strong>{label}</strong>
                    {item.kind!=='plugin' && <ConnectionTypeBadge kind={definition.subscription?'subscription':item.kind==='codex'||localOpenCode?'cli':'api'} />}</div>
                  <div className="settings-row-description">{confirming ? '删除此连接？历史消息将保留。' : [item.model,status].filter(Boolean).join(' · ')}</div>
                </div>
                {confirming ? <>
                  <SettingsButton variant="ghost" disabled={removal.busy} onClick={()=>{removal.clearError(); setRemoving(undefined);}}>取消</SettingsButton>
                  <SettingsButton variant="danger" disabled={busy} onClick={remove}>{removal.busy?'删除中…':'确认删除'}</SettingsButton>
                </> : <>
                  <SettingsButton variant="ghost" disabled={removal.busy} icon={<Pencil size={12}/>} aria-expanded={opened}
                    onClick={()=>setEditing(opened?'':item.id)}>{opened?'收起':'编辑'}</SettingsButton>
                  <SettingsButton icon={<RefreshCw size={12}/>} disabled={busy} onClick={()=>runTest(item.id)}>
                    {testingId===item.id?'测试中…':'测试'}
                  </SettingsButton>
                  {item.id==='codex' || item.kind==='plugin' ? <span className="settings-delete-spacer" aria-hidden="true"/> : <SettingsButton variant="ghost" title={'删除连接「'+label+'」'}
                    icon={<Trash2 size={14}/>} style={{padding:6,color:'var(--settings-muted)'}} disabled={busy || config.refreshing}
                    onClick={()=>{
                      removal.clearError();
                      setRemoving({id:item.id,revision:current.revision});
                    }} />}
                </>}
              </div>
              {confirming && <SettingsNotice error={removal.error} />}
              <AnimatePresence initial={false}>{opened && <motion.div initial={{height:0,opacity:0}} animate={{height:'auto',opacity:1}}
                exit={{height:0,opacity:0}} transition={{height:{type:'spring',stiffness:420,damping:35},opacity:{duration:0.15}}} style={{overflow:'hidden'}}><div className="settings-drawer">
              <ExistingModelConnection key={current.revision} id={item.id} label={label} definition={definition} busy={busy || confirming}
                save={value => void edit.run(async () => {
                  await saveConfiguration(current.revision, { backends: { ...current.config.backends, [item.id]: value } });
                  await refresh();
                }, config.reload)}
                rotateKey={value => void edit.run(async () => {
                  await applyModelConnection(current.revision, value);
                  await refresh();
                }, config.reload)} />

              </div></motion.div>}</AnimatePresence>
            </div>;
          })}
        </>}
        </div>
        <SettingsNotice error={test.error ?? edit.error ?? (!removing ? removal.error : undefined)} />
      </section>
    </>
  );
}
