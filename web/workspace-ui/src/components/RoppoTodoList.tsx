import { useId, useMemo, useState } from 'react';
import { Check, ChevronDown, Circle, CirclePause, GitFork, ListChecks, LoaderCircle } from 'lucide-react';
import { todoLevels, type TodoPlan } from '../../../shared/todo-model';
import './roppo-todo-list.css';

const status = {
  pending: { icon: Circle, label: '待执行' },
  running: { icon: LoaderCircle, label: '执行中' },
  completed: { icon: Check, label: '已完成' },
  blocked: { icon: CirclePause, label: '受阻' },
  unfinished: { icon: CirclePause, label: '未完成' },
};

function describeProgress(todo: TodoPlan) {
  const completed = new Set(todo.steps.filter(step => step.state === 'completed').map(step => step.id));
  const running = todo.live ? todo.steps.filter(step => step.state === 'running') : [];
  if (running.length) {
    const names = running.slice(0, 2).map(step => step.title).join(' · ');
    const tail = running.length > 2 ? ` +${running.length - 2}` : '';
    return { count: completed.size, running: true,
      text: (running.length > 1 ? '并行 · ' : '') + names + tail,
      detail: '执行中 · ' + running.map(step => step.title).join('、') };
  }
  const unfinished = todo.steps.find(step => step.state === 'running');
  const next = todo.steps.find(step => step.state === 'pending' && step.after?.every(id => completed.has(id)) !== false);
  const blocked = todo.steps.find(step => step.state === 'blocked');
  const waiting = todo.steps.find(step => step.state === 'pending');
  const item = unfinished ?? next ?? blocked ?? waiting;
  const prefix = unfinished ? '未完成' : next ? '下一步' : blocked ? '受阻' : '等待前置任务';
  const text = item ? prefix + ' · ' + item.title : '已完成';
  return { count: completed.size, running: false, text, detail: text };
}

export function RoppoTodoList({ todo, label = '任务清单', initiallyOpen = false }: {
  todo: TodoPlan;
  label?: string;
  initiallyOpen?: boolean;
}) {
  const listId = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const total = todo.steps.length;
  const progress = describeProgress(todo);
  const levels = useMemo(() => todoLevels(todo.steps), [todo.steps]);
  const titles = useMemo(() => new Map(todo.steps.map(step => [step.id, step.title])), [todo.steps]);

  const renderStep = (step: TodoPlan['steps'][number]) => {
    const state = step.state === 'running' && !todo.live ? 'unfinished' : step.state;
    const { icon: Icon, label } = status[state];
    const dependencies = step.after?.flatMap(id => titles.get(id) ?? []);
    return (
      <li className="roppo-todo__item" key={step.id} data-state={state}>
        <span className="roppo-todo__status-icon" aria-hidden="true"><Icon className={state === 'running' ? 'roppo-todo__spinner' : undefined} size={13} strokeWidth={2} /></span>
        <span className="roppo-todo__task" title={dependencies?.length ? '前置任务 · ' + dependencies.join('、') : undefined}>
          {step.title}
        </span>
        <span className="roppo-todo__state">{label}</span>
      </li>
    );
  };

  return (
    <section className="roppo-todo" aria-label={label}>
      <button
        className="roppo-todo__header"
        type="button"
        aria-label={`${label}，已完成 ${progress.count} 项，共 ${total} 项${open ? '' : '，' + progress.detail}`}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(value => !value)}
      >
        <ListChecks size={13} className="roppo-todo__list-icon" aria-hidden="true" />
        <span className="roppo-todo__title">{label}</span>
        <span className="roppo-todo__summary" title={open ? undefined : progress.detail} aria-hidden="true">
          {progress.running && <LoaderCircle size={12} className="roppo-todo__spinner" />}
          <span>{progress.text}</span>
        </span>
        <span className="roppo-todo__count">{progress.count}/{total}</span>
        <ChevronDown className="roppo-todo__chevron" size={13} aria-hidden="true" />
      </button>
      <div id={listId} className="roppo-todo__disclosure" data-open={open} aria-hidden={!open}>
        <div className="roppo-todo__clip">
          <ol className="roppo-todo__items clean-scroll">
            {levels.map(level => level.length === 1 ? renderStep(level[0]!) : (
              <li className="roppo-todo__parallel" key={'parallel:' + level[0]!.id}>
                <div className="roppo-todo__parallel-label"><GitFork size={12} aria-hidden="true" />可并行</div>
                <ol className="roppo-todo__parallel-items">{level.map(renderStep)}</ol>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
