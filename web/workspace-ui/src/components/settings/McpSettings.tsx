import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  ROPPO_SPRING_SNAPPY,
  RoppoBadge,
  RoppoButton,
  RoppoInput,
  RoppoSelect,
  RoppoSwitch,
} from '../ui/RoppoPrimitives';

import { command } from '../../live/api';
import { TagTokenInput } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSwitch } from './SettingsControls';
import { type ConnectionSettings, useConfiguration, useSettingsAction } from './settings-data';

// Parse argv literally. No shell, interpolation, globbing or command substitution.
export function splitMcpCommand(value:string) {
  const args:string[]=[];
  let token='', quote='', started=false;
  for(let i=0;i<value.length;i++){
    const char=value[i];
    if (char==='\\' && quote!=="'" && i+1<value.length && /[\s"'\\]/.test(value[i+1])) {token+=value[++i];started=true;}
    else if(quote){if(char===quote)quote='';else token+=char;}
    else if(char==='"'||char==="'"){quote=char;started=true;}
    else if(/\s/.test(char)){if(started)args.push(token); token='';started=false;}
    else {token+=char;started=true;}
  }
  if(quote)throw Error('启动命令的引号没有闭合');
  if(started)args.push(token);
  if(!args[0])throw Error('请输入启动命令');
  return {kind:'stdio' as const,command:args[0],args:args.slice(1)};
}

export function McpSettings({addSearch}: {addSearch: boolean}) {
  const config=useConfiguration();
  const action=useSettingsAction();
  const snapshot=config.value?.current;
  const [discovered,setDiscovered]=useState<Record<string,string[]>>({});
  const [receipt,setReceipt]=useState('');
  const [removing,setRemoving]=useState('');
  const [catalog,setCatalog]=useState<string[]>([]);
  const [grants,setGrants]=useState<string[]>([]);
  const servers=(config.value?.toolConnections ?? []).flatMap(item=>{
    const def=snapshot?.config.toolConnections[item.id];
    if (!def) return [];
    const transport=def.transport;
    const direct=snapshot?.config.execution.direct?.toolConnections?.includes(item.id)??false;
    return [{...item,def,direct,name:item.label,endpoint:transport.kind==='stdio'?transport.command:
      transport.kind==='http'?new URL(transport.url).origin:'由宿主部署',
      editable:transport.kind==='stdio'||transport.kind==='http',
      tools:[...new Set([...item.allowedTools,...(def.availableTools??[]),...(discovered[item.id]??[])])].map(name=>({
        name,enabled:item.allowedTools.includes(name),readOnly:def.readOnlyTools?.includes(name)??false
      }))}];
  });
  const enabledCount=servers.filter(s=>s.enabled).length;
  const activeToolCount=servers.reduce((sum,item)=>sum+(item.enabled?item.allowedTools.length:0),0);
  const [adding, setAdding] = useState(addSearch);
  const [webSearch, setWebSearch] = useState(addSearch);
  const [newName, setNewName] = useState(addSearch ? 'web-search' : '');
  const [newTransport, setNewTransport] = useState<'stdio' | 'http'>('stdio');
  const [newEndpoint, setNewEndpoint] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(
    servers[0]?.id ?? null
  );
  const [reloadingId, setReloadingId] = useState<string | null>(null);

  const revision=snapshot?.revision;
  const reset=()=>{setCatalog([]);setGrants([]);setReceipt('');};
  const handleAdd=(event:React.FormEvent)=>{
    event.preventDefault();
    if(!newEndpoint.trim()||!newName.trim()||!revision && revision!==0)return;
    void action.run(async()=>{
      const transport=newTransport==='stdio'?splitMcpCommand(newEndpoint):{kind:'http',url:newEndpoint.trim()};
      if(!catalog.length){
        const result=await command<{tools:string[];total:number}>('/api/settings/mcp/discover',{revision,transport});
        if(!result.tools.length) throw Error('未发现可授权的工具');
        setCatalog(result.tools);
        setReceipt(result.total>result.tools.length?'仅展示前 150 个可用工具。请选择允许调用的工具。':'选择允许调用的工具。新服务默认不授予普通会话。');
        return;
      }
      if(!grants.length)return;
      const result=await command<{id:string}>('/api/settings/mcp',{revision,label:newName.trim(),transport,enabled:true,direct:false,...(webSearch && {webSearch:true}),
        allowedTools:grants,availableTools:catalog,readOnlyTools:[],assistantReadTools:[]});
      setExpandedId(result.id);setAdding(false);setWebSearch(false);setNewName('');setNewEndpoint('');reset();config.reload();
    },config.reload);
  };
  const reconnect=(id:string)=>void action.run(async()=>{
    setReloadingId(id);setReceipt('');
    try{
      const list=servers.filter(s=>s.enabled&&(id==='all'||s.id===id));
      const failed:string[]=[];
      for(const item of list){
        try {
          const response=await command<{tools:string[]}>('/api/settings/mcp/check',{revision,id:item.id});
          setDiscovered(old=>({...old,[item.id]:response.tools}));
          if(item.allowedTools.some(name=>!response.tools.includes(name)))failed.push(item.name);
        }catch{failed.push(item.name);}
      }
      config.reload();
      setReceipt(failed.length?'连接失败或部分工具不可用 · '+failed.join('、'):list.length?'已重新连接 '+list.length+' 个服务':'已更新服务列表');
    }finally{setReloadingId(null);}
  });
  const edit=(m:typeof servers[number],enabled:boolean,allowedTools=m.allowedTools)=>void action.run(async()=>{
    if(!allowedTools.length)throw Error('至少保留一项授权，或关闭整个服务。');
    await command('/api/settings/mcp',{revision,id:m.id,label:m.name,enabled,direct:m.direct,allowedTools,
      availableTools:m.tools.map(t=>t.name), readOnlyTools:m.def.readOnlyTools?.filter(t=>allowedTools.includes(t))??[],
      assistantReadTools:m.def.assistantReadTools?.filter(t=>allowedTools.includes(t))??[]});
    setReceipt('');config.reload();
  },config.reload);
  const remove=(id:string)=>{
    if(removing!==id){setRemoving(id);return;}
    void action.run(async()=>{await command('/api/settings/mcp/remove',{revision,id});setRemoving('');setExpandedId(null);config.reload();},config.reload);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Summary Header Bar */}
      <div
        style={{
          padding: '12px 15px',
          borderRadius: 15,
          border: '1px solid var(--settings-line)',
          background: 'var(--settings-alt)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div>
            <div style={{ fontSize: 11.2, color: 'var(--settings-muted)' }}>已启用服务</div>
            <div
              style={{
                fontSize: 16,
                fontWeight: 650,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {enabledCount} / {servers.length}
            </div>
          </div>
          <span
            style={{ width: 1, height: 26, background: 'var(--settings-line)', display: 'block' }}
          />
          <div>
            <div style={{ fontSize: 11.2, color: 'var(--settings-muted)' }}>已授权工具数</div>
            <div
              style={{
                fontSize: 16,
                fontWeight: 650,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {activeToolCount} 个
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <RoppoButton
            variant="outline"
            size="sm"
            icon={
              <RefreshCw
                size={12}
                className={reloadingId === 'all' ? 'animate-spin' : undefined}
              />
            }
            disabled={action.busy} onClick={()=>reconnect('all')}
          >
            全部刷新
          </RoppoButton>
          <RoppoButton
            variant="primary"
            size="sm"
            icon={adding ? <X size={12.5} /> : <Plus size={12.5} />}
            aria-expanded={adding} disabled={action.busy || !snapshot} onClick={() => {reset();setWebSearch(false);setNewName('');setNewEndpoint('');setAdding(v=>!v);}}
          >
            {adding ? '收起' : '添加 MCP'}
          </RoppoButton>
        </div>
      </div>

      {/* Add MCP Form */}
      <AnimatePresence initial={false}>
        {adding && (
          <motion.form
            onSubmit={handleAdd}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            style={{ overflow: 'hidden' }}
          >
            <div
              style={{
                padding: 15,
                borderRadius: 16,
                border: '1px solid var(--settings-line)',
                background: 'var(--settings-alt)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12.8, fontWeight: 600, color: 'var(--settings-ink)' }}>
                {webSearch ? '配置网页检索服务（请选择 web_search，保存后到连接器中启用）' : '新增 MCP 服务器（连接并读取工具后，选择授权范围）'}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1.1fr 1fr',
                  gap: 8,
                }}
              >
                <RoppoInput
                  inputProps={{'aria-label':'MCP 服务名称',disabled:action.busy,maxLength:100}} value={newName}
                  onChange={setNewName}
                  placeholder="服务名称（如 github-mcp）"
                />
                <RoppoSelect
                  fitDialog disabled={action.busy} ariaLabel="MCP 传输方式" value={newTransport}
                  onChange={(v) => {reset();setNewEndpoint('');setNewTransport(v as 'stdio' | 'http');}}
                  options={[
                    { value: 'stdio', label: '本地命令 (stdio)' },
                    { value: 'http', label: '远程端点 (HTTP)' },
                  ]}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <RoppoInput
                    inputProps={{'aria-label':newTransport==='stdio'?'MCP 启动命令':'MCP 服务地址',disabled:action.busy}} value={newEndpoint}
                    onChange={value=>{reset();setNewEndpoint(value);}}
                    placeholder={
                      newTransport === 'stdio'
                        ? '启动命令（如 npx -y @org/mcp-server）'
                        : '远程地址（https://...）'
                    }
                  />
                </div>
                <RoppoButton type="submit" variant="primary" size="md" disabled={action.busy||!newName.trim()||!newEndpoint.trim()||!!catalog.length&&!grants.length}>
                  {action.busy?'处理中…':catalog.length?'确认添加':'连接并加载'}
                </RoppoButton>
              </div>

              {catalog.length>0 && <div className="settings-tool-chips">{catalog.map(name=><button key={name} type="button"
                aria-pressed={grants.includes(name)} onClick={()=>setGrants(old=>old.includes(name)?old.filter(t=>t!==name):[...old,name])}>{name}</button>)}</div>}
            </div>
          </motion.form>
        )}
      </AnimatePresence>


      <SettingsNotice error={config.error??action.error} reload={config.error?config.reload:undefined} loading={!snapshot} />
      {receipt && <p className="settings-loading" role="status">{receipt}</p>}
      {/* Server List */}
      <div>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--settings-muted)',
            marginBottom: 8,
            padding: '0 2px',
          }}
        >
          已配置 MCP 服务器
        </div>
        <div
          style={{
            background: 'var(--settings-paper)',
            border: '1px solid var(--settings-line)',
            borderRadius: 16,
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.018)',
          }}
        >
          {servers.map((m, idx) => {
            const isExpanded = expandedId === m.id;
            const isReloading = reloadingId === m.id;
            const tools = m.tools ?? [];
            const enabledTools = tools.filter((t) => t.enabled).length;

            return (
              <div
                key={m.id}
                style={{
                  borderTop: idx > 0 ? '1px solid var(--settings-line)' : undefined,
                }}
              >
                <div
                  style={{
                    padding: '13px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <span
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 10,
                        background: 'var(--settings-alt)',
                        border: '1px solid var(--settings-line)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--settings-ink)',
                        flexShrink: 0,
                      }}
                    >
                      {m.transport === 'stdio' ? (
                        <Terminal size={15} />
                      ) : (
                        <Server size={15} />
                      )}
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--settings-ink)',
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                          }}
                        >
                          {m.name}
                        </span>
                        <RoppoBadge tone={m.enabled ? 'running' : 'neutral'} dot={m.enabled}>
                          {m.enabled ? '已启用' : '已停用'}
                        </RoppoBadge>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '1.5px 7px',
                            borderRadius: 999,
                            background: 'var(--settings-track)',
                            color: 'var(--settings-muted)',
                          }}
                        >
                          {m.transport} · {tools.length ? `${enabledTools}/${tools.length}` : m.allowedTools.length} 工具
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11.4,
                          color: 'var(--settings-muted)',
                          marginTop: 3,
                          fontFamily: 'SF Mono, ui-monospace, monospace',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {m.endpoint}
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flexShrink: 0,
                    }}
                  >
                    {tools.length > 0 && (
                      <RoppoButton
                        variant={isExpanded ? 'secondary' : 'ghost'} aria-expanded={isExpanded}
                        size="sm"
                        onClick={() =>
                          setExpandedId((cur) => (cur === m.id ? null : m.id))
                        }
                      >
                        <span>工具</span>
                        <motion.span
                          animate={{ rotate: isExpanded ? 180 : 0 }}
                          transition={ROPPO_SPRING_SNAPPY}
                          style={{ display: 'inline-flex' }}
                        >
                          <ChevronDown size={12.5} />
                        </motion.span>
                      </RoppoButton>
                    )}
                    <RoppoButton
                      variant="outline"
                      size="icon"
                      title="重新连接并刷新工具"
                      disabled={!m.enabled || action.busy} onClick={()=>reconnect(m.id)}
                      style={{ width: 28, height: 28 }}
                    >
                      <RefreshCw
                        size={12}
                        className={isReloading ? 'animate-spin' : undefined}
                      />
                    </RoppoButton>
                    <RoppoSwitch
                      checked={m.enabled}
                      ariaLabel={'启用 '+m.name} disabled={action.busy} onChange={val=>edit(m,val)}
                    />
                  </div>
                </div>

                {/* Expandable Tool Permissions Drawer */}
                <AnimatePresence initial={false}>
                  {isExpanded && tools.length > 0 && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      style={{
                        overflow: 'hidden',
                        borderTop: '1px solid var(--settings-line)',
                        background: 'var(--settings-alt)',
                      }}
                    >
                      <div
                        style={{
                          padding: '11px 16px 13px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 550,
                              color: 'var(--settings-muted)',
                            }}
                          >
                            单工具启停授权（点击胶囊快速开关）
                          </span>
                          {m.editable && <RoppoButton variant="ghost" size="sm" icon={<Trash2 size={11.5} />}
                            disabled={action.busy} onClick={()=>remove(m.id)}>{removing===m.id?'确认移除':'移除服务'}</RoppoButton>}
                          {removing===m.id && <SettingsButton onClick={()=>setRemoving('')}>取消</SettingsButton>}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 6,
                          }}
                        >
                          {tools.map((tool) => (
                            <motion.button
                              key={tool.name}
                              type="button"
                              whileTap={{ scale: 0.96 }}
                              aria-pressed={tool.enabled} disabled={action.busy}
                              onClick={()=>edit(m,m.enabled,tool.enabled?m.allowedTools.filter(t=>t!==tool.name):[...m.allowedTools,tool.name])}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                padding: '4.5px 10px',
                                borderRadius: 999,
                                border: tool.enabled
                                  ? '1px solid var(--settings-ink)'
                                  : '1px solid var(--settings-line)',
                                background: tool.enabled ? 'var(--settings-paper)' : 'var(--settings-track)',
                                color: tool.enabled ? 'var(--settings-ink)' : 'var(--settings-muted)',
                                fontSize: 11.6,
                                fontFamily: 'SF Mono, ui-monospace, monospace',
                              }}
                            >
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  background: tool.enabled
                                    ? 'var(--settings-ink)'
                                    : 'var(--settings-muted)',
                                }}
                              />
                              <span>{tool.name}</span>
                              {tool.readOnly === false && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    padding: '0 5px',
                                    borderRadius: 999,
                                    background: 'var(--settings-track)',
                                    color: 'var(--settings-muted)',
                                    fontFamily: 'inherit',
                                  }}
                                >
                                  写
                                </span>
                              )}
                            </motion.button>
                          ))}
                        </div>

                        <SettingsDisclosure title="服务与委派权限">
                          <McpEditor key={revision} id={m.id} definition={m.def} direct={m.direct} revision={snapshot!.revision} reload={config.reload}/>
                        </SettingsDisclosure>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}

          {snapshot && !servers.length && <p className="settings-loading">还没有配置 MCP 服务</p>}
        </div>
      </div>
    </div>
  );
};

function McpEditor({ id, definition, direct = false, revision, reload }: {
  id: string; definition: ConnectionSettings; direct?: boolean; revision: number; reload: () => void;
}) {
  const [name, setName] = useState(definition?.label ?? id ?? '');
  const [enabled, setEnabled] = useState(definition?.enabled ?? true);
  const [granted, setGranted] = useState(direct);
  const [allow, setAllow] = useState(definition?.allowedTools ?? []);
  const [reads, setReads] = useState(definition?.readOnlyTools ?? []);
  const [delegated, setDelegated] = useState(definition?.assistantReadTools ?? []);
  const action = useSettingsAction();
  const supportsDirect = !definition || ['stdio', 'http'].includes(definition.transport.kind);
  const allowedReads = reads.filter(tool => allow.includes(tool));
  const allowedDelegated = delegated.filter(tool => allowedReads.includes(tool));
  const valid = name.trim() && allow.length >= 1;
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    void action.run(async () => {
      await command('/api/settings/mcp', {
        ...(id && { id }), revision, label: name.trim(), enabled, direct: supportsDirect && granted, allowedTools: allow,
        readOnlyTools: allowedReads, assistantReadTools: allowedDelegated,
      });
      reload();
    }, reload);
  }}>
    <SettingsField label="服务名称"><SettingsInput label="MCP 服务名称" value={name} onChange={setName} maxLength={100} /></SettingsField>
    <SettingsField label="允许调用的工具">
      <TagTokenInput tags={allow} onChange={setAllow} placeholder="输入工具名称后回车…" />
    </SettingsField>
    {allow.length > 0 && <div className="settings-tool-grants">
      <div className="settings-drawer-note"><span>工具</span><span>只读</span><span>可委派</span></div>
      {allow.map(tool => <div key={tool}>
        <code>{tool}</code>
        <SettingsSwitch label={'只读 ' + tool} checked={allowedReads.includes(tool)} onChange={value =>
          setReads(list => value ? [...list, tool] : list.filter(item => item !== tool))} />
        <SettingsSwitch label={'可委派 ' + tool} checked={allowedDelegated.includes(tool)}
          disabled={!allowedReads.includes(tool)}
          onChange={value => setDelegated(list => value ? [...list, tool] : list.filter(item => item !== tool))} />
      </div>)}
    </div>}
    <SettingsRow title="启用服务"><SettingsSwitch label="启用 MCP 服务" checked={enabled} disabled={action.busy} onChange={setEnabled} /></SettingsRow>
    {supportsDirect && <SettingsRow title="授予普通会话">
      <SettingsSwitch label="授予普通会话使用 MCP" checked={granted} disabled={action.busy} onChange={setGranted} />
    </SettingsRow>}
    <div className="settings-form-footer">
      <SettingsButton type="submit" disabled={action.busy || !valid}>保存 MCP 配置</SettingsButton>
    </div>
    <SettingsNotice error={action.error} />
  </form>;
}
