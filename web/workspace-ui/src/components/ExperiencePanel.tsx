import { useState } from 'react';
import { BookOpen, ChartNoAxesColumn, CodeXml, FileClock, History, Lightbulb, LockKeyhole, LockKeyholeOpen, Pause, RotateCcw, Trash2 } from 'lucide-react';
import { command, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { RoppoAccordion, RoppoButton, type AccordionEntry } from './ui/RoppoPrimitives';
import { WorkConfirm, WorkDetail, WorkEmpty, WorkField, WorkList, WorkSetting, useWorkDate, useWorkResource, type WorkScope } from './WorkPanel';

type Item = {
  id: string;
  parent?: string;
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
  untested: '未设参考答案', both: '两边都匹配', neither: '两边都不匹配',
  with: '只在提供建议时匹配', without: '只在隐藏建议时匹配',
};

function ExperienceHistory({ item, items }: { item: Item; items: Item[] }) {
  const t = useUiText();
  const parent = items.find(v => v.id === item.parent);
  const replaced = items.filter(v => item.supersedes?.includes(v.id));
  const latest = item.trials.at(-1);
  const metrics: [string, number][] = [
    ['提供', item.offered], ['查看', item.inspected], ['主动采用', item.choices.filter(c => c === 'use').length],
    ['拒绝', item.choices.filter(c => c === 'reject').length], ['试验', item.trials.length], ['运行', item.executions],
  ];
  const sections: AccordionEntry[] = [];
  if (item.program) sections.push({
    id: 'program', title: t('查看程序'), icon: <CodeXml size={16} />,
    content: <><p>{t('仅通过助理自测，未经独立验证。')}</p><pre>{item.program}</pre></>,
  });
  if (item.versioned || replaced.length) sections.push({
    id: 'versions', title: t('版本与变更'), icon: <History size={16} />,
    content: <div className="work-history">
      {item.versioned && <p>{t('当前版本')} <code>{item.id.slice(0, 8)}</code>
        {item.parent && <> · {t('源自')} <code>{item.parent.slice(0, 8)}</code></>}</p>}
      {replaced.map(v => <WorkField key={v.id} label={t('曾提出停用')}>{v.method}</WorkField>)}
      {parent && <>
        {parent.when !== item.when && <WorkField label={t('原适用条件')}>{parent.when}</WorkField>}
        {parent.method !== item.method && <WorkField label={t('原方法')}>{parent.method}</WorkField>}
        {parent.exception !== item.exception && <WorkField label={t('原例外')}>{parent.exception}</WorkField>}
        {parent.program !== item.program && (parent.program
          ? <WorkField label={t('原程序')}><pre>{parent.program}</pre></WorkField>
          : <p>{t('本版新增可执行程序')}</p>)}
      </>}
    </div>,
  });
  sections.push({
    id: 'usage', title: t('使用与试验记录'), icon: <ChartNoAxesColumn size={16} />,
    content: <>
      {metrics.some(([, count]) => count > 0)
        ? <dl className="work-metrics">{metrics.map(([name, count]) =>
          <div key={name}><dt>{t(name)}</dt><dd>{count}</dd></div>)}</dl>
        : <p>{t('还没有使用记录。')}</p>}
      {latest && <WorkField label={t('最近一次模拟')}>
        {t(verdict[latest] ?? '未设参考答案')}<p>{t('参考答案由助理提供，未经独立验证。')}</p>
      </WorkField>}
    </>,
  });
  return <RoppoAccordion revealOnOpen initialOpen={false} items={sections} />;
}

export function ExperiencePanel({ conversationId, version }: WorkScope) {
  const path = threadPath(conversationId, '/experience');
  const resource = useWorkResource<{ library?: Library }>(path, version);
  const { data, pending, save } = resource;
  const library = data?.library;
  const [clearing, setClearing] = useState<string>();
  const t = useUiText();
  const date = useWorkDate();

  function change(action: Action, id?: string, enabled?: boolean) {
    if (!library) return;
    setClearing(undefined);
    void save(action, () => command(path, { action, id, enabled, version: library.version }, 'PATCH'));
  }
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
    getSearch={item => [item.method, item.when, item.exception, item.evidence.excerpt].join(' ')}
    empty={library
      ? <WorkEmpty icon={BookOpen} title={t('还没有工作经验')}>{t('助理在私聊中总结的方法和建议会保存在这里。')}</WorkEmpty>
      : <WorkEmpty icon={BookOpen} title={t('此助理未启用工作经验')}>{t('仅开启个人学习的具名助理可以使用此功能。')}</WorkEmpty>}
    settings={library && <>
      <WorkSetting label={t('学习新经验')} checked={library.learning} disabled={!!pending}
        onChange={() => change('learning', undefined, !library.learning)} />
      <WorkSetting label={t('参考已有经验')} checked={library.applying} disabled={!!pending}
        onChange={() => change('applying', undefined, !library.applying)} />
      <div className="work-library-note">
        <p>{t('仅供这位助理私下使用。删除来源后，相关经验也会失效。')}</p>
        <RoppoButton size="icon" variant="ghost" title={t('清空工作经验')} icon={<Trash2 size={15} />}
          disabled={!!pending || !library.items.length} onClick={() => setClearing(library.version)} />
      </div>
      {clearing === library.version && <WorkConfirm title={t('清空这位助理的工作经验？')} action={t('确认清空')}
        onCancel={() => setClearing(undefined)} onConfirm={() => change('clear')}>
        {t('所有经验、自建方法和试验记录都会永久删除。原始对话会保留。')}
      </WorkConfirm>}
    </>}>
    {item => <WorkDetail title={item.method} meta={<>{meta(item)}<span>{date(item.at)}</span></>}
      actions={item.paused
        ? <RoppoButton disabled={!!pending} icon={<RotateCcw size={15} />} onClick={() => change('restore', item.id)}>
          {t('恢复并锁定')}
        </RoppoButton>
        : <>
          <RoppoButton variant="outline" disabled={!!pending} icon={<Pause size={14} />}
            onClick={() => change('pause', item.id)}>{t('停用')}</RoppoButton>
          <RoppoButton variant={item.locked ? 'secondary' : 'primary'} disabled={!!pending}
            icon={item.locked ? <LockKeyholeOpen size={15} /> : <LockKeyhole size={15} />}
            title={t('锁定后，助理不会自动停用这条经验。')}
            onClick={() => change(item.locked ? 'unlock' : 'lock', item.id)}>{t(item.locked ? '解锁' : '锁定')}</RoppoButton>
        </>}>
      <WorkField label={t('适用条件')}>{item.when}</WorkField>
      <WorkField label={t('例外情况')}>{item.exception}</WorkField>
      <blockquote>
        <div><FileClock size={15} />{t(item.evidence.from === 'past_request' ? '当时的请求' : '助理记录，未经独立核实')}</div>
        {item.evidence.excerpt}
      </blockquote>
      <ExperienceHistory item={item} items={library?.items ?? []} />
    </WorkDetail>}
  </WorkList>;
}
