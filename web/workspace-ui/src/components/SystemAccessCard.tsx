import { useState } from 'react';
import { ExternalLink, LockKeyhole } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import type { ChatMessageItem } from '../data/bots';
import { command, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { RoppoButton, ROPPO_SPRING_GLIDE } from './ui/RoppoPrimitives';

const titles = {
  desktopDriver: '准备桌面驱动', accessibility: '辅助功能', screenRecording: '屏幕录制',
  documents: '文稿文件夹', downloads: '下载文件夹', desktopFolder: '桌面文件夹', fullDisk: '完全磁盘访问权限',
};
const guidance = {
  desktopDriver: '桌面操作需要 Cua Driver。确认后将下载并安装驱动，系统权限需另行授权。',
  accessibility: '请在系统设置中允许 Cua Driver 使用辅助功能，以读取界面或控制鼠标和键盘。',
  screenRecording: '请在系统设置中允许 Cua Driver 录制屏幕。截图可能包含其他窗口的信息。',
  fullDisk: '读取受保护数据时被拒绝。完全磁盘访问权限会开放更多私人数据，请优先改用单独提供的文件。',
  files: '读取被拒绝。请检查运行 Roppo 的应用在「文件与文件夹」中的权限，以及文件本身的访问限制。',
};

export function SystemAccessCard({ card }: { card: NonNullable<ChatMessageItem['systemPermission']> }) {
  const t = useUiText();
  const reduced = useReducedMotion();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [closed, setClosed] = useState(false);
  const driver = card.kind === 'desktopDriver';
  const help = card.kind === 'documents' || card.kind === 'downloads' || card.kind === 'desktopFolder'
    ? guidance.files : guidance[card.kind];
  const respond = async (action: 'open' | 'check' | 'deny') => {
    setBusy(true);
    setNotice('');
    try {
      const result = await command<{ state: string }>(threadPath(card.conversationId, '/system-permissions'), { id: card.id, action });
      if (result.state !== 'waiting') {
        setClosed(true);
        setNotice(result.state === 'expired' ? '请求已过期' : '请求已关闭');
      } else if (action === 'check') setNotice('尚未检测到权限');
    } catch {
      setNotice('操作未完成，请在本机重新检查。');
    } finally { setBusy(false); }
  };
  return (
    <motion.section className="conversation-question system-access" initial={reduced ? false : { opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }} transition={ROPPO_SPRING_GLIDE}>
      <header><LockKeyhole size={15} />{t(titles[card.kind])}
        {card.count > 1 && <small>{t('{n} 项操作等待中').replace('{n}', String(card.count))}</small>}
      </header>
      <div>{t(help)}</div>
      <div role="status">{t(notice || (card.opened ? '正在复查，确认可用后自动继续' : ''))}</div>
      {!closed && <footer>
        <RoppoButton size="sm" variant="ghost" disabled={busy} onClick={() => respond('deny')}>{t('拒绝请求')}</RoppoButton>
        <RoppoButton size="sm" variant="outline" disabled={busy} onClick={() => respond('check')}>{t('重新检查')}</RoppoButton>
        <RoppoButton size="sm" disabled={busy} icon={!driver && <ExternalLink size={13} />} onClick={() => respond('open')}>
          {t(driver ? '准备驱动' : card.opened ? '打开系统设置' : '前往授权')}
        </RoppoButton>
      </footer>}
    </motion.section>
  );
}
