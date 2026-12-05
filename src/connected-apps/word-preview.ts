import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import { ChatError } from '../chat-errors.ts'
import { officeExtensions, officeKind, type OfficeEdit, type OfficeEditKind } from './office-operations.ts'
import { transformSync } from 'esbuild'

export interface WordPreview {
  key: string
  attachmentId: string
  name: string
  revision: string
  startedAt: number
  phase: 'applying' | 'applied' | 'failed'
  edits: {
    target: string
    oldText: string
    newText: string
    kind?: OfficeEditKind | 'delete_text' | 'insert_text'
    format?: Extract<OfficeEdit, {kind:'format'}>['format']
    image?: { source: string; description: string }
    table?: string[][]
    participant?: { id: string; name: string }
  }[]
  actor?: string
  actorId?: string
  shared?: true
  sharedHead?: string
  collaborators?: { key: string; actor: string; actorId?: string; phase: WordPreview['phase']; deliveryId?: string }[]
  deliveryId?: string
  sourceDeliveryId?: string
  sourceFilePath?: string
  appliedCopy?: { deliveryId: string; revision: string; savedAt: number; baseRevision?: string }
}

const exec = promisify(execFile)
const frameScript = transformSync(readFileSync(new URL('./office-preview-frame.ts', import.meta.url), 'utf8'), {
  loader: 'ts', target: 'es2022', format: 'iife', globalName: 'RoppoOfficePreview',
}).code
const maxPreviewBytes = 16 * 1024 * 1024
const openZip: new (bytes: Buffer) => {
  getEntry(name: string): { header: { size: number }; getData(): Buffer } | null
} = createRequire(import.meta.url)('adm-zip')
type Element = DefaultTreeAdapterTypes.Element
const elements = (root: DefaultTreeAdapterTypes.ParentNode) => root.childNodes
  .filter((node): node is Element => 'tagName' in node)
const localName = (name: string) => name.split(':').at(-1)

// Word renders body paragraphs with ordinal paths even when OfficeCLI reads return
// stable paraIds. Resolve the alias against the same version as the rendered page.
function wordParagraphOrdinals(bytes: Uint8Array) {
  const positions = new Map<string, number>()
  const part = new openZip(Buffer.from(bytes)).getEntry('word/document.xml')
  if (!part || part.header.size > maxPreviewBytes) return positions
  const xml = part.getData().toString('utf8')
  const markup = xml.replace(/<([\w:.-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\/>/gu, '<$1$2></$1>')
  const doc = elements(parseFragment(markup)).find(node => localName(node.tagName) === 'document')
  const body = doc && elements(doc).find(node => localName(node.tagName) === 'body')
  if (!body) return positions
  elements(body).filter(node => localName(node.tagName) === 'p').forEach((paragraph, index) => {
    const id = paragraph.attrs.find(attr => localName(attr.name) === 'paraid')?.value.toLowerCase()
    if (id) positions.set(id, index + 1)
  })
  return positions
}
function useWordParagraphOrdinals(preview: WordPreview, bytes: Uint8Array) {
  if (!preview.edits.some(edit => edit.target.startsWith('/body/p[@paraId='))) return preview
  const positions = wordParagraphOrdinals(bytes)
  return { ...preview, edits: preview.edits.map(edit => ({
    ...edit, target: edit.target.replace(/^\/body\/p\[@paraId=([0-9a-fA-F]{8})\]/u, (path, id: string) => {
      const position = positions.get(id.toLowerCase())
      return position ? '/body/p[' + position + ']' : path
    }),
  })) }
}
const excluded = new Set(['script','iframe','frame','frameset','object','embed','base','link','meta','form','input','button','template'])
const previewCsp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"

export function staticWordHtml(html: string, preview: WordPreview, original: boolean, stream?: Record<string,number>) {
  const kind = officeKind(preview.name)
  const nonce = randomBytes(16).toString('hex')
  // OfficeCLI stamps built-in scripts with a random nonce. Only its Word layout
  // script is needed. Document scripts and OfficeCLI live reload/editing stay excluded.
  const cliNonce = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*'nonce-([0-9a-f]{32})'/u)?.[1]
  const doc = parse(html)
  let wordLayout = ''
  const pending: DefaultTreeAdapterTypes.ParentNode[] = [doc]
  while (pending.length) {
    const parent = pending.pop()!
    parent.childNodes = parent.childNodes.filter(child => {
      if (!('tagName' in child)) return true
      if (kind === 'word' && !wordLayout && child.tagName === 'script' && cliNonce &&
          child.attrs.some(attr => attr.name === 'nonce' && attr.value === cliNonce) &&
          !child.attrs.some(attr => attr.name === 'src')) {
        const script = child.childNodes.map(node => 'value' in node ? node.value : '').join('')
        if (script.trimStart().startsWith('function _wordInit(){')) wordLayout = script
      }
      return !excluded.has(child.tagName.toLowerCase())
    })
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue
      child.attrs = child.attrs.filter(attr => {
        const name = attr.name.toLowerCase()
        if (name.startsWith('on') || ['nonce','srcset','download','ping','action','formaction','poster','srcdoc','target'].includes(name)) return false
        if (name === 'href') return attr.value.startsWith('#')
        if (name === 'src') return child.tagName === 'img' && /^data:image\//i.test(attr.value)
        return true
      })
      if (child.tagName === 'head') child.attrs = []
      pending.push(child)
    }
  }
  const fit = kind === 'word' ? `
    body{padding:8px!important}
    .page-wrapper{position:relative;margin-bottom:22px!important}
  ` : kind === 'powerpoint' ? `
    html,body{background:transparent!important}
    .sidebar,.toggle-zone,.page-counter,.slide-label,.file-title{display:none!important}
    .main{margin:0!important;width:100%!important;padding:10px 0 14px;gap:8px}
    .slide-container{padding:4px 8px}
    .slide-wrapper{margin:auto}
    .slide{box-shadow:0 1px 5px #17203326}
    .slide-notes{background:light-dark(#f3f5f8,#242932);color:light-dark(#394556,#cad3e0)}
  ` : `
    html,body,.sheet-content,.table-wrapper{background:transparent!important}
    .file-title{display:none!important}
    .table-wrapper table{background:#fff}
    .sheet-tabs{background:light-dark(#f3f5f8,#20242c);border-color:light-dark(#dbe1ea,#363d49);gap:4px;padding:4px 8px}
    .sheet-tab{border-radius:6px;padding:6px 10px}
    .sheet-tab:not([style]){background:transparent;color:light-dark(#495565,#c1c9d5);border-color:transparent}
    .sheet-tab.active:not([style]){background:light-dark(#fff,#313742)!important;color:light-dark(#182435,#f1f5f9)!important;
      border:1px solid light-dark(#dbe1ea,#485160)}
  `
  // AgentCursors from the component library, rendered in the isolated document. The label has no color stripe.
  const styles = `<style>:root{color-scheme:light dark}${fit}
    .roppo-page-number{text-align:center;font:11px system-ui,sans-serif;color:light-dark(#646d7c,#b1bac8);margin:8px 0}
    .page-wrapper > .roppo-page-number{position:absolute;top:100%;width:100%;margin:3px 0}
    .roppo-suggestion{border-radius:3px;background:#27a87918}
    .acu-sug-ins,.acu-sug-del{display:inline-block;white-space:pre-wrap}
    .acu-sug-del{text-decoration:line-through;opacity:.58;margin-right:4px}
    .acu-sug-ins{font-weight:560;color:#087a5d;text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px}
    .roppo-edit-outline{outline:1px solid #27a879;outline-offset:2px}
    .acu-remove{outline:1px solid #d37475;outline-offset:2px;background:#dc69751c}
    .acu-insert-block{overflow:hidden;border-radius:6px;outline:1px solid #16886a66;outline-offset:2px;margin:8px 0 14px}
    .acu-insert-block img{display:block;width:100%;height:auto;max-height:320px;object-fit:contain;object-position:left center}
    .acu-insert-block table{width:100%;border-collapse:collapse;font:inherit;color:inherit}
    .acu-insert-block td,.acu-insert-block th{border:1px solid #b9d4cb;padding:6px 9px;text-align:left}
    .acu-insert-block th{background:#e1eee9;color:#23564a;font-weight:600}
    .roppo-cursors{position:fixed;inset:0;z-index:2147483647;pointer-events:none}
    .acu-cursor{position:absolute;inset:0 auto auto 0;pointer-events:none;font-family:system-ui,sans-serif;will-change:transform}
    .acu-cursor-idle{opacity:.7}
    .acu-cursor-visual{display:block;position:relative;transform-origin:2px 2px}
    .acu-cursor-tip{display:block;width:18px;height:18px;fill:var(--acu-ink,#09856e);stroke:#fff;stroke-width:1.25;stroke-linejoin:round;filter:drop-shadow(0 2px 3px #063f343d)}
    .acu-cursor-pulse{position:absolute;left:-10px;top:-10px;width:22px;height:22px;border:1px solid var(--acu-ink,#108f76);border-radius:50%;background:#53ccab25;opacity:0}
    .acu-cursor-flag{position:absolute;inset:0 auto auto 0;display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid #ffffffd9;border-radius:10px;background:#fbfefdf5;box-shadow:0 3px 12px #113c3429,0 1px 3px #101e2524;color:#495766;font-size:11.5px;line-height:1.28;white-space:nowrap}
    .acu-cursor-flag strong{color:#152e29;font-weight:660}
  </style>`
  const escapedArgs = JSON.stringify([kind, original && !stream && preview.phase !== 'failed' ? preview.edits : [],
    preview.actor ?? 'Roppo', original && (!!stream || preview.phase !== 'failed'), stream])
    .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  const script = (code: string) => '<script nonce="' + nonce + '">' + code + '</script>'
  const policy = previewCsp + "; script-src 'nonce-" + nonce + "'"
  const content = serialize(doc).replace('<head>', '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">').replace('</head>', styles + '</head>')
    .replace('</body>', (wordLayout ? script(wordLayout.replace(/var SCREENSHOT=[^;]+;/u, 'var SCREENSHOT=false;')) : '') +
      script(frameScript + '\nvoid RoppoOfficePreview.officePreviewFrame(...' + escapedArgs + ')') + '</body>')
  return { content, policy }
}

export async function renderWordPreview(binary: string, stateDir: string, bytes: Uint8Array, signal: AbortSignal, preview: WordPreview, original: boolean, stream=false) {
  const parent = join(stateDir, 'office-word')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(parent, 'preview-'))
  try {
    const source = join(directory, 'preview' + officeExtensions[officeKind(preview.name)]), output = join(directory, 'preview.html')
    await writeFile(source, bytes, { mode: 0o600 })
    await exec(binary, ['view', source, 'html', '-o', output, '--json'], {
      cwd: directory, signal, timeout: 20000, maxBuffer: 128 * 1024,
      env: { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR, OFFICECLI_SKIP_UPDATE: '1' },
    })
    if ((await stat(output)).size > maxPreviewBytes) throw new ChatError('word_preview_large','Office preview exceeds its size limit.',413)
    const inlinePreview = original && officeKind(preview.name) === 'word' ? useWordParagraphOrdinals(preview, bytes) : preview
    const ordinals = stream ? Object.fromEntries(wordParagraphOrdinals(bytes)) : undefined
    return staticWordHtml(await readFile(output,'utf8'), inlinePreview, original, ordinals)
  } catch (error) {
    if (error instanceof ChatError) throw error
    throw new ChatError('word_preview_unavailable','Office preview is unavailable.',422)
  } finally {
    await rm(directory,{recursive:true,force:true})
  }
}
