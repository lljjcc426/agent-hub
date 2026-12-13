import { useEffect, useState } from 'react';
import { questionCommand, type QuestionCard } from '../live/request-cards';
import { useWorkspaceData } from '../live/WorkspaceData';
import { QuestionFields, RadioOptions } from './QuestionFields';
import { ChatMarkdown } from './preserved/ChatMarkdown';
import { RoppoButton, RoppoInput } from './ui/RoppoPrimitives';

export function QuestionForm({ card }: { card: QuestionCard }) {
  const live = useWorkspaceData();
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
  async function submit(values: string[]) {
    if (!live || busy || expired || sent || !questionCommand(card, values)) return;
    setBusy(true);
    setError('');
    try {
      await live.answerQuestion(card, values);
      setDraft({});
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '答复未提交，请重试。');
    } finally {
      setBusy(false);
    }
  }
  if (sent) return <span role="status">答复已提交。</span>;
  if (card.form) return (
    <QuestionFields title={card.fields[0]?.question ?? '等待答复'} form={card.form}
      disabled={busy || expired || !live} error={expired ? '问题已过期。' : error}
      renderDetails={text => <ChatMarkdown text={text} />} onAnswer={value => submit([value])} />
  );
  return (
    <form className="conversation-question" onSubmit={event => { event.preventDefault(); void submit(answers); }}>
      {card.notice && <span>{card.notice}</span>}
      {card.fields.map((field, i) => {
        const typed = !field.options.length || draft[i]?.typed;
        return (
          <fieldset key={field.id} disabled={busy || expired}>
            <legend>{field.question}</legend>
            {!!field.options.length && (
              <RadioOptions options={[
                ...field.options.flatMap((option, j) => option.label ? [{
                  id: String(j), label: option.label, detail: option.detail || option.description,
                }] : []),
                ...(field.custom ? [{ id: 'custom', label: '自己填写' }] : []),
              ]} value={typed ? 'custom' : String(field.options.findIndex(o => o.label === answers[i]))}
              onChange={value => update(i, field.options[Number(value)]?.label ?? '', value === 'custom')} />
            )}
            {field.custom && typed && (
              <RoppoInput type={field.secret ? 'password' : 'text'} placeholder="输入答复"
                inputProps={{ 'aria-label': field.question, autoComplete: 'off', maxLength: 8000 }}
                value={answers[i] ?? ''} onChange={value => update(i, value, true)} />
            )}
          </fieldset>
        );
      })}
      {(expired || error) && <span role="alert">{expired ? '问题已过期。' : error}</span>}
      <RoppoButton type="submit" size="sm" variant="primary" disabled={!ready}>提交答复</RoppoButton>
    </form>
  );
}
