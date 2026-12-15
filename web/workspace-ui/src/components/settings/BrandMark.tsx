import React from 'react';
import { Globe, Server, Sparkles, Terminal } from 'lucide-react';
import anthropicIcon from '../../assets/brands/anthropic.ico';
import codexIcon from '../../assets/brands/codex.png';
import deepseekIcon from '../../assets/brands/deepseek.png';
import dingtalkIcon from '../../assets/brands/dingtalk.png';
import dockerIcon from '../../assets/brands/docker-docs.png';
import feishuIcon from '../../assets/brands/feishu.ico';
import geminiIcon from '../../assets/brands/gemini.png';
import githubIcon from '../../assets/brands/github-black.svg';
import gitlabIcon from '../../assets/brands/gitlab-docs.png';
import linearIcon from '../../assets/brands/linear.svg';
import notionIcon from '../../assets/brands/notion.ico';
import openaiIcon from '../../assets/brands/openai.png';
import opencodeIcon from '../../assets/brands/opencode.png';
import slackIcon from '../../assets/brands/slack.png';
import wecomIcon from '../../assets/brands/wecom.ico';
import wechatIcon from '../../assets/brands/wechat.png';
import qqIcon from '../../assets/brands/qq.ico';

export type BrandKey =
  | 'github'
  | 'gitlab'
  | 'slack'
  | 'feishu'
  | 'linear'
  | 'notion'
  | 'docker'
  | 'dingtalk'
  | 'wecom'
  | 'wechat'
  | 'qq'
  | 'openai'
  | 'codex'
  | 'anthropic'
  | 'gemini'
  | 'deepseek'
  | 'opencode'
  | 'ollama'
  | 'openrouter'
  | 'custom';

const BRAND_IMAGE_MAP: Partial<Record<BrandKey, string>> = {
  github: githubIcon,
  gitlab: gitlabIcon,
  slack: slackIcon,
  feishu: feishuIcon,
  linear: linearIcon,
  notion: notionIcon,
  docker: dockerIcon,
  dingtalk: dingtalkIcon,
  wecom: wecomIcon,
  wechat: wechatIcon,
  qq: qqIcon,
  openai: openaiIcon,
  codex: codexIcon,
  anthropic: anthropicIcon,
  gemini: geminiIcon,
  deepseek: deepseekIcon,
  opencode: opencodeIcon,
};

export function resolveBrandKey(id: string): BrandKey {
  const key = id.toLowerCase();
  if (key.includes('github') || key.includes('copilot')) return 'github';
  if (key.includes('gitlab')) return 'gitlab';
  if (key.includes('slack')) return 'slack';
  if (key.includes('feishu') || key.includes('lark')) return 'feishu';
  if (key.includes('linear')) return 'linear';
  if (key.includes('notion')) return 'notion';
  if (key.includes('docker')) return 'docker';
  if (key.includes('dingtalk')) return 'dingtalk';
  if (key.includes('wecom')) return 'wecom';
  if (key === 'wechat' || key === 'qq') return key;
  if (key.includes('codex')) return 'codex';
  if (key.includes('openai') || key.includes('chatgpt')) return 'openai';
  if (key.includes('anthropic') || key.includes('claude')) return 'anthropic';
  if (key.includes('gemini') || key.includes('google')) return 'gemini';
  if (key.includes('deepseek')) return 'deepseek';
  if (key.includes('opencode')) return 'opencode';
  if (key.includes('ollama')) return 'ollama';
  if (key.includes('openrouter')) return 'openrouter';
  return 'custom';
}

interface BrandMarkProps {
  brand: BrandKey | string;
  size?: number;
  framed?: boolean;
}

export const BrandMark: React.FC<BrandMarkProps> = ({
  brand,
  size = 18,
  framed = true,
}) => {
  const key = (
    brand in BRAND_IMAGE_MAP ||
    brand === 'ollama' ||
    brand === 'openrouter' ||
    brand === 'custom'
      ? brand
      : resolveBrandKey(brand)
  ) as BrandKey;

  const src = BRAND_IMAGE_MAP[key];

  const glyph = src ? (
    <img
      className="settings-brand-image"
      src={src}
      alt=""
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        objectFit: 'contain',
        borderRadius: 4,
        display: 'block',
      }}
    />
  ) : key === 'ollama' ? (
    <Terminal size={Math.max(13, size - 2)} color="var(--settings-ink)" strokeWidth={2} />
  ) : key === 'openrouter' ? (
    <Sparkles size={Math.max(13, size - 2)} color="var(--settings-ink)" strokeWidth={1.9} />
  ) : (
    <Globe size={Math.max(13, size - 2)} color="var(--settings-muted)" strokeWidth={1.9} />
  );

  if (!framed) return glyph;

  const boxSize = size + 14;
  return (
    <span
      style={{
        width: boxSize,
        height: boxSize,
        borderRadius: 10,
        background: 'var(--settings-hover)',
        border: '1px solid var(--settings-line)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {glyph}
    </span>
  );
};

export const ConnectionTypeBadge: React.FC<{
  kind: 'api' | 'cli' | 'subscription';
}> = ({ kind }) => {
  const cfg = {
    api: { label: 'API', bg: 'var(--settings-track)', color: 'var(--settings-ink)' },
    cli: { label: 'CLI', bg: 'var(--settings-track)', color: 'var(--settings-ink)' },
    subscription: { label: '订阅', bg: 'var(--settings-on)', color: 'var(--settings-on-ink)' },
  }[kind];

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 19,
        padding: '0 7px',
        borderRadius: 999,
        background: cfg.bg,
        color: cfg.color,
        fontSize: 10.5,
        fontWeight: 600,
        letterSpacing: '0.01em',
      }}
    >
      {cfg.label}
    </span>
  );
};

export const FallbackServerIcon = Server;
