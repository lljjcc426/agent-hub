import { useMemo, useState } from 'react';
import {
  AlignJustify,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  GitCompareArrows,
} from 'lucide-react';
import type { WorkerFilePatch } from '../../../src/chat.ts';
import type { Localize } from '../composer-commands.tsx';
import type { ChangedFile, DiffTarget, WorkerReport, WorkerReports } from '../worker-report-groups.ts';
import { useWorkerDiffPreference } from '../worker-diff-preference.ts';
import { useSpotlight } from './use-spotlight.ts';

type DiffRow = {
  sign: string;
  oldNum?: number;
  newNum?: number;
  oldText: string;
  newText: string;
  header?: string;
};

function buildRows(file: WorkerFilePatch): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const hunk of file.hunks) {
    if (hunk.header) {
      rows.push({ sign: '@', oldText: hunk.header, newText: hunk.header, header: hunk.header });
    }
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const raw of hunk.lines) {
      const sign = raw.charAt(0);
      const text = raw.slice(1);
      if (sign === '-') {
        rows.push({ sign: '-', oldNum: oldLine++, oldText: text, newText: '' });
      } else if (sign === '+') {
        rows.push({ sign: '+', newNum: newLine++, oldText: '', newText: text });
      } else {
        rows.push({ sign: ' ', oldNum: oldLine++, newNum: newLine++, oldText: text, newText: text });
      }
    }
  }
  return rows;
}

function buildSplitPairs(rows: DiffRow[]) {
  const pairs: { left?: DiffRow; right?: DiffRow; header?: string }[] = [];
  let delBuf: DiffRow[] = [];
  let addBuf: DiffRow[] = [];
  const flush = () => {
    const count = Math.max(delBuf.length, addBuf.length);
    for (let i = 0; i < count; i++) {
      pairs.push({ left: delBuf[i], right: addBuf[i] });
    }
    delBuf = [];
    addBuf = [];
  };
  for (const row of rows) {
    if (row.header) {
      flush();
      pairs.push({ header: row.header });
    } else if (row.sign === '-') {
      delBuf.push(row);
    } else if (row.sign === '+') {
      addBuf.push(row);
    } else {
      flush();
      pairs.push({ left: row, right: row });
    }
  }
  flush();
  return pairs;
}

function toUnifiedPatch(file: WorkerFilePatch) {
  return [
    `diff --git a/${file.path} b/${file.path}`,
    `--- a/${file.path}`,
    `+++ b/${file.path}`,
    ...file.hunks.flatMap((h) => [h.header ?? `@@ -${h.oldStart} +${h.newStart} @@`, ...h.lines]),
  ].join('\n');
}

function FilePatchSection({
  change,
  defaultExpanded,
  maxPreviewRows,
  onInspect,
  L,
}: {
  change: ChangedFile;
  defaultExpanded: boolean;
  maxPreviewRows?: number;
  onInspect?: () => void;
  L: Localize;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [split, setSplit] = useState(false);
  const [versionIndex, setVersionIndex] = useState(change.versions.length - 1);
  const [copied, setCopied] = useState(false);

  const safeIdx = Math.min(versionIndex, change.versions.length - 1);
  const file = change.versions[safeIdx]!;
  const added =
    file.added ?? file.hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith('+')).length, 0);
  const removed =
    file.removed ?? file.hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith('-')).length, 0);

  const allRows = useMemo(() => buildRows(file), [file]);
  const visibleRows = maxPreviewRows ? allRows.slice(0, maxPreviewRows) : allRows;
  const splitPairs = useMemo(() => (split ? buildSplitPairs(visibleRows) : []), [split, visibleRows]);

  const copyPatch = async () => {
    try {
      await navigator.clipboard.writeText(toUnifiedPatch(file));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  return (
    <div style={{ borderTop: '1px solid var(--lum-rim)' }}>
      <div className="ah-patch-inline-head">
        <button
          type="button"
          className="ah-patch-file-btn"
          title={L('Open full diff in workbench · ', '在右侧工作台打开完整差异 · ') + file.path}
          onClick={onInspect ?? (() => setExpanded((v) => !v))}
        >
          <FileCode2 size={15} style={{ color: 'var(--lum-blue)', flexShrink: 0 }} />
          <span
            className="ah-patch-filename"
            style={{ fontFamily: 'var(--lum-font-mono)', fontSize: 12.5, fontWeight: 580 }}
          >
            {file.path}
          </span>
          {onInspect && <ExternalLink size={12} style={{ color: 'var(--lum-ink-tertiary)', flexShrink: 0 }} />}
          <span
            className="tabular"
            style={{ fontFamily: 'var(--lum-font-mono)', fontSize: 11.5, display: 'inline-flex', gap: 5, marginLeft: 4 }}
          >
            {added > 0 && <span style={{ color: 'var(--lum-emerald)', fontWeight: 620 }}>+{added}</span>}
            {removed > 0 && <span style={{ color: 'var(--lum-rose)', fontWeight: 620 }}>−{removed}</span>}
          </span>
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {change.versions.length > 1 && (
            <button
              type="button"
              className="lg-pill-btn tabular"
              style={{ padding: '4px 9px', fontSize: 11 }}
              title={L('Switch patch version', '切换改动版本')}
              onClick={() => setVersionIndex((v) => (v + 1) % change.versions.length)}
            >
              v{safeIdx + 1}/{change.versions.length}
            </button>
          )}
          <button
            type="button"
            className="lg-pill-btn"
            style={{ padding: '4px 9px', fontSize: 11.5 }}
            aria-pressed={split}
            onClick={() => {
              setSplit((v) => !v);
              if (!expanded) setExpanded(true);
            }}
          >
            {split ? <AlignJustify size={12} /> : <Columns2 size={12} />}
            <span>{split ? L('Unified', '行内') : L('Split', '并排')}</span>
          </button>
          <button
            type="button"
            className="lg-pill-btn"
            style={{ padding: '4px 7px' }}
            aria-label={L('Copy patch', '复制补丁')}
            title={copied ? L('Copied', '已复制') : L('Copy patch', '复制补丁')}
            onClick={() => void copyPatch()}
          >
            {copied ? <Check size={12} style={{ color: 'var(--lum-emerald)' }} /> : <Copy size={12} />}
          </button>
          <button
            type="button"
            className="lg-pill-btn"
            style={{ padding: '4px 7px' }}
            aria-expanded={expanded}
            aria-label={L('Toggle diff preview', '展开或收起差异')}
            onClick={() => setExpanded((v) => !v)}
          >
            <ChevronDown size={14} className={`trace-chevron ${expanded ? 'is-open' : ''}`} />
          </button>
        </div>
      </div>

      <div className="ah-fold" data-open={expanded}>
        <div>
          {split ? (
            <div className="ah-diff-grid-split" dir="ltr">
              {splitPairs.map((pair, idx) =>
                pair.header ? (
                  <div key={idx} className="ah-diff-hunk" style={{ gridColumn: '1 / -1' }}>
                    {pair.header}
                  </div>
                ) : (
                  <div key={idx} style={{ display: 'contents' }}>
                    <div className={`ah-diff-cell ${pair.left?.sign === '-' ? 'is-del' : ''}`}>
                      <span style={{ opacity: 0.48, marginRight: 8 }}>{pair.left?.oldNum ?? ' '}</span>
                      {pair.left?.oldText ?? ''}
                    </div>
                    <div
                      className={`ah-diff-cell ${pair.right?.sign === '+' ? 'is-add' : ''}`}
                      style={{ borderRight: 'none' }}
                    >
                      <span style={{ opacity: 0.48, marginRight: 8 }}>{pair.right?.newNum ?? ' '}</span>
                      {pair.right?.newText ?? ''}
                    </div>
                  </div>
                ),
              )}
            </div>
          ) : (
            <div className="ah-diff-unified" dir="ltr">
              {visibleRows.map((row, idx) =>
                row.header ? (
                  <div key={idx} className="ah-diff-hunk">
                    {row.header}
                  </div>
                ) : (
                  <div
                    key={idx}
                    className={`gate-diff-line ${
                      row.sign === '+' ? 'is-add' : row.sign === '-' ? 'is-del' : ''
                    }`}
                  >
                    <span className="tabular" style={{ opacity: 0.46, width: 22, flexShrink: 0, textAlign: 'right' }}>
                      {row.oldNum ?? ''}
                    </span>
                    <span className="tabular" style={{ opacity: 0.46, width: 22, flexShrink: 0, textAlign: 'right' }}>
                      {row.newNum ?? ''}
                    </span>
                    <span style={{ width: 12, flexShrink: 0, fontWeight: 700 }}>{row.sign}</span>
                    <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {row.sign === '-' ? row.oldText : row.newText}
                    </span>
                  </div>
                ),
              )}
              {maxPreviewRows && allRows.length > maxPreviewRows && onInspect && (
                <button
                  type="button"
                  onClick={onInspect}
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: '6px 12px',
                    fontSize: 11.5,
                    color: 'var(--lum-blue)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontWeight: 560,
                  }}
                >
                  {L(`View all ${allRows.length} lines in workbench →`, `在右侧工作台查看全部 ${allRows.length} 行差异 →`)}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SingleDiffReportCard({
  report,
  full,
  openAgent,
  inspect,
  L,
}: {
  report: WorkerReport;
  full?: boolean;
  openAgent?: (id: string) => void;
  inspect?: (target: DiffTarget) => void;
  L: Localize;
}) {
  const spotlight = useSpotlight();
  const totalVersions = report.files.reduce((sum, f) => sum + f.versions.length, 0);

  return (
    <section
      className="lg-glass lg-spotlight ah-diff-card"
      aria-label={`${report.label} · ${L('File changes', '文件改动')}`}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <header className="ah-card-kicker-head">
        <GitCompareArrows size={15} style={{ color: 'var(--lum-blue)' }} />
        <button
          type="button"
          onClick={() => openAgent?.(report.workerId)}
          style={{
            border: 0,
            background: 'transparent',
            padding: 0,
            color: 'inherit',
            font: 'inherit',
            cursor: openAgent ? 'pointer' : 'default',
          }}
        >
          {L(
            `${report.label} changed ${report.files.length} file${report.files.length > 1 ? 's' : ''}`,
            `${report.label} 改动了 ${report.files.length} 个文件`,
          )}
        </button>
        <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 480, color: 'var(--lum-ink-tertiary)' }}>
          {L(`${totalVersions} revision${totalVersions > 1 ? 's' : ''}`, `${totalVersions} 个版本`)}
        </span>
      </header>

      {report.files.map((change, idx) => (
        <FilePatchSection
          key={change.path}
          change={change}
          defaultExpanded={full ? true : idx === 0}
          maxPreviewRows={full ? undefined : 14}
          onInspect={inspect ? () => inspect({ group: report.messageId, path: change.path }) : undefined}
          L={L}
        />
      ))}
    </section>
  );
}

/**
 * Ported Lumina WorkerFileDiffCard connected directly to real Roppo WorkerReports.
 */
export function WorkerFileDiffCard({
  reports,
  openAgent,
  inspect,
  full = false,
  L,
}: {
  reports: WorkerReports;
  openAgent?: (id: string) => void;
  inspect?: (target: DiffTarget) => void;
  full?: boolean;
  L: Localize;
}) {
  const enabled = useWorkerDiffPreference();
  if (!full && !enabled) return null;
  if (!reports.length) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      {reports.map((report) => (
        <SingleDiffReportCard
          key={report.messageId}
          report={report}
          full={full}
          openAgent={openAgent}
          inspect={inspect}
          L={L}
        />
      ))}
    </div>
  );
}
