import { useEffect, useState } from 'react';
import { command, request, threadPath } from '../live/api';
import { ExperiencePanel } from './ExperiencePanel';
import './personal-goals.css';

const labels = { waiting: '等待输入', scheduled: '已安排', running: '执行中', paused: '已暂停', cancelled: '已取消', completed: '已完成', expired: '已到期' };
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
  reviews?: {at:number;privateMessageId?:string;progress:string}[];
  watches?: {path?:string;include?:string;connection?:string;tool?:string}[];
  checkedAt?: number;
  unavailableSince?: number;
  reason?: string;
  receipt?: { publicMessageId?: string };
};
type ObservationSetting = { enabled: boolean; version: number };
type Action = 'pause' | 'resume' | 'cancel';

export function PersonalGoals({ conversationId, version }: { conversationId: string; version: string }) {
  const [setting, setSetting] = useState<ObservationSetting>();
  const [goals, setGoals] = useState<Goal[]>();
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const path = threadPath(conversationId, '/goals');
  useEffect(() => {
    const controller = new AbortController();
    request<{ goals: Goal[]; observations: ObservationSetting }>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) {
        setGoals(data.goals);
        setSetting(data.observations);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('暂时无法读取委托，请重新打开查看。');
    });
    return () => controller.abort();
  }, [path, version, refresh]);

  async function change(goal: Goal, action: Action) {
    if (pending) return;
    setPending(goal.goalId);
    setError('');
    try {
      const updated = await command<Goal>(path, { goalId: goal.goalId, revision: goal.revision, action });
      setGoals(items => items?.map(g => g.goalId === updated.goalId ? updated : g));
    } catch {
      setError('操作未生效，已重新读取委托，请核对最新状态。');
    } finally {
      setPending('');
      setConfirm('');
      setRefresh(v => v + 1);
    }
  }

  async function toggle() {
    if (!setting || pending) return;
    setPending('observation');
    setError('');
    try {
      setSetting(await command<ObservationSetting>(path, { enabled: !setting.enabled, version: setting.version }, 'PATCH'));
    } catch {
      setError('设置未生效，请核对当前开关。');
    } finally {
      setConfirm('');
      setPending('');
      setRefresh(v => v + 1);
    }
  }
  if (!setting && !goals?.length && !error) return null;
  return <section className="personal-goals" aria-label="当前助理的长期委托">
    <ExperiencePanel key={conversationId} conversationId={conversationId} version={version} />
    <h3>长期委托</h3>
    {setting && <div className="personal-goals__setting">
      <label><input type="checkbox" checked={setting.enabled} disabled={!!pending}
        onChange={() => setting.enabled && goals?.some(g => g.watches?.length) ? setConfirm('off') : void toggle()} />
        允许这位助理持续关注文件和应用</label>
      {confirm === 'off' && <><p>关闭会移除这位助理的全部关注，重新开启后需要重新设置。已安排的定时检查仍然保留。</p>
        <div className="personal-goals__actions">
          <button disabled={!!pending} onClick={() => setConfirm('')}>返回</button>
          <button disabled={!!pending} onClick={() => void toggle()}>确认关闭关注</button>
        </div></>}
    </div>}
    {error && <div role="alert">{error}</div>}
    {goals?.map(g => {
      const done = g.state === 'completed' || g.state === 'cancelled' || g.state === 'expired';
      const key = g.goalId + ':' + g.revision;
      return <details key={g.goalId}>
        <summary><strong>{g.objective}</strong><span>{g.state==='waiting'&&g.watches?.length?'持续关注':labels[g.state]}</span></summary>
        <div className="personal-goals__body">
          {g.progress && <p>{g.progress}</p>}
          {g.standingUntil && <p>职责截至 · {new Date(g.standingUntil).toLocaleString('zh-CN', { hour12: false })}</p>}
          {!done && g.focus && <p>正在留意 · {g.focus}</p>}
          {g.feedback && <p>你的要求 · {g.feedback}</p>}
          {!done && g.alerts === 'silent' && <p>仅更新进度，不主动发消息</p>}
          {!!g.reviews?.length && <details>
            <summary>最近核验记录（{g.reviews.length}）</summary>
            <div className="personal-goals__body">{[...g.reviews].reverse().map((review, i) =>
              <p key={i}>{new Date(review.at).toLocaleString('zh-CN', {hour12: false})} · {review.privateMessageId ? '已私聊' : '仅记录'}<br />{review.progress}</p>)}</div>
          </details>}
          {g.watches?.map((w,i) => <p key={i}>关注 · {w.path ?? [w.connection,w.tool].join(' / ')}{w.include ? ' / ' + w.include : ''}</p>)}
          {g.unavailableSince ? <p>来源暂时不可用，恢复后会补查。</p> :
            g.checkedAt && <p>上次成功检查 · {new Date(g.checkedAt).toLocaleString('zh-CN', {hour12:false})}</p>}
          {g.reason && <p>{g.reason === 'Review interrupted observation.' ? '检查中断，请核对已发生的操作后再继续。' : '需要重新检查来源或授权，再继续执行。'}</p>}
          {g.wakeAt && <p>下次检查 · {new Date(g.wakeAt).toLocaleString('zh-CN', { hour12: false })}</p>}
          {g.receipt && <p>{g.receipt.publicMessageId ? '已私聊交付，群内摘要已发布' : '已私聊交付'}</p>}
          {!done && <div className="personal-goals__actions">
            {confirm === key ? <>
              <button disabled={!!pending} onClick={() => setConfirm('')}>返回</button>
              <button disabled={!!pending} onClick={() => void change(g, 'cancel')}>确认取消委托</button>
            </> : <>
              {g.state === 'paused' || g.state === 'waiting' ?
                <button disabled={!!pending} onClick={() => void change(g, 'resume')}>继续执行</button> : null}
              {g.state !== 'paused' && <button disabled={!!pending} onClick={() => void change(g, 'pause')}>暂停</button>}
              <button disabled={!!pending} onClick={() => setConfirm(key)}>取消委托</button>
            </>}
          </div>}
        </div>
      </details>;
    })}
  </section>;
}
