import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BrandMark, resolveBrandKey } from './BrandMark';
import { KaggleSettings, type KaggleAccess } from './KaggleSettings';
import { ConnectorPairing } from './ConnectorPairing';
import { command, request } from '../../live/api';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from './SettingsControls';
import { type ConfigurationResource, type LiveConfiguration, saveConfiguration, useConfiguration, useSettingsAction, useSettingsResource } from './settings-data';

const list = (value: string) => [...new Set(value.split(/[，,\n]/).map(part => part.trim()).filter(Boolean))];
const labelFor = (name: string) => ({
  disconnected: '未连接', connected: '已连接', auth_required: '需要重新授权',
  preparing: '正在准备授权', checking: '正在检查连接', authorize: '等待授权', failed: '授权失败',
}[name] ?? name);

type OfficeAppView =
  | {status: 'disconnected' | 'preparing' | 'checking'}
  | {status: 'authorize'; url: string}
  | {status: 'failed'; code: string}
  | {status: 'connected' | 'auth_required'; toolCount: number; kaggle?: KaggleAccess};
type OfficeApp = { kind: 'linear' | 'notion' | 'kaggle'; label: string } & OfficeAppView;
interface GithubState { status: string; oauthConfigured?: boolean; account?: string; taskAccess?: string }
interface ConnectorDefinition {
  kind: string;
  label: string;
  setup?: { fields: Array<{ name: string; label?: string; required?: boolean; input?: string; credential?: boolean }> };
}
interface ConfiguredSource { id: string; kind: string; label: string; enabled: boolean; configured: boolean; resourceAccessControls?: boolean; officeManaged?: boolean }
interface Inventories { revision: number; instances: ConfiguredSource[]; github?: GithubState; officeApps?: OfficeApp[]; definitions: ConnectorDefinition[] }

export function ConnectorSettings({ openMcp }: { openMcp: (addSearch: boolean) => void }) {
  const connectors = useSettingsResource<Inventories>('/api/connectors');
  const config = useConfiguration();
  const action = useSettingsAction();
  const [pairing, setPairing] = useState<{kind: 'feishu' | 'dingtalk' | 'wecom'; id?: string}>();
  const found = connectors.value;
  const current = config.value?.current;
  const finishPairing = () => {
    setPairing(undefined);
    connectors.reload();
    config.reload();
  };
  const web = current?.config.toolConnections['web-search'];
  const webReady = web?.enabled && ['stdio','http'].includes(web.transport.kind) && web.allowedTools.includes('web_search');
  const granted = current?.config.execution.direct?.toolConnections ?? [];
  const directBrowser = current?.config.browser.enabled && current.config.execution.direct?.browser?.enabled !== false;
  return (
    <>
      <SettingsSection title="内置能力">
        <SettingsNotice error={config.error} reload={config.reload} loading={!current} />
        {current && <SettingsRow title="内置浏览器" description={current.config.browser.enabled
          ? '允许助理打开网页、点击交互并支持你随时人工接管' : '宿主浏览器服务尚未启用'}>
          <SettingsSwitch label="内置浏览器" checked={!!directBrowser} disabled={action.busy || !current.config.browser.enabled}
            onChange={enabled => void action.run(async () => {
              await saveConfiguration(current.revision, { execution: {
                ...current.config.execution,
                direct: { ...current.config.execution.direct, browser: { ...current.config.execution.direct?.browser, enabled } },
              } });
              config.reload();
            }, config.reload)} />
        </SettingsRow>}
        {current && <>
          <SettingsRow title="保留浏览器登录态" description="已登录网站的 Cookie 和登录会话由本机浏览器管理">
            <span className="settings-value">Ego Lite</span>
          </SettingsRow>
          <SettingsRow title="联网网页检索" description={webReady ? '允许普通对话使用已授权的网页检索工具' : '在 MCP 服务中配置并启用 web-search，授权网页检索工具'}>
            {webReady ? <SettingsSwitch label="联网网页检索" checked={granted.includes('web-search')} disabled={action.busy || config.refreshing}
              onChange={enabled => void action.run(async () => {
                const toolConnections = granted.filter(id => id !== 'web-search');
                if (enabled) toolConnections.push('web-search');
                await saveConfiguration(current.revision, { execution: { ...current.config.execution,
                  direct: { ...current.config.execution.direct, toolConnections } } });
                config.reload();
              }, config.reload)} /> : <SettingsButton onClick={() => openMcp(!web)}>配置服务</SettingsButton>}
          </SettingsRow>
        </>}
        <SettingsNotice error={action.error} />
      </SettingsSection>
      <SettingsSection title="外部应用与会话渠道">
        <SettingsNotice error={connectors.error} reload={connectors.reload} loading={!found} />
        {found && <>
          <ConnectorRow kind="github" title="GitHub" subtitle={labelFor(found.github?.status ?? 'disconnected')}>
            <GithubConnector github={found.github} revision={found.revision} reload={connectors.reload} />
          </ConnectorRow>
          {['gitlab', 'slack'].map(kind => {
            const definition = found.definitions.find(d => d.kind === kind && d.setup?.fields.length);
            return definition && !found.instances.some(item => item.kind === kind)
              ? <ConnectorRow key={kind} kind={kind} title={kind === 'slack' ? 'Slack' : 'GitLab'} subtitle="未连接">
                  <NewConnector inventory={{...found, definitions: [definition]}} reload={finishPairing} />
                </ConnectorRow> : null;
          })}
          {(['feishu', 'dingtalk', 'wecom'] as const).map((kind, n) =>
            <ConnectorRow key={kind} kind={kind} title={['飞书 / Lark', '钉钉', '企业微信'][n]}
              subtitle={found.instances.some(item => item.kind === kind && item.enabled) ? '已启用' : '未连接'}
              onPair={() => setPairing({ kind })} />)}
          {found.officeApps?.map(app => <ConnectorRow key={app.kind} kind={app.kind} title={app.label} subtitle={labelFor(app.status)}>
            <OfficeConnector app={app} reload={connectors.reload} network={current?.config.work.network}
              enableNetwork={async () => { await command('/api/connected-apps/network', { revision: found.revision }); finishPairing(); }} />
          </ConnectorRow>)}
          {pairing && <div className="settings-drawer">
            <ConnectorPairing key={pairing.kind + pairing.id} kind={pairing.kind} sourceId={pairing.id}
              onClose={() => setPairing(undefined)} onConnected={finishPairing} />
          </div>}
          {found.instances.map(item => {
            const source = current?.config.sources.find(entry => entry.id === item.id);
            return <ConnectorRow key={item.id} kind={item.kind} title={item.label}
              subtitle={item.enabled ? '已启用' : '已停用'}>
              <SourceEditor item={item} source={source} config={config} revision={found.revision} reload={connectors.reload} />
              {item.officeManaged && (item.kind === 'dingtalk' || item.kind === 'wecom') && (
                <SettingsButton onClick={() => setPairing({ kind: item.kind as 'dingtalk' | 'wecom', id: item.id })}>选择群聊</SettingsButton>
              )}
            </ConnectorRow>;
          })}
          {!!found.definitions.some(def => def.setup?.fields.length) && <SettingsDisclosure title="添加连接器">
            <NewConnector inventory={found} reload={finishPairing} />
          </SettingsDisclosure>}
        </>}
      </SettingsSection>
    </>
  );
}

const categories: Record<string, string> = {
  kaggle: '数据集、竞赛、模型与 Notebook',
  github: '代码与 Issue', gitlab: '代码与 MR', feishu: '文档与审批', slack: '消息协作',
  notion: '知识库与文档', linear: '项目与任务', dingtalk: '消息与群聊', wecom: '消息与群聊',
};

function ConnectorRow({ kind, title, subtitle, children, onPair }: {
  kind: string; title: string; subtitle: string; children?: React.ReactNode; onPair?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const active = ['已连接', '已启用'].includes(subtitle);
  const isKaggle = kind === 'kaggle';
  return <div ref={row}>
    <div className="settings-provider">
      <BrandMark brand={resolveBrandKey(kind)} size={17} />
      <div className="settings-row-copy">
        <div className="settings-provider-name"><strong>{title}</strong><span className="settings-badge" data-active={active}>{subtitle}</span></div>
        <div className="settings-row-description">{categories[kind] ?? kind}{!isKaggle && ' · ' + subtitle}</div>
      </div>
      <SettingsButton variant={active || expanded ? 'outline' : 'primary'} aria-expanded={onPair ? undefined : expanded}
        onClick={onPair ?? (() => setExpanded(value => !value))}>
        {onPair ? '扫码连接' : expanded ? '收起' : active ? '配置' : isKaggle ? '连接' : '授权连接'}
      </SettingsButton>
    </div>
    <AnimatePresence initial={false}>
      {expanded && <motion.div key="configuration" initial={{height:0,opacity:0}} animate={{height:'auto',opacity:1}}
        onAnimationComplete={() => { if (isKaggle && expanded) row.current?.scrollIntoView({ block: 'nearest' }); }}
        exit={{height:0,opacity:0}} transition={{height:{type:'spring',stiffness:420,damping:35},opacity:{duration:0.15}}} style={{overflow:'hidden'}}>
        <div className="settings-drawer">{children}</div>
      </motion.div>}
    </AnimatePresence>
  </div>;
}

function GithubConnector({ github: connection, revision, reload }: { github?: GithubState; revision: number; reload: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [url, setUrl] = useState('');
  const [repository, setRepository] = useState('');
  const [permissions, setPermissions] = useState<{ push: { status: string }; read: Record<string, {status:string}> }>();
  const [result, setResult] = useState('');
  const action = useSettingsAction();
  const start = () => void action.run(async () => {
    setResult('');
    if (!connection?.oauthConfigured) {
      await command('/api/connected-apps/github/client', { clientId: clientId.trim(), clientSecret: clientSecret.trim() });
      setClientSecret('');
    }
    const response = await command<{url: string}>('/api/connected-apps/github/start', {});
    if (new URL(response.url).origin !== 'https://github.com') throw Error('未收到 GitHub 官方授权地址');
    setUrl(response.url);
  });
  return <div className="settings-form">
    {connection?.account && <p>GitHub · @{connection.account}</p>}
    {!connection?.oauthConfigured && !url && <>
      <p>在 GitHub OAuth App 中使用此回调地址</p>
      <code className="settings-break">{location.origin}/api/connected-apps/github/callback</code>
      <SettingsField label="Client ID"><SettingsInput label="GitHub Client ID" value={clientId} onChange={setClientId} /></SettingsField>
      <SettingsField label="Client Secret"><SettingsInput label="GitHub Client Secret" type="password" value={clientSecret} onChange={setClientSecret} /></SettingsField>
    </>}
    <div className="settings-form-footer">
      {!url && <SettingsButton disabled={action.busy || !connection?.oauthConfigured && (!clientId.trim() || !clientSecret.trim())}
        onClick={start}>{connection?.account ? '重新授权' : '连接 GitHub'}</SettingsButton>}
      {url && <>
        <a className="settings-button" href={url} target="_blank" rel="noopener noreferrer">在 GitHub 确认授权</a>
        <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
          const state = await request<GithubState>('/api/connectors/github/setup');
          setResult(labelFor(state.status));
          if (state.status === 'connected') reload();
        })}>检查授权结果</SettingsButton>
      </>}
      {connection?.account && <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
        await command('/api/connectors/github/disconnect', {});
        reload();
      })}>断开连接</SettingsButton>}
      {connection?.taskAccess === 'network_disabled' && <SettingsButton disabled={action.busy}
        onClick={() => void action.run(async () => {
          await command('/api/connectors/github/task-network', { revision });
          reload();
        }, reload)}>开启任务联网</SettingsButton>}
    </div>
    {connection?.status === 'connected' && <>
      <SettingsField label="仓库权限"><SettingsInput label="检查仓库权限" placeholder="owner/repo" value={repository} onChange={setRepository} /></SettingsField>
      <div className="settings-form-footer"><SettingsButton disabled={action.busy || !repository.includes('/')} onClick={() =>
        void action.run(async () => setPermissions(await command('/api/connectors/github/permissions', { repository: repository.trim() })))}>
        测试仓库权限
      </SettingsButton></div>
      {permissions && <p role="status">推送 {permissions.push.status} · {Object.entries(permissions.read).map(([name, value]) => name + ' ' + value.status).join(' · ')}</p>}
    </>}
    {result && <p role="status">{result}</p>}
    <SettingsNotice error={action.error} />
  </div>;
}

function OfficeConnector({ app, reload, network, enableNetwork }: {
  app: OfficeApp; reload: () => void; network?: boolean; enableNetwork: () => Promise<void>;
}) {
  const path = '/api/connectors/' + app.kind + '/setup';
  const isKaggle = app.kind === 'kaggle';
  const access = 'toolCount' in app ? app.kaggle : undefined;
  const [view, setView] = useState<OfficeAppView>(app);
  const [polling, setPolling] = useState(false);
  const [problem, setProblem] = useState<string>();
  const action = useSettingsAction();
  useEffect(() => { if (!polling) setView(app); }, [app]);
  useEffect(() => {
    if (!isKaggle) return;
    const controller = new AbortController();
    void request<OfficeAppView>(path, { signal: controller.signal }).then(next => {
      if (['preparing', 'checking', 'authorize'].includes(next.status)) {
        setView(next);
        setPolling(true);
      }
    }).catch(error => { if (!controller.signal.aborted) setProblem(error.message); });
    return () => controller.abort();
  }, [path, isKaggle]);
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let timer: number;
    const refresh = () => {
      void request<OfficeAppView>(path, { signal: controller.signal }).then(next => {
        if (controller.signal.aborted) return;
        setView(next);
        if (next.status === 'authorize' || next.status === 'preparing' || next.status === 'checking') {
          timer = window.setTimeout(refresh, 1300);
        } else {
          setPolling(false);
          if (next.status === 'connected') reload();
        }
      }).catch(error => { if (!controller.signal.aborted) { setProblem(error.message); setPolling(false); } });
    };
    timer = window.setTimeout(refresh, 1300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, polling, reload]);
  const start = (data: object) => void action.run(async () => {
    setProblem(undefined);
    const next = await command<OfficeAppView>(path + '/start', data);
    setView(next);
    setPolling(['preparing', 'checking', 'authorize'].includes(next.status));
  });
  const disconnect = () => void action.run(async () => {
    setView(await command<OfficeAppView>('/api/connectors/' + app.kind + '/disconnect', {}));
    reload();
  });
  const error = view.status === 'failed' ? ({
    kaggle_auth_required: 'Kaggle 未确认登录，请检查 API Token 或重新授权。',
    kaggle_verify_failed: '暂时无法确认 Kaggle 账号，请稍后重试。',
    kaggle_rate_limited: 'Kaggle 请求过于频繁，请稍后重试。',
    kaggle_mcp_unavailable: '无法读取 Kaggle 工具，请检查网络后重试。',
    office_oauth_unavailable: '无法发起授权，请检查网络和本机回调地址。',
    office_oauth_denied: '已取消授权。', office_oauth_expired: '授权链接已过期，请重新连接。',
  }[view.code] ?? view.code) : undefined;
  return <div className="settings-form">
    {isKaggle && <KaggleSettings key={app.kind + '/' + access?.method}
      access={access} connected={app.status === 'connected'}
      pending={polling} clearError={() => { setView(app); setProblem(undefined); }}
      network={network} enableNetwork={enableNetwork} start={start} disconnect={disconnect} busy={action.busy}
      verify={async () => { try { await command(path + '/verify', {}); } finally { reload(); } }} />}
    {(!isKaggle || polling) && <>
    <p role="status">{labelFor(view.status)}{'toolCount' in view ? ' · ' + view.toolCount + ' 个工具' : ''}</p>
    <div className="settings-form-footer">
      {view.status === 'authorize' && <a className="settings-button" href={view.url} target="_blank" rel="noopener noreferrer">
        在 {app.label} 确认授权
      </a>}
      {isKaggle && polling && <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
        setView(await command<OfficeAppView>(path + '/cancel', {}));
        setPolling(false);
        reload();
      })}>取消连接</SettingsButton>}
      {!polling && <SettingsButton disabled={action.busy} onClick={() => start({})}>{app.status === 'connected' ? '重新授权' : '连接 ' + app.label}</SettingsButton>}
      {!polling && (app.status === 'connected' || app.status === 'auth_required') && <SettingsButton disabled={action.busy}
        onClick={disconnect}>
        断开连接
      </SettingsButton>}
    </div></>}
    <SettingsNotice error={action.error ?? problem ?? error} />
  </div>;
}

function SourceEditor({ item, source, config, revision, reload }: {
  item: ConfiguredSource; source?: LiveConfiguration['sources'][number]; config: ConfigurationResource; revision: number; reload: () => void;
}) {
  const [name, setName] = useState(item.label);
  const [actors, setActors] = useState(source?.allowedActors.join(', ') ?? '');
  const [scope, setScope] = useState(source?.listenScopes?.join(', ') ?? '');
  const [diagnostic, setDiagnostic] = useState<string>();
  const action = useSettingsAction();
  const refresh = () => { reload(); config.reload(); };
  const operation = (path: string, values: object) => command('/api/connectors/' + path, {
    revision, sourceId: item.id, requestId: crypto.randomUUID(), ...values,
  });
  return <div className="settings-form">
    <div className="settings-form-footer">
      <SettingsButton disabled={action.busy || !item.enabled} onClick={() => void action.run(async () => {
        const value = await command<{ status: string; code: string }>('/api/connectors/probe',
          { sourceId: item.id, revision, requestId: crypto.randomUUID(), level: 'reachable' });
        setDiagnostic(value.status === 'passed' ? '服务可达' : value.status === 'unsupported' ? '该连接器不提供可达性测试' : value.code);
      }, refresh)}>测试连接</SettingsButton>
      <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
        await operation('control', { enabled: !item.enabled });
        refresh();
      }, refresh)}>{item.enabled ? '停用' : '启用'}</SettingsButton>
    </div>
    {diagnostic && <p role="status">{diagnostic}</p>}
    {source && <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      const current = config.value?.current;
      if (!current || !name.trim()) return;
      const listenScopes = list(scope);
      void action.run(async () => {
        await saveConfiguration(current.revision, { sources: current.config.sources.map(entry =>
          entry.id === item.id ? { ...entry, label: name.trim(), allowedActors: list(actors),
            listenScopes: listenScopes.length ? listenScopes : undefined } : entry) });
        refresh();
      }, refresh);
    }}>
      <SettingsField label="连接名称"><SettingsInput label="连接器名称" value={name} onChange={setName} maxLength={100} /></SettingsField>
      <SettingsField label="允许触发的身份"><SettingsInput label="连接器授权身份" placeholder="用逗号分隔身份 ID" value={actors} onChange={setActors} /></SettingsField>
      <SettingsField label="监听范围"><SettingsInput label="连接器监听范围" placeholder="留空时沿用连接授权范围" value={scope} onChange={setScope} /></SettingsField>
      <div className="settings-form-footer">
        <SettingsButton type="submit" disabled={action.busy || !name.trim()}>保存连接配置</SettingsButton>
      </div>
    </form>}
    {item.resourceAccessControls && source && (['history', 'files'] as const).map(capability =>
      <SettingsRow key={capability} title={capability === 'history' ? '允许读取历史' : '允许读取文件'}>
        <SettingsSwitch label={capability === 'history' ? '允许读取历史' : '允许读取文件'}
          checked={source.resourceAccess?.[capability] !== false} disabled={action.busy} onChange={enabled => void action.run(async () => {
            await operation('resource-access', { capability, enabled, intent: 'update_resource_access' });
            refresh();
          }, refresh)} />
      </SettingsRow>)}
    <SettingsNotice error={action.error} />
  </div>;
}

function NewConnector({ inventory, reload }: { inventory: Inventories; reload: () => void }) {
  const available = inventory.definitions.filter(item => item.setup?.fields.length);
  const [kind, setKind] = useState(available[0]?.kind ?? '');
  const definition = available.find(entry => entry.kind === kind);
  const [name, setName] = useState('');
  const [actors, setActors] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const action = useSettingsAction();
  const valid = !!definition?.setup?.fields.every(field => !field.required || fields[field.name]?.trim());
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (!definition || !valid) return;
    const entries = definition.setup!.fields.filter(field => fields[field.name]?.trim());
    void action.run(async () => {
      const { id } = await command<{id: string}>('/api/connectors/plan', {
        revision: inventory.revision, kind, label: name.trim() || definition.label, actors: list(actors),
        ...(!actors.trim() ? { intent: 'draft' } : {}),
        fields: Object.fromEntries(entries.filter(field => !field.credential).map(field => [field.name, fields[field.name]])),
        credentials: Object.fromEntries(entries.filter(field => field.credential).map(field => [field.name, fields[field.name]])),
      });
      await command('/onboarding/apply', { id });
      setFields({});
      reload();
    }, reload);
  }}>
    <SettingsField label="连接器类型">
      <SettingsSelect ariaLabel="连接器类型" options={available.map(item => ({ value: item.kind, label: item.label }))}
        value={kind} disabled={action.busy} onChange={next => { setKind(next); setFields({}); setName(''); }} />
    </SettingsField>
    <SettingsField label="连接名称"><SettingsInput label="新连接器名称" value={name} onChange={setName} placeholder={definition?.label} /></SettingsField>
    <SettingsField label="授权身份"><SettingsInput label="新连接授权身份" value={actors} onChange={setActors} placeholder="用逗号分隔身份 ID" /></SettingsField>
    {definition?.setup?.fields.map(field =>
      <SettingsField label={field.label ?? field.name} key={field.name}>
        <SettingsInput label={field.label ?? field.name} type={field.credential ? 'password' : 'text'} value={fields[field.name] ?? ''}
          onChange={value => setFields(previous => ({ ...previous, [field.name]: value }))} />
      </SettingsField>)}
    <div className="settings-form-footer"><SettingsButton type="submit" variant="primary" disabled={action.busy || !valid}>保存连接</SettingsButton></div>
    <SettingsNotice error={action.error} />
  </form>;
}
