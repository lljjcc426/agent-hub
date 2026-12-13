import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { StagePrompt } from '../../../../src/team-confirmation-types.ts';
import { RoppoAccordion, RoppoBadge, RoppoButton, RoppoInput, RoppoRadioCards } from './ui/RoppoPrimitives';

type Props = {
  prompt: StagePrompt;
  disabled?: boolean;
  onAnswer: (answer: string) => Promise<void>;
  renderReport: (text: string) => ReactNode;
};

function Options({ title, items, selected, onChange }: {
  title: string;
  items: { id: string; label: string; detail: string }[];
  selected: string;
  onChange: (id: string) => void;
}) {
  return (
    <fieldset>
      <legend>{title}</legend>
      <RoppoRadioCards
        options={items.map(({ id, label, detail }, i) => ({
          value: id, title: label, desc: detail, keycap: i < 26 ? String.fromCharCode(65 + i) : String(i + 1),
        }))}
        value={selected}
        onChange={onChange}
      />
    </fieldset>
  );
}

export function StageDecision({ prompt, disabled, onAnswer, renderReport }: Props) {
  const [choice, setChoice] = useState('');
  const [device, setDevice] = useState('');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [limit, setLimit] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');
  const id = useId();
  const actions = useRef<HTMLElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) {
      actions.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    wasEditing.current = editing;
  }, [editing]);

  const plan = prompt.kind === 'experiment' ? prompt : undefined;
  const title = plan ? '确认实验计划' : '确认研究选题';
  const canChoose = !plan || (plan.budgets.length > 0 && plan.devices.length > 0);
  const compatible = plan?.budgets.find(b => b.id === choice)?.devices;
  const devices = plan?.devices.filter(d => !compatible || compatible.includes(d.id)) ?? [];
  const ready = choice !== '' && (!plan || devices.some(d => d.id === device));
  const over = !!limit && (!Number.isFinite(Number(limit)) || Number(limit) < 0 || Number(limit) > 1e9);
  const busy = disabled || state !== 'idle';
  const canRevise = !over && !!(note.trim() || limit);

  async function submit(action: 'accept' | 'stop' | 'revise') {
    if (busy || (action === 'accept' && !ready) || (action === 'revise' && !canRevise)) return;
    const feedback = [
      plan && device && '优先设备为 ' + plan.devices.find(d => d.id === device)?.label + '。',
      note.trim(),
    ].filter(Boolean).join('\n');
    const value = action === 'stop' ? { action }
      : action === 'revise' ? { action, feedback, ...(plan && limit && { limit: Number(limit) }) }
      : plan ? { action: 'experiment', budget: choice, device } : { action: 'topic', topic: choice };
    setState('sending');
    setError('');
    try {
      await onAnswer(JSON.stringify(value));
      setState('sent');
    } catch {
      setError('未提交成功，请检查这份报告是否仍待确认。');
      setState('idle');
    }
  }

  if (state === 'sent') return <div role="status">已收到你的决定。</div>;
  return (
    <section className="conversation-question stage-decision" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <RoppoBadge>{prompt.kind === 'topic' ? prompt.topics.length + ' 个方向可选' : prompt.plan}</RoppoBadge>
      </header>
      <p>{prompt.summary}</p>
      <RoppoAccordion initialOpen={false} items={[{
        id: 'report',
        title: plan ? '查看完整方案和任务表' : '查看构思报告与依据',
        content: <div className="stage-decision__report clean-scroll">{renderReport(prompt.report)}</div>,
      }]} />
      {plan?.blocked && <p role="status">{plan.blocked}</p>}
      <fieldset className="stage-decision__body" disabled={busy}>
        {!editing && prompt.kind === 'topic' && (
          <Options title="选择研究方向" items={prompt.topics} selected={choice} onChange={setChoice} />
        )}
        {!editing && plan && canChoose && <>
          {plan.limit && <p>你设定的上限为 {plan.limit.amount} {plan.limit.unit}。</p>}
          <Options title="执行范围与预算" items={plan.budgets} selected={choice} onChange={next => {
            setChoice(next);
            const allowed = plan.budgets.find(b => b.id === next)?.devices;
            if (allowed && !allowed.includes(device)) setDevice('');
          }} />
          <Options title="实验设备" items={devices} selected={device} onChange={setDevice} />
        </>}
        {editing && <>
          {plan && <div>
            <label htmlFor={id + '-limit'}>调整预算上限（{plan.limit?.unit ?? plan.unit}，可选）</label>
            <RoppoInput type="number" value={limit} onChange={setLimit} placeholder="输入预算上限"
              inputProps={{ id: id + '-limit', min: 0, max: 1e9, step: 'any', inputMode: 'decimal' }} />
            {over && <span role="alert">预算上限应在 0 到 10 亿之间。</span>}
          </div>}
          <div>
            <label htmlFor={id + '-note'}>修改意见</label>
            <RoppoInput rows={3} clearable={false} value={note} onChange={setNote}
              inputProps={{ id: id + '-note', maxLength: 1500 }}
              placeholder={plan ? '例如缩小数据量，调整机器或更换对照方法' : '例如换一个研究方向，补充对照或收窄范围'} />
            <small>修改意见将发给助手，不会启动实验。</small>
          </div>
        </>}
        {error && <p role="alert">{error}</p>}
        <footer ref={actions} className="stage-decision__actions">
          {editing ? <>
            <RoppoButton variant="ghost" disabled={busy} onClick={() => setEditing(false)}>返回</RoppoButton>
            <RoppoButton variant="primary" disabled={busy || !canRevise} onClick={() => void submit('revise')}>
              提交修改意见
            </RoppoButton>
          </> : <>
            <RoppoButton variant="ghost" disabled={busy} onClick={() => void submit('stop')}>
              {plan ? '只保留方案' : '停在这里'}
            </RoppoButton>
            <RoppoButton variant="secondary" disabled={busy} onClick={() => setEditing(true)}>
              {plan ? '调整预算或方案' : '退回修改'}
            </RoppoButton>
            {canChoose && (
              <RoppoButton variant="primary" disabled={busy || !ready} onClick={() => void submit('accept')}>
                {plan ? (choice === 'smoke' ? '确认，只跑冒烟' : '确认并运行') : '确认选题'}
              </RoppoButton>
            )}
          </>}
        </footer>
      </fieldset>
    </section>
  );
}
