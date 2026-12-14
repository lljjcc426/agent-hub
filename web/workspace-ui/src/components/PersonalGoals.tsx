import { useState } from 'react';
import { CalendarClock, CheckCircle2, Clock3, Eye, History, ListChecks, Pause, Play, X } from 'lucide-react';
import { command, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { RoppoAccordion, RoppoButton } from './ui/RoppoPrimitives';
import { WorkConfirm, WorkDetail, WorkEmpty, WorkField, WorkList, WorkSetting, useWorkDate, useWorkResource, type WorkScope } from './WorkPanel';

const labels = {
  waiting: '等待输入', scheduled: '已安排', running: '执行中', paused: '已暂停',
  cancelled: '已取消', completed: '已完成', expired: '已到期',
};
type Goal = {
  goalId: string;
  revision: number;
  objective: string;
  progress: string;
  state: keyof typeof labels;
  wakeAt?: string;
  standingUntil?: string;
  focus?: string;
  feedback?: string;
  alerts?: 'auto' | 'silent';
  reviews?: { at: number; privateMessageId?: string; progress: string }[];
  watches?: { path?: string; include?: string; connection?: string; tool?: string }[];
  checkedAt?: number;
  unavailableSince?: number;
  reason?: string;
  receipt?: { publicMessageId?: string };
};
type ObservationSetting = { enabled: boolean; version: number };
type GoalsView = { goals: Goal[]; observations: ObservationSetting };
type Action = 'pause' | 'resume' | 'cancel';

function finished(goal: Goal) {
  return goal.state === 'completed' || goal.state === 'cancelled' || goal.state === 'expired';
}

export function usePersonalGoals(scope?: WorkScope) {
  const path = scope && threadPath(scope.conversationId, '/goals');
  return useWorkResource<GoalsView>(path, scope?.version ?? '');
}

export function PersonalGoals({ conversationId, resource, openItem, openSettings }: {
  openSettings: () => void;
  conversationId: string;
  resource: ReturnType<typeof usePersonalGoals>;
  openItem?: { id: string };
}) {
  const path = threadPath(conversationId, '/goals');
  const { data, pending, save } = resource;
  const [confirm, setConfirm] = useState('');
  const t = useUiText();
  const date = useWorkDate();

  function change(goal: Goal, action: Action) {
    if (!data) return;
    setConfirm('');
    void save(action, async () => {
      const next = await command<Goal>(path, { goalId: goal.goalId, revision: goal.revision, action });
      return { ...data, goals: data.goals.map(item => item.goalId === next.goalId ? next : item) };
    });
  }

  function meta(goal: Goal) {
    const watching = goal.state === 'waiting' && goal.watches?.length;
    const Icon = watching ? Eye : goal.state === 'completed' ? CheckCircle2 : goal.state === 'paused' ? Pause :
      goal.state === 'cancelled' ? X : goal.state === 'scheduled' ? CalendarClock : Clock3;
    return <span><Icon size={14} />{t(watching ? '持续关注' : labels[goal.state])}</span>;
  }
  return <WorkList title={t('长期委托')} openItem={openItem} items={data?.goals ?? []} resource={resource}
    getId={g => g.goalId} getTitle={g => g.objective} getMeta={meta}
    getSearch={g => [g.objective, g.progress, g.focus, g.feedback, t(labels[g.state])].join(' ')}
    empty={<WorkEmpty icon={ListChecks} title={t('还没有长期委托')}>
      {t('在对话里告诉助理要持续跟进什么、何时汇报，就能在这里查看进度。')}
    </WorkEmpty>}
    paused={data && !data.observations.enabled ? t('持续关注已关闭') : undefined}
    openSettings={openSettings}>
    {goal => {
      const done = finished(goal);
      const key = goal.goalId + ':' + goal.revision;
      return <WorkDetail title={goal.objective} meta={meta(goal)} actions={!done && <>
        <RoppoButton variant="ghost" disabled={!!pending} onClick={() => setConfirm(key)}>{t('取消委托')}</RoppoButton>
        {goal.state !== 'paused' && <RoppoButton variant="outline" disabled={!!pending} icon={<Pause size={14} />}
          onClick={() => change(goal, 'pause')}>{t('暂停')}</RoppoButton>}
        {(goal.state === 'paused' || goal.state === 'waiting') && <RoppoButton icon={<Play size={14} />} disabled={!!pending}
          onClick={() => change(goal, 'resume')}>{t('继续执行')}</RoppoButton>}
        {confirm === key && <WorkConfirm title={t('取消这项委托？')} action={t('确认取消委托')} cancelLabel={t('保留委托')}
          onCancel={() => setConfirm('')} onConfirm={() => change(goal, 'cancel')}>
          {t('助理将停止跟进这项委托。')}<br />{goal.objective}
        </WorkConfirm>}
      </>}>
        <WorkField label={t('当前进度')}>{goal.progress}</WorkField>
        {!done && <WorkField label={t('正在留意')}>{goal.focus}</WorkField>}
        <WorkField label={t('你的要求')}>{goal.feedback}</WorkField>
        {!!goal.watches?.length && <WorkField label={t('关注来源')}>
          {goal.watches.map((w, i) => <p key={i}>{w.path ?? [w.connection, w.tool].join(' / ')}{w.include && ' / ' + w.include}</p>)}
        </WorkField>}
        <div className="work-timeline">
          {goal.standingUntil && <p>{t('职责截至')} · {date(goal.standingUntil, true)}</p>}
          {!done && goal.alerts === 'silent' && <p>{t('仅更新进度，不主动发消息')}</p>}
          {goal.unavailableSince ? <p>{t('来源暂时不可用，恢复后会补查。')}</p>
            : !!goal.checkedAt && <p>{t('上次成功检查')} · {date(goal.checkedAt, true)}</p>}
          {goal.reason && <p>{t(goal.reason === 'Review interrupted observation.'
            ? '检查中断，请核对已发生的操作后再继续。' : '需要重新检查来源或授权，再继续执行。')}</p>}
          {goal.wakeAt && <p>{t('下次检查')} · {date(goal.wakeAt, true)}</p>}
          {goal.receipt && <p>{t(goal.receipt.publicMessageId ? '已私聊交付，群内摘要已发布' : '已私聊交付')}</p>}
        </div>
        {!!goal.reviews?.length && <RoppoAccordion revealOnOpen initialOpen={false} items={[{
          id: 'reviews', title: t('最近核验记录'), icon: <History size={16} />, meta: String(goal.reviews.length),
          content: <ol className="work-reviews">{[...goal.reviews].reverse().map((review, i) => <li key={i}>
            <div>{date(review.at, true)} · {t(review.privateMessageId ? '已私聊' : '仅记录')}</div>
            <p>{review.progress}</p>
          </li>)}</ol>,
        }]} />}
      </WorkDetail>;
    }}
  </WorkList>;
}

export function ObservationSettingRow({ conversationId, resource }: {
  conversationId: string;
  resource: ReturnType<typeof usePersonalGoals>;
}) {
  const { data, pending, save } = resource;
  const path = threadPath(conversationId, '/goals');
  const [confirm, setConfirm] = useState<number>();
  const t = useUiText();
  const setting = data?.observations;
  if (!setting) return null;

  function toggle() {
    if (!setting || !data) return;
    setConfirm(undefined);
    void save('observation', async () => {
      const observations = await command<ObservationSetting>(path,
        { enabled: !setting.enabled, version: setting.version }, 'PATCH');
      return { ...data, observations };
    });
  }

  return <>
    <WorkSetting label={t('持续关注')} description={t('允许这位助理跟进文件和应用的变化。')}
      checked={setting.enabled} disabled={!!pending}
      onChange={() => setting.enabled && data?.goals.some(g => g.watches?.length) ? setConfirm(setting.version) : toggle()} />
    {confirm === setting.version && <WorkConfirm title={t('关闭持续关注？')} action={t('确认关闭关注')}
      onCancel={() => setConfirm(undefined)} onConfirm={toggle}>
      {t('现有关注会被移除，重新开启后需要重新设置。已安排的定时检查会保留。')}
    </WorkConfirm>}
  </>;
}
