import { memo } from 'react';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { normalizeMath, remarkDisplayMath } from '../../../../shared/math';
import type { ChatMessageItem } from '../../data/bots';
import { CopyButton } from './CopyButton';
import { InlineLink, workspaceReference, type OpenWorkspaceReference, type WorkspaceReference } from './InlineLink';
import 'katex/dist/katex.min.css';
import './chat-markdown.css';

type Attachments = ChatMessageItem['attachments'];

function attachedFile(url: string, reference: WorkspaceReference | undefined, files: Attachments) {
  const direct = files?.find(file => file.url === url || file.previewUrl === url);
  if (direct || !reference) return direct;
  const name = reference.path.split('/').at(-1);
  const matches = files?.filter(file => file.name === name);
  return matches?.length === 1 ? matches[0] : undefined;
}

function markdownUrl(url: string, key: string, files: Attachments) {
  const reference = workspaceReference(url);
  if (key === 'src') return attachedFile(url, reference, files)?.previewUrl ?? '';
  if (reference) {
    const delivery = reference.line === undefined ? attachedFile(url, reference, files)?.url : undefined;
    return delivery ?? url;
  }
  return defaultUrlTransform(url);
}

const renderCodeBlock: NonNullable<Components['pre']> = ({ node, children }) => {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
  const classes = code.properties.className;
  const language = Array.isArray(classes)
    ? classes.find((name): name is string => typeof name === 'string' && name.startsWith('language-'))?.slice(9)
    : undefined;
  const content = code.children[0];
  const value = content?.type === 'text' ? content.value.replace(/\n$/, '') : '';
  return (
    <div className="roppo-markdown__code">
      <div className="roppo-markdown__code-header">
        <span>{language || '代码'}</span>
        {value && <CopyButton value={value} label="复制代码" />}
      </div>
      <pre tabIndex={0}>{children}</pre>
    </div>
  );
};

const renderTable: NonNullable<Components['table']> = ({ children }) => (
  <div className="roppo-markdown__table" role="region" aria-label="表格" tabIndex={0}>
    <table>{children}</table>
  </div>
);

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  files,
  openReference,
}: {
  text: string;
  files?: Attachments;
  openReference?: OpenWorkspaceReference;
}) {
  return (
    <div className="roppo-markdown">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath, remarkDisplayMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, strict: 'ignore', maxExpand: 1000 }]]}
        urlTransform={(url, key) => markdownUrl(url, key, files)}
        components={{
          a: ({ href, children }) => (
            <InlineLink href={href} openReference={openReference}>{children}</InlineLink>
          ),
          img: ({ src, alt, title }) => src
            ? <img className="roppo-markdown__image" src={src} alt={alt ?? ''} title={title} loading="lazy" />
            : <span>{alt}</span>,
          pre: renderCodeBlock,
          table: renderTable,
        }}
      >
        {normalizeMath(text)}
      </Markdown>
    </div>
  );
});
