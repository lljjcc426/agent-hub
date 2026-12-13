import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { FormAnswers, FormField, FormView } from '../../../../packages/harness/src/runtime/form.ts';
import { formAnswers } from '../../../../packages/harness/src/runtime/form-values.ts';
import { RoppoAccordion, RoppoButton, RoppoCheckbox, RoppoInput, RoppoRadioCards } from './ui/RoppoPrimitives';

type Options = NonNullable<FormField['options']>;
export function RadioOptions({ options, value, onChange }: {
  options: Options; value: string; onChange: (id: string) => void;
}) {
  return (
    <RoppoRadioCards options={options.map(({ id, label, detail }, i) => ({
      value: id, title: label, desc: detail, keycap: i < 26 ? String.fromCharCode(65 + i) : String(i + 1),
    }))} value={value} onChange={onChange} />
  );
}

type Draft = Record<string, string | string[]>;

function available(field: FormField, draft: Draft) {
  return (field.options ?? []).filter(({ requires }) => {
    if (!requires) return true;
    const parent = draft[requires.field];
    return !parent || (typeof parent === 'string' && requires.values.includes(parent));
  });
}

export function updateDraft(fields: FormField[], draft: Draft, id: string, value: string | string[]) {
  const next = { ...draft, [id]: value };
  for (const field of fields) {
    if (!field.options?.some(option => option.requires?.field === id)) continue;
    const previous = next[field.id];
    const allowed = available(field, next).map(option => option.id);
    if (Array.isArray(previous)) next[field.id] = previous.filter(key => allowed.includes(key));
    else if (previous && !allowed.includes(previous)) delete next[field.id];
  }
  return next;
}

function submission(fields: FormField[], draft: Draft, action: 'submit' | 'revise') {
  const values: FormAnswers = {};
  for (const field of fields) {
    const value = draft[field.id];
    if (value == null || (typeof value === 'string' ? !value.trim() : !value.length)) continue;
    values[field.id] = field.type === 'number' ? Number(value) : value;
  }
  try {
    return JSON.stringify({ action, values: formAnswers(fields, values) });
  } catch {
    return undefined;
  }
}

function Field({ field, draft, onChange }: {
  field: FormField; draft: Draft; onChange: (value: string | string[]) => void;
}) {
  const id = useId();
  const value = draft[field.id] ?? '';
  const label = field.label + (field.optional ? '（可选）' : '');
  if (field.type === 'single' || field.type === 'multi') {
    const options = available(field, draft);
    const checked = Array.isArray(value) ? value : [];
    return (
      <fieldset>
        <legend>{label}</legend>
        {field.type === 'single' ? (
          <RadioOptions options={options} value={String(value)} onChange={onChange} />
        ) : (
          <div className="question-form__checks">
            {options.map(option => (
              <div key={option.id}>
                <RoppoCheckbox label={option.label} checked={checked.includes(option.id)}
                  onChange={next => onChange(next ? [...checked, option.id] : checked.filter(v => v !== option.id))} />
                {option.detail && <small>{option.detail}</small>}
              </div>
            ))}
          </div>
        )}
      </fieldset>
    );
  }
  const numeric = field.type === 'number';
  const invalid = numeric && value !== '' && (Number(value) < (field.min ?? -Infinity) || Number(value) > (field.max ?? Infinity));
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <RoppoInput type={numeric ? 'number' : 'text'} rows={numeric ? undefined : 3}
        placeholder={field.placeholder ?? (numeric ? '输入数值' : '输入答复')} clearable={numeric}
        inputProps={{ id, ...(numeric ? { min: field.min, max: field.max, step: 'any', inputMode: 'decimal' } : { maxLength: 4000 }) }}
        value={String(value)} onChange={onChange} />
      {invalid && <span role="alert">请输入 {field.min} 到 {field.max} 之间的数值。</span>}
    </div>
  );
}

type Props = {
  title: string;
  form: FormView;
  disabled?: boolean;
  error?: string;
  onAnswer: (answer: string) => Promise<void>;
  renderDetails: (text: string) => ReactNode;
};

const buttonStyle = { whiteSpace: 'normal', overflowWrap: 'anywhere', height: 'auto', minHeight: 34, paddingBlock: 6 } as const;

export function QuestionFields({ title, form, disabled, error, onAnswer, renderDetails }: Props) {
  const [primary, setPrimary] = useState<Draft>({});
  const [secondary, setSecondary] = useState<Draft>({});
  const [editing, setEditing] = useState(false);
  const actions = useRef<HTMLElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) actions.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    wasEditing.current = editing;
  }, [editing]);

  const alternate = editing ? form.secondary : undefined;
  const fields = alternate?.fields ?? form.fields;
  const draft = alternate ? secondary : primary;
  const setDraft = alternate ? setSecondary : setPrimary;
  const answer = submission(fields, draft, alternate ? 'revise' : 'submit');
  const tooLong = !!answer && answer.length > 8000;

  return (
    <section className="conversation-question question-form" aria-label={title}>
      <header>{title}</header>
      {form.description && <p>{form.description}</p>}
      {form.details && <RoppoAccordion initialOpen={false} items={[{
        id: 'details', title: form.details.title,
        content: <div className="question-form__report clean-scroll">{renderDetails(form.details.text)}</div>,
      }]} />}
      <fieldset className="question-form__body" disabled={disabled}>
        {!alternate && form.unavailable ? <p role="status">{form.unavailable}</p> : fields.map(field => (
          <Field key={field.id} field={field} draft={draft}
            onChange={value => setDraft(previous => updateDraft(fields, previous, field.id, value))} />
        ))}
        {(error || tooLong) && <span role="alert">{error || '答复过长，请精简后提交。'}</span>}
        <footer ref={actions} className="question-form__actions">
          {alternate ? (
            <RoppoButton style={buttonStyle} variant="ghost" disabled={disabled} onClick={() => setEditing(false)}>返回</RoppoButton>
          ) : <>
            {form.stopLabel && <RoppoButton style={buttonStyle} variant="ghost" disabled={disabled}
              onClick={() => void onAnswer(JSON.stringify({ action: 'stop' }))}>{form.stopLabel}</RoppoButton>}
            {form.secondary && <RoppoButton style={buttonStyle} variant="secondary" disabled={disabled}
              onClick={() => setEditing(true)}>{form.secondary.label}</RoppoButton>}
          </>}
          {(alternate || !form.unavailable) && <RoppoButton style={buttonStyle} variant="primary"
            disabled={disabled || tooLong || !answer} onClick={() => answer && void onAnswer(answer)}>
            {alternate?.submitLabel ?? form.submitLabel ?? '提交答复'}
          </RoppoButton>}
        </footer>
      </fieldset>
    </section>
  );
}
