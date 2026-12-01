import {
  ArchiveRestore,
  ArrowDownToLine,
  BookOpen,
  ChevronRight,
  Code2,
  GitMerge,
  Globe,
  Layers,
  Monitor,
  ShieldCheck,
} from 'lucide-react';

type Labels = (english: string, chinese: string) => string;

export function workspaceGroups(L: Labels) {
  return [
    {
      label: L('Runtime environment', '运行环境与浏览器'),
      items: [
        {
          hash: 'advanced/browser',
          name: L('Browser', '浏览器'),
          desc: '',
          Icon: Globe,
        },
      ],
    },
    {
      label: L('Execution policy & delivery', '执行策略与交付'),
      items: [
        {
          hash: 'advanced/intake',
          name: L('Follow-up rules', '跟进规则'),
          desc: L('Auto-discover and queue tasks from messages', '从消息自动识别与排队任务'),
          Icon: ArrowDownToLine,
        },
        {
          hash: 'advanced/runtime',
          name: L('Run limits and isolation', '运行限制与隔离'),
          desc: L('Concurrency caps and sandbox driver guardrails', 'Worker 并发上限与沙盒隔离边界'),
          Icon: ShieldCheck,
        },
        {
          hash: 'advanced/delivery',
          name: L('Publishing and merging', '发布与合并'),
          desc: L('Commit, push, and branch merge requirements', '提交、推送与分支合并策略'),
          Icon: GitMerge,
        },
      ],
    },
    {
      label: L('System maintenance', '系统维护'),
      items: [
        {
          hash: 'advanced/host',
          name: L('Host status', '主机状态'),
          desc: '',
          Icon: Monitor,
        },
        {
          hash: 'deployments',
          name: L('Deployments', '部署'),
          desc: '',
          Icon: Layers,
        },
        {
          hash: 'advanced/json',
          name: L('Raw configuration', '原始配置'),
          desc: L('Edit underlying JSON directly', '直接编辑底层 JSON 配置'),
          Icon: Code2,
        },
        {
          hash: 'advanced/revisions',
          name: L('Version history', '版本记录'),
          desc: '',
          Icon: ArchiveRestore,
        },
        {
          hash: 'usage',
          name: L('User guide', '使用指引'),
          desc: '',
          Icon: BookOpen,
        },
      ],
    },
  ];
}

export function WorkspaceSettings({ L }: { L: Labels }) {
  return (
    <div className="general-scroll roppo-ui">
      <article className="settings-directory">
        <header className="lg-settings-header">
          <h1>{L('Workspace & system', '工作区与环境')}</h1>
        </header>
        {workspaceGroups(L).map((group) => (
          <section className="lg-settings-group" key={group.items[0]!.hash}>
            <div className="lg-settings-group-head">
              <h2>{group.label}</h2>
            </div>
            <div className="lg-dir-grid">
              {group.items.map(({ hash, name, desc, Icon }) => (
                <a key={hash} href={'/configure#' + hash} className="lg-dir-card">
                  <span className="settings-glyph">
                    <Icon size={18} />
                  </span>
                  <span className="lg-dir-copy">
                    <strong>{name}</strong>
                    {desc ? <small>{desc}</small> : null}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </a>
              ))}
            </div>
          </section>
        ))}
      </article>
    </div>
  );
}
