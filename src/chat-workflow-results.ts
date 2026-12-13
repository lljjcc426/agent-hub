import { Buffer } from 'node:buffer'
import { chatDownloadMaxBytes } from './execution-limits.ts'
import type { FlowRun } from './flow-engine.ts'

export type WorkflowPreview = { id: string; name: string; replacesFlowId?: string }

export function latestWorkflowPreviews(previews: readonly WorkflowPreview[], description: (id: string) => string | undefined) {
  if (previews.length < 2) return previews
  const families = new Map<string, string>()
  const latest = new Map<string, string>()
  for (const [index, preview] of previews.entries()) {
    let previousId = preview.replacesFlowId
    // Older builds sometimes put the source workflow ID in the saved description.
    if (!previousId && index > 0) {
      const references = description(preview.id)?.match(/\bworkflow-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi)
      previousId = previews.findLast((prior, i) => i < index && prior.name === preview.name && references?.includes(prior.id))?.id
    }
    const family = previousId ? families.get(previousId) ?? previousId : preview.id
    families.set(preview.id, family)
    latest.set(family, preview.id)
  }
  return previews.filter(preview => latest.get(families.get(preview.id)!) === preview.id)
}

type OutputSchema = FlowRun['doc']['outputs']
type PresentedRun = Pick<FlowRun, 'runId' | 'state' | 'started' | 'ended' | 'error' | 'output'> & {
  doc: Pick<FlowRun['doc'], 'name' | 'outputs'>
}
type OutputFile = { name: string; data: string; encoding: 'utf8' | 'base64'; size: number }

const fileName = (name: string) => name.replace(/[/\\\x00-\x1f\x7f]/g, '_').trim().slice(0, 200)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const documentField = /(?:markdown|changelog|report|releaseNotes)$/i

export function workflowOutput(run: PresentedRun) {
  const files: OutputFile[] = []
  const documents: string[] = []
  if (run.state !== 'passed') return { documents, files }

  function stripFiles(value: unknown, schema?: OutputSchema): unknown {
    if (Array.isArray(value)) {
      const items = isRecord(schema?.items) ? schema.items : undefined
      const visible = value.map(item => stripFiles(item, items)).filter(item => item !== undefined)
      return visible.length || !value.length ? visible : undefined
    }
    if (!isRecord(value)) return value
    const textName = typeof value.filename === 'string' ? value.filename : value.name
    if (typeof textName === 'string' && typeof value.content === 'string' &&
        (schema?.title === 'File' || Object.keys(value).every(key => ['name', 'filename', 'content', 'mimeType'].includes(key)))) {
      const name = fileName(textName)
      const size = Buffer.byteLength(value.content)
      if (name && size <= chatDownloadMaxBytes) {
        files.push({ name, data: value.content, size, encoding: 'utf8' })
        return undefined
      }
    }
    if (typeof value.name === 'string' && typeof value.data === 'string' &&
        (schema?.title === 'File' || Object.keys(value).every(key => ['name', 'data', 'mimeType'].includes(key)))) {
      const name = fileName(value.name)
      const size = Buffer.byteLength(value.data, 'base64')
      if (name && size <= chatDownloadMaxBytes && value.data.length % 4 === 0 &&
          /^[A-Za-z0-9+/]*={0,2}$/.test(value.data) && size === Math.floor(value.data.replace(/=+$/, '').length * 3 / 4)) {
        files.push({ name, data: value.data, size, encoding: 'base64' })
        return undefined
      }
    }
    const properties = isRecord(schema?.properties) ? schema.properties : {}
    const entries = Object.entries(value).flatMap(([key, item]) => {
      const child = properties[key]
      const visible = stripFiles(item, isRecord(child) ? child : undefined)
      return visible === undefined ? [] : [[key, visible]]
    })
    return entries.length || !Object.keys(value).length ? Object.fromEntries(entries) : undefined
  }

  const clean = stripFiles(run.output, run.doc.outputs)
  const properties = isRecord(run.doc.outputs.properties) ? run.doc.outputs.properties : {}
  const values: [string | undefined, unknown][] = isRecord(clean) ? Object.entries(clean) : [[undefined, clean]]
  for (const [key, value] of values) {
    if (value === undefined || value === null) continue
    const schema = key === undefined ? run.doc.outputs : properties[key]
    const markdown = (isRecord(schema) && schema.format === 'markdown') ||
      (key ? documentField.test(key) : typeof value === 'string' && value.includes('\n'))
    const data = markdown && (typeof value === 'string' ? value :
      Array.isArray(value) && value.every(item => typeof item === 'string') ? value.map(item => '- ' + item).join('\n') : '')
    if (data) {
      const size = Buffer.byteLength(data)
      if (size <= chatDownloadMaxBytes)
        files.push({ name: fileName(key ?? run.doc.name) + '.md', data, size, encoding: 'utf8' })
      documents.push(data)
    }
  }
  return { documents, files, clean }
}

export function workflowResult(run: PresentedRun, conversationId: string) {
  const { documents, files } = workflowOutput(run)
  return {
    id: run.runId, name: run.doc.name, state: run.state, durationMs: run.ended === undefined ? undefined : run.ended - run.started,
    error: run.error, documents,
    files: files.map(({ name, size }, index) => ({
      name, size, url: '/api/chat/conversations/' + encodeURIComponent(conversationId) + '/workflow-runs/' + run.runId + '/files/' + index,
    })),
  }
}
