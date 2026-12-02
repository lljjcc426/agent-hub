import { Check, CircleHelp, ClipboardList, FileText, ShieldCheck, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { InputControl } from '../../ui/controls.tsx';
import type { Localize } from '../composer-commands.tsx';
import { useSpotlight } from './use-spotlight.ts';

export type ApprovalResult = 'approved' | 'denied' | 'answered' | 'closed';
export type ApprovalKind = 'permission' | 'choice' | 'file' | 'plan';

export function WorkflowApprovalStatus({ label, state }: { label: string; state?: ApprovalResult }) {
  const Icon = state === 'denied' ? X : state === 'approved' || state === 'answered' ? Check : undefined;
  const cls =
    state === 'approved' || state === 'answered'
      ? 'is-approved'
      : state === 'denied'
        ? 'is-denied'
        : state === 'closed'
          ? 'is-closed'
          : '';
  return (
    <span className={`gate-risk-badge ${cls}`} style={{ marginLeft: 'auto' }}>
      {Icon ? (
        <Icon size={12} strokeWidth={2.5} aria-hidden="true" />
      ) : (
        <i className="ah-approval-beacon" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}

/**
 * Ported Lumina WorkflowApprovalCards unified frame:
 * Solid opaque spotlight card + kicker header + status badge + emerald shockwave on resolve.
 */
export function WorkflowApprovalCard({
  kind,
  title,
  id,
  notice,
  status,
  result,
  children,
  L,
}: {
  kind: ApprovalKind;
  title: string;
  id?: string;
  notice?: string;
  status: string;
  result?: ApprovalResult;
  children?: ReactNode;
  L: Localize;
}) {
  const labelId = useId();
  const prevResult = useRef<ApprovalResult | undefined>(result);
  const [shockwave, setShockwave] = useState(false);
  const spotlight = useSpotlight();

  useEffect(() => {
    if (!prevResult.current && result && (result === 'approved' || result === 'answered')) {
      setShockwave(true);
      const timer = window.setTimeout(() => setShockwave(false), 850);
      prevResult.current = result;
      return () => window.clearTimeout(timer);
    }
    prevResult.current = result;
  }, [result]);

  const iconColor =
    kind === 'permission'
      ? 'var(--lum-amber)'
      : kind === 'file'
        ? 'var(--lum-emerald)'
        : 'var(--lum-blue)';

  const [Icon, category] =
    kind === 'permission'
      ? [ShieldCheck, L('Operation approval', '操作审批')]
      : kind === 'file'
        ? [FileText, L('File approval', '文件审批')]
        : kind === 'plan'
          ? [ClipboardList, L('Proposed plan', '执行方案')]
          : [CircleHelp, L('Your decision', '请求确认')];

  return (
    <section
      className={`lg-glass lg-spotlight ah-transcript-card roppo-ui ${
        !result ? 'ah-glass-elevated' : shockwave ? 'km-shockwave-pop' : ''
      }`}
      data-workflow-id={id}
      data-kind={kind}
      data-result={result ?? 'pending'}
      aria-labelledby={labelId}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <header className="ah-card-kicker-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <Icon size={15} style={{ color: iconColor }} aria-hidden="true" />
          <span>{category}</span>
        </span>
        <WorkflowApprovalStatus label={status} state={result} />
      </header>

      <div className="ah-approval-body">
        <h3 id={labelId} style={{ margin: 0, fontSize: 14.5, fontWeight: 630, color: 'var(--lum-ink)' }}>
          {title}
        </h3>
        {kind !== 'choice' && notice && notice !== title && (
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--lum-ink-secondary)', lineHeight: 1.55 }}>
            {notice}
          </p>
        )}
        {children}
      </div>
    </section>
  );
}

export type AnswerOption = { label: string; detail?: string };

export function WorkflowAnswerFields({
  label,
  options,
  value,
  change,
  disabled,
  custom = false,
  secret,
  maxLength = 8000,
  L,
}: {
  label: string;
  options: AnswerOption[];
  value: string;
  change: (text: string) => void;
  disabled?: boolean;
  custom?: boolean;
  secret?: boolean;
  maxLength?: number;
  L: Localize;
}) {
  const group = useId();
  const [customSelected, setCustomSelected] = useState(!options.length);

  return (
    <fieldset className="ah-option-list" aria-label={label} disabled={disabled}>
      {options.map((option, index) => {
        const selected = !customSelected && value === option.label;
        return (
          <label className={`ah-option-row ${selected ? 'is-selected' : ''}`} key={index}>
            <input
              name={group}
              type="radio"
              checked={selected}
              onChange={() => {
                setCustomSelected(false);
                change(option.label);
              }}
            />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <strong style={{ fontSize: 13, fontWeight: 590, color: 'var(--lum-ink)' }}>{option.label}</strong>
              {option.detail && (
                <span style={{ fontSize: 12, color: 'var(--lum-ink-secondary)' }}>{option.detail}</span>
              )}
            </span>
          </label>
        );
      })}
      {custom && options.length > 0 && (
        <label className={`ah-option-row ${customSelected ? 'is-selected' : ''}`}>
          <input
            name={group}
            type="radio"
            checked={customSelected}
            onChange={() => {
              setCustomSelected(true);
              change('');
            }}
          />
          <span style={{ fontSize: 13, fontWeight: 560, color: 'var(--lum-ink)' }}>
            {L('Write my own', '自己填写')}
          </span>
        </label>
      )}
      {custom && customSelected && (
        <InputControl
          className="chat-approval-answer"
          type={secret ? 'password' : 'text'}
          autoComplete="off"
          maxLength={maxLength}
          aria-label={L('Custom answer', '自定义答复')}
          placeholder={L('Write an answer…', '输入答复…')}
          value={value}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </fieldset>
  );
}

export function WorkflowQuestionCard({
  id,
  question,
  notice,
  options,
  answer,
  custom,
  disabled,
  maxLength,
  onAnswer,
  footer,
  outcome,
  L,
}: {
  id?: string;
  question: string;
  notice?: string;
  options: AnswerOption[];
  answer?: string | null;
  custom?: boolean;
  disabled?: boolean;
  maxLength?: number;
  onAnswer: (answer: string) => void;
  footer?: ReactNode;
  outcome?: ReactNode;
  L: Localize;
}) {
  const [value, setValue] = useState(options[0]?.label ?? '');
  return (
    <WorkflowApprovalCard
      id={id}
      kind="choice"
      title={question}
      notice={notice}
      L={L}
      status={
        answer
          ? L('Answered', '已回答')
          : options.length
            ? L('Awaiting selection', '待选择')
            : L('Awaiting answer', '待答复')
      }
      result={answer ? 'answered' : undefined}
    >
      {answer ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12.5, color: 'var(--lum-ink-secondary)' }}>{answer}</span>
            {footer}
          </div>
          {outcome}
        </>
      ) : (
        <form
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && value.trim()) onAnswer(value.trim());
          }}
        >
          <WorkflowAnswerFields
            label={question}
            options={options}
            value={value}
            change={setValue}
            custom={custom}
            disabled={disabled}
            maxLength={maxLength}
            L={L}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="submit" className="lg-pill-btn lg-pill-primary" disabled={disabled || !value.trim()}>
              <Check size={13} aria-hidden="true" />
              <span>{options.length ? L('Confirm selection', '确认选择') : L('Submit answer', '提交答复')}</span>
            </button>
          </div>
        </form>
      )}
    </WorkflowApprovalCard>
  );
}
