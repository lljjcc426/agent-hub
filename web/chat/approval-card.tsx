import type { Localize } from './composer-commands.tsx';

export function editApprovalTitle(facts: Record<string, string>, L: Localize) {
  if (facts.tool !== 'direct_edit') return;
  const path = facts.path || facts.target;
  if (!path) return L('Edit file', '编辑文件');
  return facts.revision === 'new' ? L('Create ' + path, '新建 ' + path) : L('Edit ' + path, '编辑 ' + path);
}

export {
  WorkflowApprovalCard as ApprovalFrame,
  WorkflowApprovalStatus as ApprovalStatus,
  WorkflowAnswerFields as AnswerFields,
  WorkflowQuestionCard as QuestionCard,
  type ApprovalKind,
  type ApprovalResult,
  type AnswerOption,
} from './lumina/WorkflowApprovalCards.tsx';
