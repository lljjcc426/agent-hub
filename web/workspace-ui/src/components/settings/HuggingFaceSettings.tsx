import { useEffect, useRef, useState } from 'react';
import { Activity, ExternalLink } from 'lucide-react';
import { SettingsButton, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSegments, SettingsSwitch } from './SettingsControls';
import { useSettingsAction } from './settings-data';

const methods = [['public', '公开访问'], ['oauth', '账号登录'], ['token', 'Access Token']] as const;
export interface HuggingFaceAccess {
  method: typeof methods[number][0];
  profile: 'ptc' | 'personal';
  tools: { name: string; label?: string; readOnly: boolean }[];
}

export function HuggingFaceSettings({ access, connected, network, enableNetwork, busy, pending, clearError, start, verify, disconnect }: {
  access?: HuggingFaceAccess; connected: boolean; network?: boolean; busy: boolean;
  pending: boolean; clearError: () => void;
  start: (data: object) => void; disconnect: () => void;
  enableNetwork: () => Promise<void>; verify: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<HuggingFaceAccess['method']>(access?.method ?? 'public');
  const [profile, setProfile] = useState<HuggingFaceAccess['profile']>(access?.profile ?? 'ptc');
  const [token, setToken] = useState('');
  const [write, setWrite] = useState(false);
  const [jobs, setJobs] = useState(false);
  const [verified, setVerified] = useState(false);
  const action = useSettingsAction();
  const disabled = busy || action.busy;
  const form = !connected || editing;
  const reads = access?.tools.filter(tool => tool.readOnly).length ?? 0;
  const footer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (connected) setEditing(false); }, [access, connected]);
  useEffect(() => { footer.current?.scrollIntoView({ block: 'nearest' }); }, [form, method, network, pending]);
  // Keep the chosen method, tool source and scopes while the parent polls for authorization.
  if (pending) return null;
  const select = (next: HuggingFaceAccess['method']) => { clearError(); setToken(''); setMethod(next); };
  return <>
    {network === false && <SettingsRow title="需要任务联网" description="开启后，工作区内获准的任务均可联网。">
      <SettingsButton disabled={disabled} onClick={() => void action.run(enableNetwork)}>开启任务联网</SettingsButton>
    </SettingsRow>}
    {access && !form && <>
      <SettingsRow title={methods.find(([key]) => key === access.method)![1] + ' · ' + (access.profile === 'ptc' ? 'Hub 工具' : '个人工具')}
        description={reads + ' 个只读工具，' + (access.tools.length - reads) + ' 个工具按操作权限执行'}>
        <SettingsButton disabled={disabled || !network} icon={<Activity size={14} />} onClick={() => void action.run(async () => {
          setVerified(false);
          await verify();
          setVerified(true);
        })}>{action.busy ? '检查中…' : '测试并刷新'}</SettingsButton>
      </SettingsRow>
      {verified && <span className="settings-row-description" role="status">已连通，工具列表已更新。</span>}
      <details className="hf-catalog" onToggle={event => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' });
      }}>
        <summary>查看全部 {access.tools.length} 个工具</summary>
        <div>{access.tools.map(({ name, label, readOnly }) => <div key={name}>
          <div>{label} <code>{name}</code></div><span>{readOnly ? '只读' : '按操作权限执行'}</span>
        </div>)}</div>
      </details>
      <div className="settings-row-description">{access.profile === 'ptc'
        ? '在对话中试试「用 Hugging Face 找 3 个适合中文检索的嵌入模型，对比许可和下载量」。'
        : '更改 Hugging Face 的工具和 Spaces 选择后，点击「测试并刷新」同步。'}</div>
    </>}
    {form && network !== false && <>
      <SettingsSegments label="Hugging Face 连接方式" choices={methods} value={method} onChange={select} disabled={disabled} />
      {method === 'public' ? <div className="settings-row-description">免登录搜索公开模型、数据集、论文和文档，查看仓库文件，发现并调用开放的 Space。</div> : <>
        {method === 'token' && <SettingsField label="Hugging Face 访问令牌">
          <SettingsInput type="password" label="Hugging Face 访问令牌" placeholder="hf_…" value={token}
            onChange={value => { if (!token) clearError(); setToken(value); }} autoComplete="new-password" />
          <a className="settings-row-description" href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer">管理访问令牌 <ExternalLink size={11} /></a>
        </SettingsField>}
        <SettingsRow title="工具来源" description={profile === 'ptc' ? '使用官方分项工具，按账号权限开放。' :
          <a href="https://huggingface.co/settings/mcp" target="_blank" rel="noopener noreferrer">在 Hugging Face 选择工具与 Spaces <ExternalLink size={11} /></a>}>
          <SettingsSegments label="工具来源" choices={[['ptc','Hub 工具'], ['personal','个人配置']]} value={profile} onChange={setProfile} />
        </SettingsRow>
        {method === 'oauth' && <>
          <SettingsRow title="仓库写入" description="默认请求读取权限。开启后可申请创建、修改仓库。">
            <SettingsSwitch label="申请仓库写入权限" checked={write} onChange={setWrite} />
          </SettingsRow>
          <SettingsRow title="Jobs 与沙箱" description="申请使用云端算力，运行任务可能产生费用。">
            <SettingsSwitch label="申请 Jobs 与沙箱权限" checked={jobs} onChange={setJobs} />
          </SettingsRow>
        </>}
      </>}
      <div className="settings-row-description">连接后可在普通对话和个人团队任务中使用。调用社区 Space 会将参数发送给该服务，写入和执行遵循当前审批设置。</div>
    </>}
    <div ref={footer} className="settings-form-footer hf-footer">
      {form && network !== false && <SettingsButton variant="primary" disabled={!network || disabled || method === 'token' && !token.trim().startsWith('hf_')} onClick={() => {
        start(method === 'public' ? { method } : method === 'token' ? { method, profile, token: token.trim() } : { method, profile, write, jobs });
        setToken('');
      }}>{method === 'public' ? '连接公开工具' : method === 'token' ? '验证并连接' : '登录 Hugging Face'}</SettingsButton>}
      {connected && network && <SettingsButton disabled={disabled} onClick={() => {
        clearError();
        setEditing(!editing);
        setToken('');
        setVerified(false);
      }}>
        {editing ? '取消' : '更换连接方式'}
      </SettingsButton>}
      {access && !editing && <SettingsButton disabled={disabled} onClick={disconnect}>断开连接</SettingsButton>}
    </div>
    <SettingsNotice error={action.error} />
  </>;
}
