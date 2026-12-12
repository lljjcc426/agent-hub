import { useEffect, useRef, useState } from 'react';
import { useAppearance } from '../../../../shared/appearance-store';
import { changeReminder, useInterfacePreferences, setInterfacePreferences } from '../../live/interfacePreferences';
import { modifierEnterLabel, sendModifier, type SendShortcut } from '../../../../shared/send-shortcut';
import type { ChatPreferences } from '../../live/contracts';
import { command } from '../../live/api';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { RoppoPalette } from '../RoppoPalette';
import { roppoVariantFor, roppoSkinFor } from '../BlobMascot';
import { CopyPillButton, HoldConfirmButton } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSegments, SettingsSwitch } from './SettingsControls';
import { type AccountStatus, type ChatSpaceSettings, savePersonalization, useSettingsAction, useSettingsResource } from './settings-data';

export interface GeneralPreferences {
  sendShortcut: SendShortcut;
  onChangeSendShortcut: (shortcut: SendShortcut) => void;
  autoExpandDiff: boolean;
  onChangeAutoExpandDiff: (enabled: boolean) => void;
}

export function GeneralSettings({ sendShortcut, onChangeSendShortcut, autoExpandDiff, onChangeAutoExpandDiff }: GeneralPreferences) {
  const [appearance, updateAppearance] = useAppearance();
  const space = useSettingsResource<ChatSpaceSettings>('/api/chat/space');
  const action = useSettingsAction();
  const ui = useInterfacePreferences();
  const reminders = useSettingsAction();
  const personalAction = useSettingsAction();
  const workspace = useWorkspaceData();
  const personalization = space.value?.personalization;
  const preferences: ChatPreferences = personalization?.preferences ?? { name: '', purpose: 'general', appearance: 'classic', style: 'warm' };
  const save = (changes: Partial<ChatPreferences>) => {
    if (!personalization) return;
    void personalAction.run(async () => {
      const result = await savePersonalization(personalization.revision, { ...preferences, ...changes });
      workspace?.setPersonalization(result);
      space.reload();
    }, space.reload);
  };
  return (
    <>
      <SettingsSection title="个性化 Roppo">
        <SettingsNotice error={space.error} reload={space.reload} loading={!personalization} />
        {personalization && <>
          <NameField key={preferences.name} title="你的称呼" description="Roppo 在对话与进度汇报中如何称呼你" maxLength={40} allowEmpty
            initial={preferences.name} waiting={personalAction.busy} save={name => save({ name })} />
          <SettingsRow title="默认形象" description="新建助理时默认使用的小 Roppo 外观">
            <RoppoPalette compact variant={roppoVariantFor(preferences.appearance)} disabled={personalAction.busy}
              onChange={variant => save({ appearance: roppoSkinFor(variant) })} />
          </SettingsRow>
          <SettingsRow title="回复风格" description="控制日常回答的详略程度">
            <SettingsSegments label="回复风格" value={preferences.style}
              choices={[[ 'direct', '简洁'], ['warm', '均衡'], ['detailed', '详尽']]} disabled={personalAction.busy}
              onChange={style => save({ style })} />
          </SettingsRow>
        </>}
        <SettingsNotice error={personalAction.error} />
      </SettingsSection>
      <SettingsSection title="外观与语言">
        <SettingsRow title="主题模式">
          <SettingsSegments label="主题" choices={[[ 'system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]}
            value={appearance.mode} onChange={mode => updateAppearance(previous => ({ ...previous, mode }))} />
        </SettingsRow>
        <SettingsRow title="字号密度">
          <SettingsSegments label="字号密度" value={appearance.uiSize < 14 ? 12 : appearance.uiSize > 14 ? 16 : 14}
            choices={[[12, '紧凑'], [14, '标准'], [16, '宽松']]}
            onChange={uiSize => updateAppearance(previous => ({ ...previous, uiSize }))} />
        </SettingsRow>
        <SettingsRow title="界面语言">
          <SettingsSegments label="界面语言" value={ui.language} choices={[[ 'zh', '简体中文'], ['en', 'English']]}
            onChange={language => setInterfacePreferences({ language })} />
        </SettingsRow>
        <SettingsRow title="减少动效" description="减弱界面弹簧过渡与小 Roppo 持续微动">
          <SettingsSwitch label="减少动态效果" checked={appearance.motion === 'on'}
            onChange={enabled => updateAppearance(previous => ({ ...previous, motion: enabled ? 'on' : 'system' }))} />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="对话与输入">
        <SettingsRow title="发送快捷键" description="选择回车直接发送或组合键发送">
          <SettingsSegments label="发送消息快捷键" choices={[[ 'enter', 'Enter'], ['modifier-enter', modifierEnterLabel]]}
            value={sendShortcut} onChange={onChangeSendShortcut} />
        </SettingsRow>
        <SettingsRow title="自动展开文件改动卡片" description="在对话流中直接展示行级 Diff 变更明细">
          <SettingsSwitch label="自动展开 Diff" checked={autoExpandDiff} onChange={onChangeAutoExpandDiff} />
        </SettingsRow>
        <SettingsRow title="执行过程展示" description="控制思考过程与工具调用明细的默认展开方式">
          <SettingsSegments label="执行过程展示" value={ui.detailed ? 'detailed' : 'summary'}
            choices={[[ 'detailed', '详细展开'], ['summary', '仅摘要']]} onChange={value => setInterfacePreferences({ detailed: value === 'detailed' })} />
        </SettingsRow>
        {space.value && <SettingsRow title="任务进度汇报" description="长耗时任务期间的同步频率">
          <SettingsSegments label="过程汇报" choices={[[ 'autonomous', '关键节点同步'], ['completion', '完成后汇报']]}
            value={space.value.progressMode} disabled={action.busy} onChange={progressMode => void action.run(async () => {
              await command('/api/chat/space', { progressMode }, 'PATCH');
              space.reload();
            })} />
        </SettingsRow>}
        <SettingsNotice error={action.error} />
      </SettingsSection>
      <SettingsSection title="桌面通知与提醒">
        {([
          ['completion', '任务完成时桌面通知', '当前对话的任务完成时发送系统横幅提醒'],
          ['approval', '等待审批时立即提醒', '当前对话需要确认终端命令或文件修改时提醒'],
          ['sound', '轻提示音效', '回复完成与审批到达时播放轻微提示音'],
          ['quiet', '夜间勿扰时段（22:00 – 08:00）', '勿扰时段内不弹系统通知、不播放提示音'],
        ] as const).map(([key, title, description]) => <SettingsRow key={key} title={title} description={description}>
          <SettingsSwitch label={title} checked={ui[key]} disabled={reminders.busy}
            onChange={enabled => void reminders.run(() => changeReminder(key, enabled))} />
        </SettingsRow>)}
        <SettingsNotice error={reminders.error} />
      </SettingsSection>
      <div className="settings-card"><SettingsDisclosure title="快捷键总览" description="查看工作区常用键盘快捷键">
        <SettingsRow title="打开设置"><kbd>{sendModifier.label} ,</kbd></SettingsRow>
        <SettingsRow title="关闭设置"><kbd>Esc</kbd></SettingsRow>
        <SettingsRow title="发送消息"><kbd>{sendShortcut === 'enter' ? 'Enter' : modifierEnterLabel}</kbd></SettingsRow>
        <SettingsRow title="消息换行"><kbd>Shift + Enter</kbd></SettingsRow>
      </SettingsDisclosure></div>
    </>
  );
}

export function AccountSettings({ account, onProfileChange, onClearDrafts }: {
  account: ReturnType<typeof useSettingsResource<AccountStatus>>;
  onProfileChange: (displayName: string) => void;
  onClearDrafts: () => void;
}) {
  const user = account.value?.user;
  const workspace = useWorkspaceData();
  const action = useSettingsAction();
  const space = useSettingsResource<ChatSpaceSettings>('/api/chat/space');
  const operation = useRef(crypto.randomUUID());
  const [editProfile, setEditProfile] = useState(false);
  const [cleared, setCleared] = useState(false);
  const reload = space.reload;
  const clearing = space.value?.cleanup?.status === 'processing';
  useEffect(() => {
    if (!clearing) return;
    const timer = window.setTimeout(reload, 750);
    return () => window.clearTimeout(timer);
  }, [clearing, reload, space.value]);

  return (
    <>
      <SettingsSection title="当前账号">
        <SettingsNotice error={account.error} reload={account.reload} loading={!account.value} />
        {user && <>
          <SettingsRow title={user.displayName} description={user.username + ' · 本地工作区已登录'}
            icon={<button type="button" className="settings-avatar" title="管理账号" aria-label="管理账号" aria-expanded={editProfile} onClick={() => setEditProfile(!editProfile)}>{Array.from(user.displayName)[0]}</button>}>
            <SettingsButton disabled={action.busy} onClick={() => void action.run(async () => {
              await command('/account/logout', {});
              location.reload();
            })}>退出登录</SettingsButton>
          </SettingsRow>
          {editProfile && <>
          <NameField key={user.displayName} title="显示名称" description="显示在工作区侧栏和账号信息中" maxLength={60}
            initial={user.displayName} waiting={action.busy} save={displayName => void action.run(async () => {
              await command('/account/profile', { displayName });
              onProfileChange(displayName);
              account.reload();
            })} />
          <SettingsDisclosure title="更改密码"><AccountCredentialForm mode="password" /></SettingsDisclosure>
          <SettingsDisclosure title="重新生成恢复码"><AccountCredentialForm mode="recovery" /></SettingsDisclosure>
          </>}
        </>}
        <SettingsNotice error={action.error} />
      </SettingsSection>
      <SettingsSection title="数据与重置">
        <SettingsRow title="清理本地草稿与界面缓存" description="仅清理未发送草稿与临时面板状态，不影响对话历史">
          <SettingsButton onClick={() => { onClearDrafts(); setCleared(true); }}>清理缓存</SettingsButton>
        </SettingsRow>
        {cleared && <p className="settings-loading" role="status">已清理本地草稿与界面缓存</p>}
        <SettingsRow danger title="清空所有记忆与上下文" description="停止进行中任务，删除对话和学习记忆，保留账号、连接与手动规则。无法撤销。">
            <HoldConfirmButton disabled={action.busy || clearing || !space.value}
              label="长按确认清空" doneLabel="正在提交清理请求" onConfirm={() => void action.run(async () => {
                await command('/api/chat/reset', { operationId: operation.current });
                operation.current = crypto.randomUUID();
                onClearDrafts();
                space.reload();
                await workspace?.reloadWorkspace();
              })} />
        </SettingsRow>
        {space.value?.cleanup && <p className="settings-loading" role="status">
          {space.value.cleanup.error ? '清理失败：' + space.value.cleanup.error : clearing ? '正在清理旧上下文' : '个人记忆和上下文已重置'}
        </p>}
        <SettingsNotice error={action.error ?? space.error} />
      </SettingsSection>
    </>
  );
}

function NameField({ title, description, initial, maxLength, allowEmpty, waiting, save }: {
  title: string; description: string; initial: string; maxLength: number; allowEmpty?: boolean; waiting: boolean; save: (value: string) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const valid = draft.trim() !== initial && (allowEmpty || !!draft.trim());
  return <SettingsRow title={title} description={description}>
    <form className="settings-inline-form" onSubmit={event => {
      event.preventDefault();
      if (valid) save(draft.trim());
    }}>
      <SettingsInput label={title} value={draft} maxLength={maxLength} disabled={waiting} onChange={setDraft} />
      {valid && <SettingsButton type="submit" disabled={waiting}>{waiting ? '保存中…' : '保存'}</SettingsButton>}
    </form>
  </SettingsRow>;
}

function AccountCredentialForm({ mode }: { mode: 'password' | 'recovery' }) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [receipt, setReceipt] = useState<string>();
  const action = useSettingsAction();
  const valid = !!currentPassword && (mode === 'recovery' || password.length >= 12 && password.length <= 128 && password === confirm);
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    void action.run(async () => {
      const result = mode === 'password'
        ? await command('/account/password', { currentPassword, password }).then(() => '密码已更新')
        : (await command<{ recoveryCode: string }>('/account/recovery-code', { currentPassword })).recoveryCode;
      setReceipt(result);
      setCurrent(''); setPassword(''); setConfirm('');
    });
  }}>
    <SettingsField label="当前密码"><SettingsInput label="当前密码" type="password" autoComplete="current-password" value={currentPassword} onChange={setCurrent} /></SettingsField>
    {mode === 'password' && <>
      <SettingsField label="新密码（至少 12 个字符）"><SettingsInput label="新密码" type="password" autoComplete="new-password" value={password} onChange={setPassword} /></SettingsField>
      <SettingsField label="再次输入新密码"><SettingsInput label="确认新密码" type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} /></SettingsField>
    </>}
    <div className="settings-form-footer"><SettingsButton type="submit" disabled={!valid || action.busy}>
      {mode === 'password' ? '保存密码' : '生成新恢复码'}
    </SettingsButton></div>
    {receipt && (mode === 'recovery'
      ? <p role="status">新恢复码 <code>{receipt}</code> <CopyPillButton textToCopy={receipt} label="复制恢复码" /></p>
      : <p role="status">{receipt}</p>)}
    <SettingsNotice error={action.error} />
  </form>;
}
