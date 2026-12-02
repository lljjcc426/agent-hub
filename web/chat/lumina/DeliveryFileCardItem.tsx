import { useState } from 'react';
import { Download, Eye, FileSpreadsheet, FileText, FolderOpen, X } from 'lucide-react';
import type { ChatDelivery } from '../../../src/chat-deliveries.ts';
import type { Localize } from '../composer-commands.tsx';
import { useSpotlight } from './use-spotlight.ts';

function formatBytes(bytes?: number) {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function decodeInlinePreview(href?: string) {
  if (!href || !href.startsWith('data:')) return null;
  const comma = href.indexOf(',');
  if (comma < 0) return null;
  try {
    return decodeURIComponent(href.slice(comma + 1));
  } catch {
    return null;
  }
}

/**
 * Ported Lumina DeliveryFileCardItem wired to real Roppo ChatDelivery items.
 */
export function DeliveryFileCardItem({
  files,
  onOpen,
  L,
}: {
  files: ChatDelivery[];
  onOpen: (file: ChatDelivery) => void;
  L: Localize;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const spotlight = useSpotlight();

  if (!files.length) return null;
  const activePreview = files.find((f) => f.id === previewId);
  const previewText = activePreview ? decodeInlinePreview((activePreview as { href?: string }).href) : null;

  return (
    <div className="ah-delivery-stack">
      {files.map((file) => {
        const isSheet = /\.(csv|xlsx?|tsv)$/i.test(file.name);
        const ext = file.name.split('.').pop()?.toUpperCase() || 'FILE';
        const metaParts = [ext, formatBytes((file as { size?: number }).size), L('Delivered artifact', '已交付产物')].filter(Boolean);

        return (
          <div
            key={file.id}
            className="lg-glass lg-spotlight ah-delivery-card"
            onPointerMove={spotlight.onPointerMove}
            onPointerLeave={spotlight.onPointerLeave}
          >
            <div style={{ position: 'relative', zIndex: 2, display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <div className="ah-file-icon-box">
                {isSheet ? <FileSpreadsheet size={18} /> : <FileText size={18} />}
              </div>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: 'var(--lum-ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {file.name}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--lum-ink-secondary)', marginTop: 2 }}>
                  {metaParts.join(' · ')}
                </div>
              </div>
            </div>

            <div style={{ position: 'relative', zIndex: 2, display: 'inline-flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="lg-pill-btn"
                style={{ padding: '5px 10px', fontSize: 11.5 }}
                onClick={() => {
                  const inline = decodeInlinePreview((file as { href?: string }).href);
                  if (inline) setPreviewId(previewId === file.id ? null : file.id);
                  else onOpen(file);
                }}
              >
                <Eye size={12} />
                <span>{L('Preview', '预览')}</span>
              </button>
              <button
                type="button"
                className="lg-pill-btn"
                style={{ padding: '5px 9px' }}
                title={L('Reveal / Download', '打开 / 下载交付文件')}
                aria-label={L('Open file', '打开文件')}
                onClick={() => {
                  onOpen(file);
                  setRevealed(file.name);
                  window.setTimeout(() => setRevealed(null), 1800);
                }}
              >
                {isSheet ? <Download size={13} /> : <FolderOpen size={13} />}
              </button>
            </div>
          </div>
        );
      })}

      {revealed && (
        <div style={{ fontSize: 12, color: 'var(--lum-emerald)', textAlign: 'center', fontWeight: 520 }}>
          {L(`Opened artifact: ${revealed}`, `已打开交付产物：${revealed}`)}
        </div>
      )}

      {activePreview && previewText && (
        <div
          className="lg-glass"
          style={{ borderRadius: 16, padding: '12px 14px', animation: 'lumina-fade-slide 0.22s var(--lum-spring)' }}
        >
          <div
            style={{
              position: 'relative',
              zIndex: 2,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 8,
            }}
          >
            <strong style={{ fontSize: 12.5 }}>
              {L('Quick preview · ', '快速预览 · ')}
              {activePreview.name}
            </strong>
            <button
              type="button"
              className="lg-pill-btn"
              style={{ padding: '3px 7px' }}
              aria-label={L('Close preview', '关闭预览')}
              onClick={() => setPreviewId(null)}
            >
              <X size={12} />
            </button>
          </div>
          <pre className="trace-code-block" style={{ position: 'relative', zIndex: 2 }}>
            {previewText}
          </pre>
        </div>
      )}
    </div>
  );
}
