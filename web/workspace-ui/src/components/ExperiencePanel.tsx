import { useState } from 'react';
import { BookOpen, CodeXml, FileClock, Lightbulb, LockKeyhole, Pause, RotateCcw, Trash2 } from 'lucide-react';
import { command, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { RoppoAccordion, RoppoButton } from './ui/RoppoPrimitives';
import { WorkConfirm, WorkDetail, WorkEmpty, WorkField, WorkList, WorkSetting, useWorkDate, useWorkResource, type WorkScope } from './WorkPanel';

type Item = {
  id: string;
  parent?: string;
  scope?: string;
  effectiveFrom?: string;
  revises?: string;
  latestTrial?: {
    mode?: 'program' | 'question';
    basis?: 'user_example' | 'self_test' | 'model_review' | 'unrated';
    against?: { id: string; kind: 'method' | 'suggestion' | 'case' };
  };
  when: string;
  method: string;
  exception: string;
  program?: string;
  versioned?: boolean;
  supersedes?: string[];
  inspected: number;
  paused: boolean;
  locked: boolean;
  offered: number;
  executions: number;
  choices: string[];
  trials: string[];
  at: number;
  evidence: { from: string; excerpt: string };
};
type Library = { version: string; learning: boolean; applying: boolean; items: Item[] };
type Action = 'learning' | 'applying' | 'pause' | 'restore' | 'unlock' | 'lock' | 'clear';

const verdict: Record<string, string> = {
  untested: '证据不足，暂不判定', both: '两边都匹配', neither: '两边都不匹配',
  with: '仅本条匹配', without: '仅对照组匹配',
};

export function useExperience(scope: WorkScope | undefined, active: boolean) {
  const path = scope && threadPath(scope.conversationId, '/experience');
  const resource = useWorkResource<{ library?: Library }>(path, scope?.version ?? '', active);
  const library = resource.data?.library;

  function change(action: Action, id?: string, enabled?: boolean) {
    if (!path || !library) return;
    void resource.save(action, () => command(path, { action, id, enabled, version: library.version }, 'PATCH'));
  }

  return { ...resource, library, change };
}

type Experience = ReturnType<typeof useExperience>;

export function ExperienceSettings({ resource }: { resource: Experience }) {
  const { library, pending, change } = resource;
  const [clearing, setClearing] = useState<string>();
  const t = useUiText();
  if (!library) return null;

  return <>
    <WorkSetting label={t('学习新经验')} description={t('从私聊和任务中总结新方法。')}
      checked={library.learning} disabled={!!pending}
      onChange={() => change('learning', undefined, !library.learning)} />
    <WorkSetting label={t('参考已有经验')} description={t('处理新任务时可沿用过去的做法。')}
      checked={library.applying} disabled={!!pending}
      onChange={() => change('applying', undefined, !library.applying)} />
    {!!library.items.length && <div className="work-clear">
      <RoppoButton variant="ghost" icon={<Trash2 size={15} />} disabled={!!pending}
        onClick={() => setClearing(library.version)}>{t('清空工作经验')}</RoppoButton>
      {clearing === library.version && <WorkConfirm title={t('清空这位助理的工作经验？')} action={t('确认清空')}
        onCancel={() => setClearing(undefined)} onConfirm={() => { setClearing(undefined); change('clear'); }}>
        {t('所有经验、自建方法和试验记录都会永久删除。原始对话会保留。')}
      </WorkConfirm>}
    </div>}
  </>;
}

function ExperienceDetails({ item, resource }: { item: Item; resource: Experience }) {
  const { library, pending, change } = resource;
  const t = useUiText();
  const parent = library?.items.find(v => v.id === item.parent);
  const replaced = library?.items.filter(v => item.supersedes?.includes(v.id)) ?? [];
  const latest = item.trials.at(-1);
  const trial = item.latestTrial;
  const baseline = trial?.against;
  const comparison = baseline?.kind === 'case' ? t('原始案例')
    : baseline ? library?.items.find(v => v.id === baseline.id)?.method ?? t('历史版本')
    : t('未提供经验的回答');
  const opinion: Record<string, string> = {
    with: '盲评倾向本条', without: '盲评倾向对照组', both: '盲评认为两组都符合', neither: '盲评认为两组都不符合',
  };
  const basis = trial?.basis === 'user_example' ? '按你提供的样例运行，仅代表这次结果。'
    : trial?.basis === 'model_review' ? '由独立模型会话盲评，仍可能出错。'
    : trial?.basis === 'unrated' ? '只记录两组输出的差异。' : '参考答案由助理提供，未经独立验证。';
  const metrics: [string, number][] = [
    ['提供', item.offered], ['查看', item.inspected], ['主动采用', item.choices.filter(c => c === 'use').length],
    ['拒绝', item.choices.filter(c => c === 'reject').length], ['试验', item.trials.length], ['运行', item.executions],
  ];
  const used = metrics.filter(([, count]) => count > 0);
  const changed = parent && (parent.when !== item.when || parent.method !== item.method ||
    parent.exception !== item.exception || parent.program !== item.program);
  if (item.paused && !used.length && !item.program && !changed && !replaced.length) return null;

  return <RoppoAccordion revealOnOpen initialOpen={false} items={[{
    id: 'details', title: t('更多详情'),
    content: <div className="work-history">
      {!item.paused && <WorkSetting label={t('锁定这条经验')} description={t('锁定后，助理不会自动停用这条经验。')}
        checked={item.locked} disabled={!!pending} onChange={() => change(item.locked ? 'unlock' : 'lock', item.id)} />}
      {!!used.length && <WorkField label={t('使用与试验记录')}>
        <dl className="work-metrics">{used.map(([name, count]) =>
          <div key={name}><dt>{t(name)}</dt><dd>{count}</dd></div>)}</dl>
      </WorkField>}
      {latest && <WorkField label={t(trial?.mode === 'program' ? '最近一次运行对照' : '最近一次模拟')}>
        {t((trial?.basis === 'model_review' ? opinion[latest] : verdict[latest]) ?? '证据不足，暂不判定')}
        <p>{t('对照组')} · {comparison}</p><p>{t(basis)}</p>
      </WorkField>}
      {item.revises && item.revises !== item.parent && <WorkField label={t('修订对象')}>
        {library?.items.find(v => v.id === item.revises)?.method ?? t('历史版本')}
      </WorkField>}
      {replaced.map(v => <WorkField key={v.id} label={t('曾提出停用')}>{v.method}</WorkField>)}
      {item.program && <WorkField label={t('程序')}>
        <p>{t('创建时通过了助理提供的样例。')}</p><pre>{item.program}</pre>
      </WorkField>}
      {changed && parent && <>
        {parent.when !== item.when && <WorkField label={t('原适用条件')}>{parent.when}</WorkField>}
        {parent.method !== item.method && <WorkField label={t('原方法')}>{parent.method}</WorkField>}
        {parent.exception !== item.exception && <WorkField label={t('原例外')}>{parent.exception}</WorkField>}
        {parent.program !== item.program && (parent.program
          ? <WorkField label={t('原程序')}><pre>{parent.program}</pre></WorkField>
          : <p>{t('本版新增可执行程序')}</p>)}
      </>}
    </div>,
  }]} />;
}

export function ExperiencePanel({ resource, openSettings }: { resource: Experience; openSettings: () => void }) {
  const { library, pending, change } = resource;
  const t = useUiText();
  const date = useWorkDate();
  const paused = !library || (library.learning && library.applying) ? undefined
    : t(!library.learning && !library.applying ? '学习和参考经验已关闭'
      : !library.learning ? '学习新经验已关闭' : '参考已有经验已关闭');

  function meta(item: Item) {
    const Icon = item.program ? CodeXml : item.versioned ? BookOpen : Lightbulb;
    return <>
      <span><Icon size={14} />{t(item.program ? '工具' : item.versioned ? '方法' : '建议')}</span>
      {item.paused ? <span><Pause size={13} />{t('已停用')}</span> :
        item.locked ? <span><LockKeyhole size={13} />{t('已锁定')}</span> : null}
    </>;
  }

  return <WorkList title={t('工作经验')} items={library?.items ?? []} resource={resource}
    getId={item => item.id} getTitle={item => item.method} getMeta={meta}
    getSearch={item => [item.method, item.when, item.exception, item.scope, item.effectiveFrom, item.evidence.excerpt].join(' ')}
    empty={library
      ? <WorkEmpty icon={BookOpen} title={t('还没有工作经验')}>{t('助理在私聊中总结的方法和建议会保存在这里。')}</WorkEmpty>
      : <WorkEmpty icon={BookOpen} title={t('此助理未启用工作经验')}>{t('仅开启个人学习的具名助理可以使用此功能。')}</WorkEmpty>}
    paused={paused} openSettings={openSettings}>
    {item => <WorkDetail title={item.method} meta={<>{meta(item)}<span>{date(item.at)}</span></>}
      actions={item.paused
        ? <RoppoButton disabled={!!pending} icon={<RotateCcw size={15} />} onClick={() => change('restore', item.id)}>
          {t('恢复并锁定')}
        </RoppoButton>
        : <RoppoButton variant="outline" disabled={!!pending} icon={<Pause size={14} />}
          onClick={() => change('pause', item.id)}>{t('停用')}</RoppoButton>}>
      {item.scope && <WorkField label={t('适用范围')}>{item.scope}</WorkField>}
      {item.effectiveFrom && <WorkField label={t('生效条件')}>{item.effectiveFrom}</WorkField>}
      <WorkField label={t('适用条件')}>{item.when}</WorkField>
      <WorkField label={t('例外情况')}>{item.exception}</WorkField>
      <blockquote>
        <div><FileClock size={15} />{t(item.evidence.from === 'past_request' ? '当时的请求' : '助理记录，未经独立核实')}</div>
        {item.evidence.excerpt}
      </blockquote>
      <ExperienceDetails item={item} resource={resource} />
    </WorkDetail>}
  </WorkList>;
}
