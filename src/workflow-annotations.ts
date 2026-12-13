import {z} from 'zod'
import type {ChatAttachment, ChatAttachments} from './chat-attachments.ts'
import type {FlowBuildRequest} from './flow-tools.ts'
import {sealFlowDocument,type FlowDocument} from './flow-contract.ts'
import {astToCanvasGraph} from './flow-graph-shared.ts'

const annotationBundle = z.object({
  format: z.literal('roppo-workflow-annotations').optional(),
  workflowId: z.string().min(1),
  fresh: z.boolean().optional(),
  canvas: z.record(z.string(),z.unknown()).transform(raw=>sealFlowDocument(raw,false)).optional(),
  name: z.string(),
  executionDigest: z.string().regex(/^[a-f0-9]{64}$/),
  annotations: z.array(z.object({
    number: z.number().int().positive(),
    title: z.string(),
    instruction: z.string().optional(),
    targets: z.array(z.object({kind: z.enum(['node', 'edge']), id: z.string().min(1)})),
  })).min(1),
}).refine(bundle => new Set(bundle.annotations.map(item => item.number)).size === bundle.annotations.length)

export type WorkflowAnnotations = z.infer<typeof annotationBundle> | {error: string}

export function readWorkflowAnnotations(uploads: ChatAttachments, files: ChatAttachment[] | undefined, triggerId: string): WorkflowAnnotations | undefined {
  const bundles = files?.filter(file => file.mimeType === 'application/json' && /-(?:修改标注|annotations)\.json$/.test(file.name))
  if (!bundles?.length) return
  if (bundles.length > 1) return {error:'同一条消息含有多份工作流标注，请分开提交。'}
  const [file] = bundles
  try {
    const text = uploads.read(file!.id, {chatTriggerId:triggerId})
    if (typeof text === 'string') {
      const bundle=annotationBundle.parse(JSON.parse(text))
      if(bundle.canvas && bundle.canvas.id!==bundle.workflowId)return {error:'画布与标注版本不匹配。'}
      return bundle
    }
  } catch {
    // A damaged or unavailable attachment cannot authorize an edit.
  }
  return {error:'无法读取工作流标注，请重新从画布带入。'}
}

export function checkAnnotatedEdit(context: WorkflowAnnotations, request: FlowBuildRequest, latestRevision?: string, document?: FlowDocument) {
  if ('error' in context) throw Error(context.error)
  const edit = request.edit
  const target = latestRevision ?? context.workflowId
  if (!edit && request.referenceFlowId === context.workflowId) return
  if (!edit || edit.flowId !== target) {
    throw Error('请修改标注所对应的工作流版本。')
  }
  for (const change of edit.action === 'patch' ? edit.changes : [edit]) {
    const mark = context.annotations.find(item => item.number === change.annotationNumber)
    if (!mark?.targets.some(target => {
      if (target.kind === 'node') return target.id === change.nodeId
      if (!document) return false
      const edge = astToCanvasGraph(document.execution.root).edges.find(edge => edge.id === target.id)
      if (!edge) return false
      const source = edge.source.replace(/:exit$/, '')
      if (change.action === 'insert_approval') {
        return change.position === 'after' ? source === change.nodeId : edge.target === change.nodeId
      }
      return source === change.nodeId || edge.target === change.nodeId
    })) {
      throw Error('修改目标与标注不符，请检查标注编号、节点或连线两端的 ID。')
    }
  }
}
