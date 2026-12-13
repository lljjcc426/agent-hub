import { ChevronRight, Download, FileText } from 'lucide-react';
import type { WorkflowResult } from '../live/contracts';
import { sizeLabel } from '../live/projection';
import './workflow-results.css';

const states: Record<string, string> = {
  passed: '已完成', waiting_approval: '等待审批', failed: '运行失败', paused: '已暂停',
  uncertain: '结果待确认', cancelled: '已取消', running: '运行中',
};

function OutputFiles({ files }: { files: WorkflowResult['files'] }) {
  if (!files.length) return null;
  return <ul className="workflow-run-files" aria-label="输出文件">
    {files.map(file => <li key={file.url}>
      <a href={file.url} download={file.name} aria-label={'下载 ' + file.name}>
        <FileText size={16} aria-hidden="true" />
        <span>{file.name}<small>{sizeLabel(file.size)}</small></span>
        <Download size={15} aria-hidden="true" />
      </a>
    </li>)}
  </ul>;
}

export function WorkflowRunResult({ results, trial }: { results: WorkflowResult[]; trial: boolean }) {
  if (!results.length) return null;
  const attemptLabel = trial ? '试跑' : '运行';
  const summary = results.length > 1
    ? attemptLabel + '记录（' + results.length + ' 次）'
    : results[0].name + ' · ' + (trial && results[0].state === 'passed' ? '试跑通过' : states[results[0].state]);
  return <section className="workflow-run-result" aria-label={attemptLabel + '结果'}>
    {!trial && <OutputFiles files={results.flatMap(result => result.files)} />}
    <details className="workflow-run-details">
      <summary><ChevronRight size={14} aria-hidden="true" />{summary}</summary>
      <ul className="workflow-run-attempts">
        {results.map(result => <li key={result.id}>
          <div>{states[result.state]}{result.durationMs !== undefined && (
            <span> · {result.durationMs < 1000 ? result.durationMs + ' 毫秒' : (result.durationMs / 1000).toFixed(1) + ' 秒'}</span>
          )}</div>
          <code title="运行 ID">{result.id}</code>
          {result.error && <p>{result.error}</p>}
          {trial && <OutputFiles files={result.files} />}
        </li>)}
      </ul>
    </details>
  </section>;
}
