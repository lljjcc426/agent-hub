import { useEffect, useId, useState } from 'react';
import { questionCommand, type QuestionCard } from '../live/request-cards';
import { useWorkspaceData } from '../live/WorkspaceData';
import { StageDecision } from '../../../shared/stage-decision';
import { ChatMarkdown } from './preserved/ChatMarkdown';
import { RoppoButton } from './ui/RoppoPrimitives';

export function QuestionForm({ card }: { card: QuestionCard }) {
  const live = useWorkspaceData();
  if (card.stageReview) return <StageDecision key={card.id} prompt={card.stageReview} disabled={!live}
    renderReport={text => <ChatMarkdown text={text} />} onAnswer={answer => live!.answerQuestion(card, [answer])} />;
  return <StandardQuestion card={card} />;
}

function StandardQuestion({ card }: { card: QuestionCard }) {
  const live = useWorkspaceData();
  const prefix = useId();
  const [draft, setDraft] = useState<Record<number, { value: string; typed: boolean }>>({});
  const answers = card.fields.map((_, index) => draft[index]?.value ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const { expiresAt } = card;
  useEffect(() => {
    if (expiresAt == null) return;
    const timeout = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [expiresAt]);

  const ready = !expired && !busy && !!live && !!questionCommand(card, answers);
  function update(index: number, value: string, typed: boolean) {
    setDraft(previous => ({ ...previous, [index]: { value, typed } }));
  }
  async function submit() {
    if (!ready || !live) return;
    setBusy(true);
    setError('');
    try {
      await live.answerQuestion(card, answers);
      setDraft({});
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '答复未提交，请重试。');
    } finally {
      setBusy(false);
    }
  }
  if (sent) return <span role="status">答复已提交。</span>;
  return (
    <form className="conversation-question" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {card.notice && <span>{card.notice}</span>}
      {card.fields.map((field, i) => {
        const typed = !field.options.length || draft[i]?.typed;
        return (
          <fieldset key={field.id} disabled={busy || expired}>
            <legend>{field.question}</legend>
            {field.options.map((option, j) => option.label && (
              <label key={j}>
                <input type="radio" name={prefix + i} checked={!typed && answers[i] === option.label}
                  onChange={() => update(i, option.label!, false)} />
                <span>{option.label}{(option.detail || option.description) && <small>{option.detail || option.description}</small>}</span>
              </label>
            ))}
            {field.custom && field.options.length > 0 && (
              <label><input type="radio" name={prefix + i} checked={!!typed}
                onChange={() => update(i, '', true)} />自己填写</label>
            )}
            {field.custom && typed && (
              <input className="conversation-question__answer" type={field.secret ? 'password' : 'text'}
                aria-label={field.question} placeholder="输入答复" autoComplete="off" maxLength={8000}
                value={answers[i] ?? ''} onChange={e => update(i, e.target.value, true)} />
            )}
          </fieldset>
        );
      })}
      {(expired || error) && <span role="alert">{expired ? '问题已过期。' : error}</span>}
      <RoppoButton type="submit" size="sm" variant="primary" disabled={!ready}>提交答复</RoppoButton>
    </form>
  );
}
