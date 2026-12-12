import type { StagePrompt } from '../../../../src/team-confirmation-types.ts';

export interface Choice { id?: string; label?: string; detail?: string; description?: string }
export interface HarnessCard {
  id: string;
  runId: string;
  kind: 'question' | 'approval';
  request: {
    stageReview?: StagePrompt;
    question?: string; options?: Choice[]; allowCustom?: boolean; expiresAt?: number;
    name?: string; args?: Record<string, unknown>;
  };
}
export interface QuestionField {
  id: string;
  question: string;
  options: Choice[];
  custom: boolean;
  secret?: boolean;
}
export interface Approval {
  id: string;
  state?: string;
  status?: string;
  method?: string;
  notice?: string;
  questions?: QuestionField[];
  expiresAt?: number | null;
  facts?: Record<string, string>;
}
export type QuestionCard = {
  id: string;
  fields: QuestionField[];
  stageReview?: StagePrompt;
  expiresAt?: number | null;
  notice?: string;
} & ({ kind: 'harness'; runId: string } | { kind: 'native' });

export function questionCommand(card: QuestionCard, answers: readonly string[]) {
  if (card.expiresAt != null && Date.now() >= card.expiresAt) return;
  if (card.kind === 'harness' && card.stageReview) {
    const answer = answers[0];
    if (!answer || answer.length > 8000) return;
    return { route: '/harness-cards', body: { id: card.id, runId: card.runId, kind: 'question', answer } };
  }
  const values = card.fields.map((field, i) => {
    const text = answers[i]?.trim();
    if (!text || text.length > 8000 || (!field.custom && !field.options.some(option => option.label === text))) return;
    return text;
  });
  if (!values.length || values.some(value => !value)) return;
  if (card.kind === 'harness') {
    return { route: '/harness-cards', body: { id: card.id, runId: card.runId, kind: 'question', answer: values[0] } };
  }
  const value = Object.fromEntries(card.fields.map(({ id }, i) => [id, { answers: [values[i]] }]));
  return { route: '/approvals', body: { id: card.id, value } };
}

export function harnessQuestion(card: HarnessCard): QuestionCard {
  const { question, options, allowCustom, expiresAt } = card.request;
  return { id: card.id, runId: card.runId, kind: 'harness', expiresAt,
    ...(card.request.stageReview && { stageReview: card.request.stageReview }), fields: [{
    id: card.id, question: question ?? '等待答复', options: options ?? [], custom: allowCustom !== false,
  }] };
}

const methodTitles: Record<string, string> = {
  'item/commandExecution/requestApproval': '执行命令',
  'item/fileChange/requestApproval': '修改文件',
  'item/permissions/requestApproval': '授予权限',
};
const factLabels: Record<string, string> = {
  tool: '工具', action: '操作', path: '文件', to: '移动至', change: '变更预览', target: '目标',
  command: '命令', cwd: '工作目录', connection: '连接', permissions: '权限', access: '访问权限',
  reason: '原因', revision: '文件版本', oldLines: '原文行数', newLines: '新内容行数',
};

export function approvalMessage(approval: Approval) {
  const { id, method, notice, questions, expiresAt } = approval;
  if (method === 'item/tool/requestUserInput') {
    const questionCard: QuestionCard = { kind: 'native', id, notice, expiresAt, fields: questions ?? [] };
    return { id: 'question:' + id, role: 'bot' as const, questionCard };
  }
  // Use only the facts projected by the host, never original tool arguments.
  const facts = approval.facts ?? {};
  const { tool, action, path, change, to, revision } = facts;
  let title = methodTitles[method ?? ''] || tool || '审批请求';
  let incomplete = false;
  if (tool === 'direct_edit' || tool === 'file_patch') {
    title = revision === 'new' ? '新建文件' : '编辑文件';
    incomplete = !path?.trim() || !change?.trim();
  } else if (tool === 'file_change') {
    title = action === 'move' ? '移动文件' : action === 'delete' ? '删除文件' : '变更文件';
    incomplete = !path?.trim() || (action === 'move' ? !to?.trim() : action !== 'delete');
  }
  const details = Object.entries(facts).filter(([, value]) => value)
    .map(([key, value]) => (factLabels[key] ?? key) + '  ' + value);
  const command = [notice, ...details].filter(Boolean).join('\n');
  return { id: 'approval:' + id, role: 'bot' as const, approvalCard: {
    id, title, scope: '仅允许本次操作', status: 'pending' as const, command,
    blocked: incomplete || !command.trim(),
  } };
}

export interface Planning { id: string; messageId?: string; state: string }
export interface PlanMessage {
  id: string;
  planProposal?: 'proposed' | 'confirmed';
  decision?: { question: string; options: Choice[]; planId?: string; replyRunId?: string; closed?: boolean };
}

export function planningCard(planning: Planning | null | undefined, message: PlanMessage) {
  if (planning?.messageId !== message.id) return;
  if (planning.state === 'review' && message.planProposal === 'proposed') {
    return { planCard: { id: message.id, title: '审核上方方案', steps: [], planId: planning.id } };
  }
  const { decision } = message;
  if (planning.state === 'question' && decision?.planId === planning.id && !decision.closed && !decision.replyRunId) {
    const options = decision.options.flatMap((option, index) => option.label
      ? [{ key: String.fromCharCode(65 + index), label: option.label, description: option.detail, followUpBubbles: [] }]
      : []);
    return { choiceCard: { id: message.id, question: decision.question, selectedKey: null, options } };
  }
}
