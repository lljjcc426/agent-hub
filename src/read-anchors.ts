import { createHash } from 'node:crypto'
import { z } from 'zod'
import { patchInput } from './direct-files.ts'

// Expand only caller-visible complete lines. The existing editor checks the full
// revision again before applying any edit, including after a delayed approval.
const edit = patchInput.shape.edits.element
export const anchoredPatch = patchInput.extend({
  revision: patchInput.shape.revision.optional(),
  sourceRef: z.string().regex(/^read_[a-f0-9]{20}$/).optional(),
  edits: z.array(edit.partial({oldText:true})).min(1).max(32)
})
type Page = { path:string; revision?:string; startLine?:number; nextOffset:number|null; text:string }
type Entry = { path:string; revision:string; first:number; lines:string[]; bytes:number }
export class ReadAnchors {
  private pages = new Map<string,Entry>()
  private size = 0
  remember(owner:string,page:Page,offset:number) {
    if (!page.revision || offset || !page.text) return page
    const first=page.startLine ?? 1
    const lines=page.text.split('\n')
    if (page.nextOffset!==null || !lines.at(-1)) lines.pop()
    if (!lines.length) return page
    const bytes=Buffer.byteLength(page.text)
    if (bytes>128*1024) return page
    const sourceRef='read_'+createHash('sha256').update(JSON.stringify([owner,page.path,page.revision,first,lines.length])).digest('hex').slice(0,20)
    const key=owner+'/'+sourceRef
    if (!this.pages.has(key)) {
      this.pages.set(key,{path:page.path,revision:page.revision,first,lines,bytes})
      this.size+=bytes
      while (this.size>2*1024*1024 || this.pages.size>128) {
        const [old,entry]=this.pages.entries().next().value!
        this.pages.delete(old)
        this.size-=entry.bytes
      }
    }
    return {...page,sourceRef,firstLine:first,lastLine:first+lines.length-1}
  }
  resolve(owner:string,args:unknown) {
    const input=anchoredPatch.parse(args)
    if (!input.sourceRef) {
      if (!input.revision || input.edits.some(e=>e.oldText===undefined))
        throw Error('Provide revision and oldText for every edit, or direct_read sourceRef and complete line ranges.')
      return patchInput.parse(args)
    }
    const page=this.pages.get(owner+'/'+input.sourceRef)
    if (!page || page.path!==input.path || input.revision && input.revision!==page.revision)
      throw Error('Invalid or expired sourceRef for this path and revision. Read the current lines with direct_read.')
    const edits=input.edits.map(e=>{
      if (e.oldText!==undefined) return e
      const start=e.startLine, end=e.endLine ?? start
      if (!start || !end || start<page.first || end<start || end>=page.first+page.lines.length)
        throw Error('Select complete lines inside the referenced read with startLine and optional inclusive endLine.')
      const oldText=page.lines.slice(start-page.first,end-page.first+1).join('\n').replace(/\r$/,'')
      if (!oldText) throw Error('For a blank line include a nonempty neighbor.')
      return {...e,oldText}
    })
    return patchInput.parse({path:page.path,revision:page.revision,edits})
  }
}
