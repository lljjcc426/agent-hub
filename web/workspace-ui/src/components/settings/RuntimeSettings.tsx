import { DesktopAccessSettings } from './DesktopAccessSettings';
import { useUiText } from '../../live/interfaceText';
import { motion, useReducedMotion } from 'framer-motion';
import { Check, Download, LockKeyhole, Plus } from 'lucide-react';
import { useState } from 'react';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { command } from '../../live/api';
import { ROPPO_SPRING_GLIDE, RollingStepper, TagTokenInput } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSegments, SettingsSelect, SettingsSwitch } from './SettingsControls';
import { type DeliverySettings, type MemoryView, type WorkSettings, saveConfiguration, useConfiguration, useSettingsAction, useSettingsResource } from './settings-data';

const approvalOptions = [
  { value: 'ask', label: '请求批准', description: '写入文件、执行命令等敏感操作前先请求批准' },
  { value: 'full', label: '无需审批', description: '新任务在已有权限内连续执行，适合可信环境' },
] as const;

export function SafetySettings() {
  const t = useUiText();
  const workspace = useWorkspaceData();
  const config = useConfiguration();
  const action = useSettingsAction();
  const reduced = useReducedMotion();
  const current = config.value?.current;
  const saveWork = (changes: Partial<WorkSettings>, patch: object = {}) => {
    if (!current) return;
    void action.run(async () => {
      await saveConfiguration(current.revision, { ...patch, work: { ...current.config.work, ...changes } });
      config.reload();
    }, config.reload);
  };
  const work = current?.config.work;
  return (
    <>
      <SettingsSection title="默认审批策略（与对话输入框审批胶囊实时同步）">
        <div className="settings-approval" role="group" aria-label="审批策略">
          {approvalOptions.map(({ value, label, description }) => {
            const active = workspace?.approvalMode === value;
            return <motion.button key={value} type="button" aria-pressed={active} disabled={!workspace || action.busy}
              whileTap={reduced ? undefined : { scale: 0.985 }} transition={ROPPO_SPRING_GLIDE}
              onClick={() => { if (workspace && !active) void action.run(() => workspace.changeApproval(value)); }}>
              <span><strong>{t(label)}</strong><small>{description}</small></span>
              <span className="settings-radio" aria-hidden="true" />
            </motion.button>;
          })}
        </div>
      </SettingsSection>
      <DesktopAccessSettings />
      <SettingsSection title="沙盒隔离与执行限额">
        <SettingsNotice error={config.error} reload={config.reload} loading={!work} />
        {work && <>
          <SettingsRow title="工作区沙盒隔离" description="选择新任务使用的宿主沙盒驱动">
            <SettingsSelect ariaLabel="沙盒驱动" value={work.sandboxDriver} disabled={action.busy}
              options={[{ value: 'codex', label: 'Codex' }, { value: 'seatbelt', label: 'Seatbelt' },
                { value: 'bubblewrap', label: 'Bubblewrap' }, { value: 'disabled', label: '停用' }]}
              onChange={value => saveWork({ sandboxDriver: value as WorkSettings['sandboxDriver'] })} />
          </SettingsRow>
          <SettingsRow title="允许沙盒访问外网" description="控制受沙盒约束的命令能否连接外网">
            <SettingsSwitch label="允许任务联网" checked={work.network} disabled={action.busy}
              onChange={network => saveWork({ network })} />
          </SettingsRow>
          <SettingsRow title="并行子代理上限" description="单次任务允许同时运行的最大子代理数量">
            <fieldset disabled={action.busy}><RollingStepper min={1} max={8} value={work.maxAgents} suffix=" 个"
              onChange={maxAgents => saveWork({ maxAgents })} /></fieldset>
          </SettingsRow>
          <SettingsRow title="子代理层级上限" description="限制任务可继续向下委派的层数">
            <fieldset disabled={action.busy}><RollingStepper min={1} max={16} suffix=" 层"
              value={Math.min(work.maxDepth, current.config.execution.direct?.assistantMaxDepth ?? 3)}
              onChange={maxDepth => saveWork({ maxDepth }, { execution: { ...current.config.execution,
                direct: { ...current.config.execution.direct, assistantMaxDepth: maxDepth } } })} /></fieldset>
          </SettingsRow>
          <SettingsRow title="单次对话超时" description="从下一轮普通对话开始生效">
            <TimeLimit value={current.config.directTurnTimeoutMs ?? current.config.turnTimeoutMs} label="单次对话超时" disabled={action.busy}
              save={directTurnTimeoutMs => saveWork({}, {directTurnTimeoutMs})} />
          </SettingsRow>
          <SettingsRow title="子助手无进展超时" description="只读子助手持续没有进展时停止等待。有新进展会重新计时。">
            <TimeLimit value={current.config.execution.direct?.assistantIdleTimeoutMs ?? 600000} label="子助手无进展超时" idle disabled={action.busy}
              save={assistantIdleTimeoutMs => saveWork({}, { execution: { ...current.config.execution,
                direct: { ...current.config.execution.direct, assistantIdleTimeoutMs } } })} />
          </SettingsRow>
          <SettingsRow title="后台任务时限" description="独立后台作业的最长运行时间。实验另有时间预算时，先达到的限制生效。">
            <TimeLimit value={work.backgroundTimeoutMs} label="后台任务时限" background disabled={action.busy}
              save={backgroundTimeoutMs => saveWork({backgroundTimeoutMs})} />
          </SettingsRow>
        <SettingsRow title="自动恢复" description="允许宿主恢复中断的任务">
          <SettingsSwitch label="自动恢复" checked={work.autoRecover} disabled={action.busy}
            onChange={autoRecover => saveWork({ autoRecover })} />
        </SettingsRow>
        </>}
      </SettingsSection>
      <SettingsNotice error={action.error} />
    </>
  );
}

function TimeLimit({ value, label, save, disabled, background, idle }: {
  value: number; label: string; save: (ms: number) => void; disabled: boolean; background?: boolean; idle?: boolean;
}) {
  const choices = [...new Set([value, ...(background || idle ? [] : [0]), 300000, 600000, 1200000, 1800000, 3600000, 7200000,
    ...(idle ? [] : [14400000]), ...(background ? [28800000, 43200000, 86400000] : [])])].sort((a,b) => a-b);
  return <SettingsSelect ariaLabel={label} value={String(value)} disabled={disabled}
    options={choices.map(ms => ({value: String(ms), label: ms === 0 ? '不限时'
      : ms % 3600000 === 0 ? ms / 3600000 + ' 小时' : ms % 60000 === 0 ? ms / 60000 + ' 分钟' : ms / 1000 + ' 秒'}))}
    onChange={next => save(Number(next))} />;
}

export function GitSettings() {
  const config = useConfiguration();
  const action = useSettingsAction();
  const current = config.value?.current;
  const delivery = current?.config.delivery;
  const save = (patch: Partial<DeliverySettings>) => {
    if (!current || !delivery) return;
    void action.run(async () => {
      await saveConfiguration(current.revision, { delivery: { ...delivery, ...patch } });
      config.reload();
    }, config.reload);
  };
  return (
    <>
      <SettingsSection title="分支与工作树隔离">
        {delivery && <BranchPreferences key={current.revision} delivery={delivery} saving={action.busy} save={save} />}
      </SettingsSection>
      <SettingsSection title="提交规范与作者身份">
        <SettingsNotice error={config.error} reload={config.reload} loading={!delivery} />
        {delivery && <>
          <SettingsRow title="允许助理创建交付提交与 PR" description="由交付 Worker 提交并推送授权范围内的改动">
            <SettingsSwitch label="允许 Worker 发布" checked={delivery.workerPublish} disabled={action.busy}
              onChange={workerPublish => save({ workerPublish })} />
          </SettingsRow>
          <SettingsRow title="Commit 消息风格" description="控制交付 Worker 自动生成的提交标题格式">
            <SettingsSegments label="Commit 消息风格" value={delivery.commitStyle ?? 'plain'}
              choices={[[ 'conventional', 'Conventional'], ['chinese', '简洁中文'], ['plain', '自由描述']]}
              disabled={action.busy} onChange={commitStyle => save({commitStyle})} />
          </SettingsRow>
          <SettingsRow title="发布授权">
            <SettingsSegments label="发布授权" value={delivery.authorization} choices={[[ 'per-head', '逐提交'], ['policy', '按策略']]}
              disabled={action.busy || !delivery.workerPublish} onChange={authorization => save({ authorization })} />
          </SettingsRow>
          <SettingsDisclosure title="提交身份" description={delivery.commitName || delivery.commitEmail
            ? [delivery.commitName ?? 'Git 用户名', delivery.commitEmail ?? 'Git 邮箱'].join(' · ') : '跟随 Git 配置'}>
            <CommitIdentity key={current.revision} delivery={delivery} save={save} saving={action.busy} />
          </SettingsDisclosure>
        </>}
      </SettingsSection>
      {delivery && <SettingsSection title="PR 合并">
        <SettingsRow title="自动合并" description="满足宿主审核和检查条件后合并">
          <SettingsSwitch label="自动合并" checked={delivery.autoMerge} disabled={action.busy}
            onChange={autoMerge => save({ autoMerge })} />
        </SettingsRow>
        <SettingsRow title="合并方式">
          <SettingsSegments label="合并方式" value={delivery.method}
            choices={[[ 'squash', 'Squash'], ['merge', 'Merge'], ['rebase', 'Rebase']]}
            disabled={action.busy || !delivery.autoMerge} onChange={method => save({ method })} />
        </SettingsRow>
        <SettingsRow title="要求检查通过">
          <SettingsSwitch label="要求检查通过" checked={delivery.requireChecks} disabled={action.busy || !delivery.autoMerge}
            onChange={requireChecks => save({ requireChecks })} />
        </SettingsRow>
        {delivery.autoMerge && <SettingsDisclosure title="必需审核者与变更行数">
          <MergeLimits delivery={delivery} save={save} saving={action.busy} />
        </SettingsDisclosure>}
      </SettingsSection>}
      <SettingsNotice error={action.error} />
    </>
  );
}
function BranchPreferences({ delivery, saving, save }: DeliveryFormProps) {
  const current = delivery.branchPrefix ?? 'roppo/';
  const [prefix, edit] = useState(current);
  const branches = delivery.protectedBranches ?? [];
  const [rules, setRules] = useState(branches);
  const valid = /^[a-z][a-z0-9_-]{0,31}\/$/.test(prefix);
  return <>
    <div className="settings-prefix">
      <SettingsRow title="默认分支前缀" description={<>新建交付任务分支时自动拼接，示例　<code>{prefix}a83fc1</code></>}>
        <form className="settings-inline-form" onSubmit={event => { event.preventDefault(); if (valid) save({branchPrefix: prefix}); }}>
          <SettingsInput label="默认分支前缀" maxLength={33} value={prefix} onChange={edit} disabled={saving} />
          {prefix !== current && <SettingsButton type="submit" disabled={!valid || saving}>保存</SettingsButton>}
        </form>
      </SettingsRow>
      <div className="settings-chips"><span>快捷预设</span>
        {['roppo/', 'feat/', 'fix/', 'chore/'].map(value =>
          <button type="button" key={value} aria-pressed={current === value} disabled={saving} onClick={() => {
            edit(value);
            if (current !== value) save({ branchPrefix: value });
          }}>{value}</button>)}
      </div>
      {!valid && <SettingsNotice error="使用小写字母开头，后续可用数字、下划线或短横线，并以 / 结尾。" />}
    </div>
    <SettingsRow title="并行任务使用独立 Git Worktree" description="Git 会话与编程子 Agent 使用独立工作树，防止修改互相覆盖">
      <span className="settings-value"><LockKeyhole size={12} /> 始终开启</span>
    </SettingsRow>
    <div className="settings-prefix">
      <SettingsRow title="保护受限分支（禁止直接 Push）" description="交付工具只可推送自己的任务分支，以下额外禁止的分支支持目录通配符">
        {JSON.stringify(branches) !== JSON.stringify(rules) && <SettingsButton onClick={() => save({ protectedBranches: rules })} disabled={saving}>保存</SettingsButton>}
      </SettingsRow>
      <TagTokenInput tags={rules} onChange={setRules} placeholder="输入分支名或 release/*，回车添加" />
    </div>
  </>;
}

function CommitIdentity({ delivery, save, saving }: DeliveryFormProps) {
  const [name, setName] = useState(delivery.commitName ?? '');
  const [email, setEmail] = useState(delivery.commitEmail ?? '');
  const commitName = name.trim() || undefined;
  const commitEmail = email.trim() || undefined;
  const unchanged = commitName === delivery.commitName && commitEmail === delivery.commitEmail;
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    save({ commitName, commitEmail });
  }}>
    <SettingsField label="作者名称"><SettingsInput label="作者名称" placeholder="跟随 Git 配置" value={name} onChange={setName} /></SettingsField>
    <SettingsField label="提交邮箱"><SettingsInput label="提交邮箱" placeholder="跟随 Git 配置" value={email} onChange={setEmail} /></SettingsField>
    <div className="settings-form-footer">
      {(delivery.commitName || delivery.commitEmail) && <SettingsButton type="button" disabled={saving}
        onClick={() => save({ commitName: undefined, commitEmail: undefined })}>恢复默认</SettingsButton>}
      <SettingsButton type="submit" disabled={saving || unchanged || (!!commitEmail && !commitEmail.includes('@'))}>保存提交身份</SettingsButton>
    </div>
  </form>;
}
interface DeliveryFormProps { delivery: DeliverySettings; save: (patch: Partial<DeliverySettings>) => void; saving: boolean }
function MergeLimits({ delivery, save, saving }: DeliveryFormProps) {
  const [reviewers, setReviewers] = useState(delivery.requiredReviewers.join(', '));
  const [lines, setLines] = useState(String(delivery.maxChangedLines));
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    save({ requiredReviewers: reviewers.split(/[，,\s]+/).filter(Boolean), maxChangedLines: +lines });
  }}>
    <SettingsField label="必需审核者"><SettingsInput label="必需审核者" placeholder="输入逗号分隔的账号" value={reviewers} onChange={setReviewers} /></SettingsField>
    <SettingsField label="最大变更行数"><SettingsInput label="最大变更行数" value={lines} onChange={setLines} /></SettingsField>
    <div className="settings-form-footer"><SettingsButton type="submit" disabled={saving || !/^\d+$/.test(lines) || +lines < 1}>保存合并条件</SettingsButton></div>
  </form>;
}

export function MemorySettings() {
  const workspace = useWorkspaceData();
  const memory = useSettingsResource<MemoryView>('/api/chat/memory');
  const config = useConfiguration();
  const action = useSettingsAction();
  const ruleAction = useSettingsAction();
  const [adding, setAdding] = useState(false);
  const [contextId, selectContext] = useState('');
  const view = memory.value;
  const context = view?.contexts.find(entry => entry.id === contextId)
    ?? view?.contexts.find(entry => entry.conversationId === workspace?.selected) ?? view?.contexts[0];
  const exportMarkdown = () => void action.run(async () => {
    if (!context) return;
    const result = await command<{file: string; text: string}>('/api/chat/memory', { action: 'export', entryId: context.id, file: 'MEMORY.md' });
    const url = URL.createObjectURL(new Blob([result.text], { type: 'text/markdown' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = result.file;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  });
  const initial = view?.initialLearning;
  const editable = context ? context.enabled && context.policy.enabled : initial?.editable && initial.available;
  const enabled = context ? context.enabled && context.policy.writeMode !== 'explicit_only' : initial?.enabled;
  const change = (next: boolean) => {
    if (!editable || !view) return;
    void action.run(async () => {
      await command('/api/chat/memory', context
        ? { entryId: context.id, action: 'learning', enabled: next, revision: context.revision }
        : { action: 'initial-learning', enabled: next, revision: view.initialLearning.revision });
      memory.reload();
    }, memory.reload);
  };
  const current = config.value?.current;
  return (
    <>
      <SettingsSection title="长期记忆与偏好" actions={<>
        <SettingsButton icon={<Download size={13} />} variant="ghost" disabled={!context || action.busy} onClick={exportMarkdown}>导出 Markdown</SettingsButton>
        <SettingsButton icon={<Plus size={13} />} variant="secondary" disabled={!context?.enabled || action.busy}
          aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? '取消' : '新增记忆'}</SettingsButton>
      </>}>
        <SettingsNotice error={memory.error} reload={memory.reload} loading={!view} />
        {view && <>
          {context && <SettingsRow title="记忆所属会话">
            <SettingsSelect ariaLabel="记忆所属会话" value={context.id} onChange={id => { setAdding(false); selectContext(id); }}
              options={view.contexts.map(entry => ({ value: entry.id, label: entry.label }))} disabled={action.busy} />
          </SettingsRow>}
          <SettingsRow title="自动记录偏好与经验"
            description={context ? '当前会话的学习设置' : initial?.editable ? '首次对话前的学习设置' : '发起对话后可管理学习设置'}>
            <SettingsSwitch label="自动记录偏好与经验" checked={enabled === true} disabled={action.busy || !editable} onChange={change} />
          </SettingsRow>
          {context?.enabled && adding && <div className="settings-drawer">
            <MemoryEditor key={context.id} label="记忆内容" busy={action.busy} save={text => void action.run(async () => {
              await command('/api/chat/memory', {entryId: context.id, action: 'import', file: 'MEMORY.md', text, operationId: crypto.randomUUID()});
              setAdding(false);
              memory.reload();
            }, memory.reload)} />
          </div>}
          {context ? <MemoryEntries key={context.id} context={context} reload={memory.reload} />
            : <SettingsRow title="暂无可管理的会话记忆" description="开始对话后可以新增、编辑和导出记忆" />}
        </>}
        <SettingsNotice error={action.error} />
      </SettingsSection>
      <SettingsSection title="全局行为规则（System Instructions）" hint="应用于任务协调与执行">
        <SettingsNotice error={config.error} reload={config.reload} loading={!current} />
        {current && <div className="settings-pad">
          <RuleEditor key={current.revision} rules={current.config.prompts.shared} saving={ruleAction.busy} save={shared =>
            void ruleAction.run(async () => {
              await saveConfiguration(current.revision, { prompts: { ...current.config.prompts, shared } });
              config.reload();
            }, config.reload)} />
        </div>}
        <SettingsNotice error={ruleAction.error} />
      </SettingsSection>
    </>
  );
}
function RuleEditor({ rules, save, saving }: { rules: string; save: (text: string) => void; saving: boolean }) {
  const [text, setText] = useState(rules);
  return <form className="settings-form" onSubmit={event => { event.preventDefault(); save(text); }}>
    <textarea aria-label="共享行为规则" rows={5} value={text} onChange={event => setText(event.target.value)} />
    <div className="settings-compact-row">
      <div className="settings-chips">
        {[
          ['极简结论', '开头直接给出结论，再简要列出依据。'],
          ['改后必测', '修改代码后运行相关测试，说明验证结果与遗漏。'],
          ['边界确认', '需求或授权边界不清楚时先向用户确认。'],
        ].map(([name, body]) => <button key={name} type="button" disabled={text.includes(body)}
          onClick={() => setText(value => [value.trimEnd(), body].filter(Boolean).join('\n'))}>＋ {name}</button>)}
      </div>
      <SettingsButton type="submit" variant="primary" icon={<Check size={13} />} disabled={saving || text === rules}>保存规则</SettingsButton>
    </div>
  </form>;
}
function MemoryEntries({ context, reload }: { context: MemoryView['contexts'][number]; reload: () => void }) {
  const action = useSettingsAction();
  const mutate = (data: object) => void action.run(async () => {
    await command('/api/chat/memory', { ...data, entryId: context.id });
    reload();
  }, reload);
  const [category, setCategory] = useState('all');
  const [remove, confirm] = useState('');
  const items = context.items.filter(item => item.state === 'active' || item.state === 'candidate');
  const group = (item: typeof items[number]) => item.kind === 'preference' || item.kind === 'profile'
    ? '偏好' : item.origin === 'experience' ? '工作流' : '事实';
  return <>
    <div className="settings-compact-row">
      <SettingsSegments label="记忆类型" value={category} onChange={setCategory}
        choices={[[ 'all', '全部'], ['偏好','偏好'], ['工作流','工作流'], ['事实','事实']]} />
      <span className="settings-value">{items.filter(item => item.state === 'active').length} 条生效中</span>
    </div>
    {items.filter(item => category === 'all' || group(item) === category).map(item =>
      <SettingsDisclosure key={item.id + item.revision} title={group(item) + (item.state === 'candidate' ? ' · 待确认' : '')}
        description={item.content} additionalAction={<SettingsButton variant="ghost" disabled={action.busy} onClick={() => {
          if (remove !== item.id) { confirm(item.id); return; }
          mutate({ action: item.state === 'active' ? 'forget' : 'dismiss', id: item.id, revision: item.revision });
          confirm('');
        }}>{remove === item.id ? '确认移除' : item.state === 'active' ? '遗忘' : '忽略'}</SettingsButton>}>
        <MemoryEditor label="记忆内容" content={item.content} busy={action.busy} save={content => mutate({
          action: 'edit', id: item.id, revision: item.revision, content,
        })} />
      </SettingsDisclosure>)}
    <SettingsNotice error={action.error} />
  </>;
}
function MemoryEditor({ label, content = '', save, busy }: { label: string; content?: string; save: (text: string) => void; busy: boolean }) {
  const [draft, setDraft] = useState(content);
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (draft.trim()) save(draft.trim());
  }}>
    <textarea aria-label={label} rows={3} maxLength={16000} value={draft} onChange={event => setDraft(event.target.value)} />
    <div className="settings-form-footer"><SettingsButton type="submit" disabled={busy || !draft.trim() || draft.trim() === content}>保存记忆</SettingsButton></div>
  </form>;
}
