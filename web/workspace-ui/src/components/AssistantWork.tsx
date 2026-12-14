import { useId, useState } from 'react';
import { motion, useReducedMotionConfig } from 'framer-motion';
import { ArrowUp, CalendarClock, Check, Clock3, LoaderCircle, Play, SlidersHorizontal, X } from 'lucide-react';
import type { ScheduledTaskItem } from '../data/harness';
import { useUiText } from '../live/interfaceText';
import { BlobMascot, type MascotVariant } from './BlobMascot';
import { RoppoButton, RoppoInput, RoppoSegmented, RoppoSwitch, ROPPO_SPRING_GLIDE } from './ui/RoppoPrimitives';
import { useModalFocus, useWorkDate, WorkNotice } from './WorkPanel';
import { ObservationSettingRow, PersonalGoals, usePersonalGoals } from './PersonalGoals';
import { ExperiencePanel, ExperienceSettings, useExperience } from './ExperiencePanel';
import './assistant-work.css';

export interface AssistantWorkProps {
  schedules: ScheduledTaskItem[];
  scheduleTarget?: string;
  goalChat?: { id: string; name: string; variant: MascotVariant; version: string; experienceRevision: string | null };
  onToggleSchedule: (id: string) => Promise<void>;
  onRunScheduleNow: (id: string) => Promise<void>;
  onAddSchedule: (title: string, timing: string) => Promise<boolean>;
}

export function AssistantWork({ onClose, goalChat, ...schedules }: AssistantWorkProps & { onClose: () => void }) {
  const dialog = useModalFocus();
  const id = useId();
  const t = useUiText();
  const reduced = useReducedMotionConfig();
  const [closing, setClosing] = useState(false);
  const dismiss = () => reduced ? onClose() : setClosing(true);
  const [selectedTab, setTab] = useState(goalChat ? 'goals' : 'schedules');
  const [settings, setSettings] = useState(false);
  const openSettings = () => setSettings(true);
  const scope = goalChat && { conversationId: goalChat.id, version: goalChat.version };
  const goals = usePersonalGoals(scope);
  const libraryScope = goalChat && goalChat.experienceRevision !== null
    ? { conversationId: goalChat.id, version: goalChat.experienceRevision } : undefined;
  const experience = useExperience(libraryScope, settings || selectedTab === 'experience');
  const hasExperience = libraryScope && (!experience.data || !!experience.library);
  const tab = selectedTab === 'experience' && !hasExperience ? 'goals' : selectedTab;
  const [requestedGoal, setRequestedGoal] = useState<{ id: string }>();
  const tabs = [
    { value: 'goals', label: t('长期委托') },
    { value: 'schedules', label: t('定时任务') },
    ...(hasExperience ? [{ value: 'experience', label: t('工作经验') }] : []),
  ];

  return <dialog ref={dialog} className="work-dialog" aria-modal="true" data-reduced={!!reduced}
    aria-label={t(goalChat ? '助理工作' : '定时任务')}
    onCancel={event => {
      event.preventDefault();
      if (event.target !== event.currentTarget) return;
      const back = dialog.current?.querySelector<HTMLButtonElement>('.work-panel:not([hidden]) [data-detail=true] .work-back button');
      if (back?.offsetWidth) back.click();
      else dismiss();
    }}>
    <motion.div className="work-backdrop" initial={reduced ? false : { opacity: 0 }}
      animate={closing ? 'closed' : 'open'} variants={{ open: { opacity: 1 }, closed: { opacity: 0, pointerEvents: 'none' } }}
      transition={{ duration: .15 }}
      onAnimationComplete={state => { if (state === 'closed') onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <motion.div className="work-surface" initial={reduced ? false : { y: 12, scale: .976 }}
        animate={closing ? { y: 6, scale: .99 } : { y: 0, scale: 1 }}
        transition={closing ? { duration: .15 } : ROPPO_SPRING_GLIDE}>
        <header className="work-header">
          <div className="work-identity">
            {goalChat ? <><span aria-hidden><BlobMascot variant={goalChat.variant} size={34} interactive={false} animated={false} /></span>
              <span className="roppo-name" title={goalChat.name}>{goalChat.name}</span></>
              : <><CalendarClock size={18} aria-hidden />{t('定时任务')}</>}
          </div>
          {goalChat && <RoppoSegmented tabs id={id} value={tab} items={tabs} ariaLabel={t('助理工作')} onChange={setTab} />}
          <div className="work-tools">
            {goalChat && <RoppoButton title={t('助理设置')} variant="ghost" size="icon"
              icon={<SlidersHorizontal size={17} />} onClick={openSettings} />}
            <RoppoButton title={t('关闭')} variant="ghost" size="icon" icon={<X size={18} />} onClick={dismiss} />
          </div>
        </header>
        {tabs.map(({ value }) => {
          if (!goalChat && value !== 'schedules') return null;
          const active = tab === value;
          return <motion.div key={value} role={goalChat ? 'tabpanel' : undefined} className="work-panel"
            id={id + '-panel-' + value} aria-labelledby={goalChat ? id + '-tab-' + value : undefined}
            hidden={!active} initial={false} animate={{ opacity: active ? 1 : .35, y: active ? 0 : 5 }}
            transition={{ duration: reduced || !active ? 0 : .16, ease: 'easeOut' }}>
            {value === 'schedules' && <Schedules {...schedules} goals={goalChat && goals}
              showGoal={id => { setRequestedGoal({ id }); setTab('goals'); }} />}
            {value === 'goals' && scope && <PersonalGoals conversationId={scope.conversationId}
              resource={goals} openItem={requestedGoal} openSettings={openSettings} />}
            {value === 'experience' && <ExperiencePanel resource={experience} openSettings={openSettings} />}
          </motion.div>;
        })}
      </motion.div>
    </motion.div>
    {settings && scope && <AssistantSettings conversationId={scope.conversationId} goals={goals}
      experience={hasExperience ? experience : undefined} onClose={() => setSettings(false)} />}
  </dialog>;
}

function AssistantSettings({ conversationId, goals, experience, onClose }: {
  conversationId: string;
  goals: ReturnType<typeof usePersonalGoals>;
  experience?: ReturnType<typeof useExperience>;
  onClose: () => void;
}) {
  const ref = useModalFocus();
  const id = useId();
  const reduced = useReducedMotionConfig();
  const t = useUiText();
  return <dialog className="work-preferences" ref={ref} aria-modal="true" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (event.target === event.currentTarget) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <motion.section initial={reduced ? false : { opacity: .5, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={ROPPO_SPRING_GLIDE}>
      <header>
        <h2 id={id}>{t('助理设置')}</h2>
        <RoppoButton title={t('关闭设置')} size="icon" variant="ghost" icon={<X size={17} />} onClick={onClose} />
      </header>
      {goals.error && <WorkNotice error={goals.error} retry={goals.retry} />}
      <ObservationSettingRow conversationId={conversationId} resource={goals} />
      {experience?.error && <WorkNotice error={experience.error} retry={experience.retry} />}
      {experience && <ExperienceSettings resource={experience} />}
      {((!goals.data && goals.loading) || (experience && !experience.data && experience.loading)) &&
        <p role="status" className="work-loading">{t('正在加载…')}</p>}
    </motion.section>
  </dialog>;
}

type ScheduleProps = Omit<AssistantWorkProps, 'goalChat'> & {
  goals?: ReturnType<typeof usePersonalGoals>;
  showGoal: (id: string) => void;
};

function Schedules({
  schedules, scheduleTarget, goals, showGoal, onAddSchedule, onRunScheduleNow, onToggleSchedule,
}: ScheduleProps) {
  const t = useUiText();
  const date = useWorkDate();
  // Direct assistants can choose to schedule another check on a goal instead of creating a recurring job.
  const checks = goals?.data?.goals.flatMap(goal =>
    goal.state === 'scheduled' && goal.wakeAt ? [{ ...goal, wakeAt: goal.wakeAt }] : []) ?? [];
  const count = schedules.length + checks.length;
  const id = useId();
  const [title, setTitle] = useState('');
  const [timing, setTiming] = useState(t('每天 18:00'));
  const [pending, setPending] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function submit(key: string, send: () => Promise<unknown>, message: string) {
    if (pending) return;
    setPending(key);
    setStatus('');
    setError('');
    try {
      if (await send() === false) return;
      if (key === 'add') {
        setTitle('');
      }
      setStatus(message);
    } catch {
      setError(t('未能确认操作结果，请先检查会话和任务状态。'));
    } finally {
      setPending('');
    }
  }

  return <section className="work-schedules clean-scroll">
    <div className="work-planner">
      <h2>{t('安排定时任务')}</h2>
      <p>{scheduleTarget
        ? t('请求会发到与 {name} 的私聊。请在那里查看安排。').replace('{name}', () => scheduleTarget)
        : t('请求会发到当前会话。助理会在对话中确认安排。')}</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (title.trim() && timing.trim()) void submit('add', () => onAddSchedule(title.trim(), timing.trim()),
          t('已发送请求，可在会话里查看回复。'));
      }}>
        <div>
          <label htmlFor={id + '-task'}>{t('任务内容')}</label>
          <RoppoInput value={title} onChange={setTitle} placeholder={t('汇总本周项目进展')} clearable={false}
            inputProps={{ id: id + '-task', disabled: pending === 'add', required: true }} />
        </div>
        <div>
          <label htmlFor={id + '-time'}>{t('执行时间')}</label>
          <RoppoInput value={timing} onChange={setTiming} prefixIcon={<Clock3 size={15} />} clearable={false}
            placeholder={t('每周五 18:00')} inputProps={{ id: id + '-time', disabled: pending === 'add', required: true }} />
        </div>
        <RoppoButton type="submit" size="lg" disabled={!!pending || !title.trim() || !timing.trim()}
          icon={pending === 'add' ? <LoaderCircle className="work-spin" size={15} /> : <ArrowUp size={16} />}>
          {t('发送请求')}
        </RoppoButton>
      </form>
      {error && <WorkNotice error={error} />}
      {status && <div role="status" className="work-success"><Check size={16} />{status}</div>}
      <h3>{scheduleTarget
        ? t('{name} 的任务').replace('{name}', () => scheduleTarget) : t('当前会话的任务')} <span>{count}</span></h3>
      {goals?.error && <WorkNotice error={goals.error} retry={goals.retry} />}
      {!count && !goals?.error && <p>{t(goals?.loading ? '正在加载…' : '还没有定时任务。')}</p>}
      {checks.map(goal => <div className="work-schedule" key={goal.goalId}>
        <CalendarClock size={18} aria-hidden />
        <div>
          <strong>{goal.objective}</strong>
          <p>{t('长期委托')} · {t('下次检查')} · {date(goal.wakeAt, true)}</p>
        </div>
        <div className="work-schedule-actions">
          <RoppoButton variant="outline" onClick={() => showGoal(goal.goalId)}>{t('查看委托')}</RoppoButton>
        </div>
      </div>)}
      {schedules.map(item => <div className="work-schedule" key={item.id}>
        <CalendarClock size={18} aria-hidden />
        <div>
          <strong>{item.title}</strong>
          <p>{item.cron} · {item.target}</p>
          <p>{t(item.lastRun)}</p>
        </div>
        <div className="work-schedule-actions">
          <RoppoButton variant="outline" disabled={!!pending}
            icon={pending === item.id ? <LoaderCircle size={14} className="work-spin" /> : <Play size={13} />}
            onClick={() => void submit(item.id, () => onRunScheduleNow(item.id), t('已请求立即运行。'))}>
            {t('立即运行')}
          </RoppoButton>
          <RoppoSwitch checked={item.enabled} ariaLabel={t('启用任务') + ' ' + item.title} disabled={!!pending}
            onChange={() => void submit(item.id, () => onToggleSchedule(item.id), t(item.enabled ? '已暂停任务。' : '已启用任务。'))} />
        </div>
      </div>)}
    </div>
  </section>;
}
