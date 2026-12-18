import { useEffect, useRef, useState } from 'react';
import { Activity, ExternalLink } from 'lucide-react';
import { SettingsButton, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSegments } from './SettingsControls';
import { useSettingsAction } from './settings-data';

export interface KaggleAccess {
  method: 'public' | 'oauth' | 'token';
  tools: { name: string; label: string; readOnly: boolean }[];
}

export function KaggleSettings({ access, connected, network, enableNetwork, busy, pending, clearError, start, verify, disconnect }: {
  access?: KaggleAccess; connected: boolean; network?: boolean; busy: boolean;
  pending: boolean; clearError: () => void;
  start: (data: object) => void; disconnect: () => void;
  enableNetwork: () => Promise<void>; verify: () => Promise<void>;
}) {
  const prefix = 'KGAT';
  const methods = [['public', '公开访问'], ['oauth', '账号登录'], ['token', 'API Token']] as const;
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<KaggleAccess['method']>(access?.method ?? 'public');
  const [token, setToken] = useState('');
  const [verified, setVerified] = useState(false);
  const [query, setQuery] = useState('');
  const action = useSettingsAction();
  const disabled = busy || action.busy;
  const form = !connected || editing;
  const reads = access?.tools.filter(tool => tool.readOnly).length ?? 0;
  const filtered = access?.tools.filter(tool => (tool.name + ' ' + tool.label).toLowerCase().includes(query.trim().toLowerCase()));
  const footer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (connected) setEditing(false); }, [access, connected]);
  useEffect(() => { footer.current?.scrollIntoView({ block: 'nearest' }); }, [form, method, network, pending]);
  if (pending) return null;
  const select = (next: KaggleAccess['method']) => { clearError(); setToken(''); setMethod(next); };
  const connect = () => {
    start({ method, ...(method === 'token' && { token: token.trim() }) });
    setToken('');
  };
  const invalidToken = method === 'token' && (!token.trim().startsWith(prefix) || token.trim().length <= prefix.length);
  return <>
    {network === false && <SettingsRow title="需要任务联网" description="开启后，工作区内获准的任务均可联网。">
      <SettingsButton disabled={disabled} onClick={() => void action.run(enableNetwork)}>开启任务联网</SettingsButton>
    </SettingsRow>}
    {access && !form && <>
      <SettingsRow title={methods.find(([key]) => key === access.method)![1]}
        description={reads + ' 个只读工具' + (reads < access.tools.length ? '，' + (access.tools.length - reads) + ' 个工具按操作权限执行' : '')}>
        <SettingsButton disabled={disabled || !network} icon={<Activity size={14} />} onClick={() => void action.run(async () => {
          setVerified(false);
          await verify();
          setVerified(true);
        })}>{action.busy ? '检查中…' : '测试并刷新'}</SettingsButton>
      </SettingsRow>
      {verified && <span className="settings-row-description" role="status">已连通，工具列表已更新。</span>}
      <details className="kaggle-catalog" onToggle={event => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' });
      }}>
        <summary>查看全部 {access.tools.length} 个工具</summary>
        <div>
          <SettingsInput label="Kaggle 工具搜索" value={query} onChange={setQuery} placeholder="按名称或用途搜索" />
          {filtered?.map(({ name, label, readOnly }) => <div className="kaggle-tool" key={name}>
            <div>{label} <code>{name}</code></div><span>{readOnly ? '只读' : '按操作权限执行'}</span>
          </div>)}
          {!filtered?.length && <p role="status">没有匹配的工具</p>}
        </div>
      </details>
      <div className="settings-row-description">试试「在 Kaggle 找到 Iris 数据集，列出它的字段和许可协议」。</div>
    </>}
    {form && network !== false && <>
      <SettingsSegments label="Kaggle 连接方式" choices={methods} value={method} onChange={select} disabled={disabled} />
      {method === 'public' ? <div className="settings-row-description">免登录搜索公开数据集和模型，查看文件、比赛详情与公开 Notebook。排行榜和部分文件需要登录。</div> : <>
        {method === 'token' && <SettingsField label="Kaggle 访问令牌">
          <SettingsInput type="password" label="Kaggle 访问令牌" placeholder={prefix + '…'} value={token}
            onChange={value => { if (!token) clearError(); setToken(value); }} autoComplete="new-password" />
          <a className="settings-row-description" href="https://www.kaggle.com/settings/api"
            target="_blank" rel="noopener noreferrer">生成 Kaggle API Token <ExternalLink size={11} /></a>
          {invalidToken && token && <div className="settings-row-description" role="status">请输入以 {prefix} 开头的完整令牌。</div>}
        </SettingsField>}
        <div className="settings-row-description">
          {method === 'oauth' && 'Kaggle 将请求资源管理权限。'}连接时仅查询算力配额以验证身份。写入、运行和提交遵循当前审批设置，运行 Notebook 可能消耗 GPU 或 TPU 配额。
        </div>
      </>}
    </>}
    <div ref={footer} className="settings-form-footer kaggle-footer">
      {form && network !== false && <SettingsButton variant="primary" disabled={!network || disabled || invalidToken} onClick={connect}>
        {method === 'public' ? '连接公开工具' : method === 'token' ? '验证并连接' : '登录 Kaggle'}
      </SettingsButton>}
      {connected && network && <SettingsButton disabled={disabled} onClick={() => {
        clearError(); setEditing(!editing); setToken(''); setVerified(false); setQuery('');
      }}>{editing ? '取消' : '更换连接方式'}</SettingsButton>}
      {access && !editing && <SettingsButton disabled={disabled} onClick={disconnect}>断开连接</SettingsButton>}
    </div>
    <SettingsNotice error={action.error} />
  </>;
}
