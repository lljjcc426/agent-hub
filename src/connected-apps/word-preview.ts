import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import { ChatError } from '../chat-errors.ts'

export interface WordPreview {
  key: string
  attachmentId: string
  name: string
  revision: string
  startedAt: number
  phase: 'applying' | 'applied' | 'failed'
  edits: { target: string; oldText: string; newText: string }[]
  deliveryId?: string
}

const exec = promisify(execFile)
const maxPreviewBytes = 16 * 1024 * 1024
const excluded = new Set(['script','iframe','frame','frameset','object','embed','base','link','meta','form','input','button','template'])
const previewCsp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"

export function staticWordHtml(html: string) {
  const doc = parse(html)
  let pageWidth = 0
  const pending: DefaultTreeAdapterTypes.ParentNode[] = [doc]
  while (pending.length) {
    const parent = pending.pop()!
    parent.childNodes = parent.childNodes.filter(child => !('tagName' in child) || !excluded.has(child.tagName.toLowerCase()))
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue
      child.attrs = child.attrs.filter(attr => {
        const name = attr.name.toLowerCase()
        if (name.startsWith('on') || ['srcset','download','ping','action','formaction','poster','srcdoc'].includes(name)) return false
        if (name === 'href') return attr.value.startsWith('#')
        if (name === 'src') return child.tagName === 'img' && /^data:image\//i.test(attr.value)
        return true
      })
      if (child.tagName === 'head') child.attrs = []
      if (child.attrs.some(attr => attr.name === 'class' && attr.value.split(/\s+/).includes('page'))) {
        const width = child.attrs.find(attr => attr.name === 'style')?.value.match(/(?:^|;)\s*width:\s*(\d+(?:\.\d+)?)(pt|px)\b/u)
        if (width) pageWidth = Math.max(pageWidth, Number(width[1]) * (width[2] === 'pt' ? 4/3 : 1))
      }
      pending.push(child)
    }
  }
  // The frame is also sandboxed by the workbench. The metadata protects the document inside srcdoc.
  const width = Math.ceil(pageWidth || 816)
  // Keep the page layout intact and scale it to the isolated frame's usable width.
  const fit = `<style>body{padding:8px!important}.page-wrapper{margin-bottom:16px!important}.page{
    zoom:min(1,calc((100vw - 24px) / ${width}px))
  }</style>`
  return serialize(doc).replace('<head>', '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + previewCsp + '">').replace('</head>',fit + '</head>')
}

export async function renderWordPreview(binary: string, stateDir: string, bytes: Uint8Array, signal: AbortSignal) {
  const parent = join(stateDir, 'office-word')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(parent, 'preview-'))
  try {
    const source = join(directory, 'preview.docx'), output = join(directory, 'preview.html')
    await writeFile(source, bytes, { mode: 0o600 })
    await exec(binary, ['view', source, 'html', '-o', output, '--json'], {
      cwd: directory, signal, timeout: 20000, maxBuffer: 128 * 1024,
      env: { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR, OFFICECLI_SKIP_UPDATE: '1' },
    })
    if ((await stat(output)).size > maxPreviewBytes) throw new ChatError('word_preview_large','Word preview exceeds its size limit.',413)
    return staticWordHtml(await readFile(output,'utf8'))
  } catch (error) {
    if (error instanceof ChatError) throw error
    throw new ChatError('word_preview_unavailable','Word preview is unavailable.',422)
  } finally {
    await rm(directory,{recursive:true,force:true})
  }
}
