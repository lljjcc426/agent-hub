import type { WordPreview } from './word-preview.ts'
import type { OfficeKind } from './office-operations.ts'

// Serialized into the isolated preview. Keep all dependencies inside this function.
export async function officePreviewFrame(kind: OfficeKind, edits: WordPreview['edits'], actor: string, original: boolean, ordinals?: Record<string,number> | null) {
  let reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
  const doc = document
  const within = (selector: string, root: ParentNode = doc) => [...root.querySelectorAll<HTMLElement>(selector)]
  const send = (type: string, value?: unknown) => parent.postMessage({ officePreview: type, value }, '*')
  const getStyleRoot = () => kind === 'powerpoint' ? doc.querySelector<HTMLElement>('.main') :
    kind === 'excel' ? doc.querySelector<HTMLElement>('.sheet-content.active .table-wrapper') : null
  const scroller = () => getStyleRoot() ?? doc.scrollingElement ?? doc.documentElement
  const sheets = within('.sheet-tab[data-sheet]')
  const panels = within('.sheet-content[data-sheet]')
  let activeSheet = sheets.findIndex(tab => tab.classList.contains('active'))
  function selectSheet(index: number) {
    if (!sheets[index]) return
    activeSheet = index
    const id = sheets[index].dataset.sheet
    for (const tab of sheets) {
      const active = tab.dataset.sheet === id
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', String(active))
    }
    for (const panel of panels) panel.classList.toggle('active', panel.dataset.sheet === id)
  }
  sheets.forEach((tab, index) => {
    tab.addEventListener('click', () => { selectSheet(index); report() })
    tab.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); tab.click() }
    })
  })
  const pages = () => within(kind === 'powerpoint' ? '.slide-container' : '.page-wrapper:has(.page)')
  const pageIndex = () => {
    const top = getStyleRoot()?.getBoundingClientRect().top ?? 0
    const found = pages().findIndex(page => page.getBoundingClientRect().bottom > top + 12)
    return Math.max(0, found)
  }
  function view() {
    const root = scroller()
    const index = pageIndex()
    const page = pages()[index]
    const offset = page ? (getStyleRoot()?.getBoundingClientRect().top ?? 0) - page.getBoundingClientRect().top : 0
    return { top: root.scrollTop, left: root.scrollLeft, page: index, offset, sheet: sheets[activeSheet]?.textContent }
  }
  const report = () => send('view', view())

  function markPages() {
    const all = pages()
    all.forEach((page, index) => {
      let number = page.querySelector(':scope > .roppo-page-number')
      if (!number) {
        number = doc.createElement('div')
        number.className = 'roppo-page-number'
        page.append(number)
      }
      number.textContent = (index + 1) + ' / ' + all.length
    })
  }
  function fitSlides() {
    if (kind !== 'powerpoint') return
    const root = getStyleRoot()
    if (!root) return
    for (const slide of within('.slide')) {
      slide.style.transform = 'none'
      const scale = Math.min(1, Math.max(0.05, (root.clientWidth - 24) / Math.max(1, slide.offsetWidth)))
      slide.style.zoom = String(scale)
      const wrapper = slide.parentElement!
      wrapper.style.width = 'max-content'
      wrapper.style.height = 'auto'
    }
  }

  function targetFor(edit: WordPreview['edits'][number]) {
    const normalized = edit.target.replace('/body/tbl[','/body/table[')
      .replace(/^\/body\/p\[@paraId=([\da-f]{8})\]/i,(path,id:string)=>
        ordinals?.[id.toLowerCase()] ? '/body/p['+ordinals[id.toLowerCase()]+']' : path)
    const exact = within('[data-path]').filter(node => node.dataset.path === normalized)
    if (exact.length) {
      if (edit.kind === 'delete_image') return exact.flatMap(node => node.matches('img, svg') ? [node] : within('img, svg', node))
      return exact
    }
    if (kind !== 'word') return []
    const ancestor = normalized.replace(/\/r\[\d+\](?:\/drawing\[\d+\])?$/, '')
    const paragraphPath = ancestor.replace(/\/p\[[^\]]+\]$/, '')
    const candidates = within('[data-path]').filter(node => node.dataset.path === ancestor || node.dataset.path === paragraphPath)
    if (edit.kind === 'delete_image') {
      const candidatesWithImages = candidates.flatMap(node => within('img, svg', node))
      return candidatesWithImages.length === 1 ? candidatesWithImages : []
    }
    if (candidates.length > 1 && edit.oldText) return candidates.filter(node => node.textContent?.includes(edit.oldText))
    return candidates
  }
  type Point = { x: number; y: number }
  const ease = 'cubic-bezier(.22,1,.36,1)'
  function createCursor(nameText: string, color: string) {
    const cursor = doc.createElement('span')
    cursor.className = 'acu-cursor'
    cursor.style.setProperty('--acu-ink',color)
    cursor.setAttribute('aria-hidden', 'true')
    const visual = doc.createElement('span')
    visual.className = 'acu-cursor-visual'
    const tip = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    tip.setAttribute('class', 'acu-cursor-tip')
    tip.setAttribute('viewBox', '0 0 18 18')
    const arrow = doc.createElementNS(tip.namespaceURI, 'path')
    arrow.setAttribute('d', 'M1.5 1.5 16 7.5 9.5 10 7 16 1.5 1.5Z')
    tip.append(arrow)
    const pulse = doc.createElement('span')
    pulse.className = 'acu-cursor-pulse'
    const flag = doc.createElement('span')
    flag.className = 'acu-cursor-flag'
    const name = doc.createElement('strong')
    name.textContent = nameText
    const label = doc.createElement('span')
    flag.append(name, label)
    visual.append(tip, flag)
    cursor.append(pulse, visual)
    outline.append(cursor)
    let point = { x:0, y:0 }
    let labelWidth = 0
    let labelHeight = 0
    function position(next: Point) {
      point = next
      cursor.style.transform = `translate3d(${next.x}px,${next.y}px,0)`
      const left = Math.max(4, Math.min(next.x + 11, innerWidth - labelWidth - 6))
      const top = next.y + labelHeight + 16 < innerHeight ? next.y + 12 : Math.max(4, next.y - labelHeight - 6)
      flag.style.transform = `translate3d(${left - next.x}px,${top - next.y}px,0)`
    }
    const measure = () => { labelWidth = flag.offsetWidth; labelHeight = flag.offsetHeight }
    return {
      point: () => point, position,
      idle(value: boolean, visible = true) {
        cursor.classList.toggle('acu-cursor-idle',value)
        cursor.hidden = !visible
      },
      refresh: () => { measure(); position(point) },
      describe(edit: WordPreview['edits'][number]) {
        const zh = (navigator.language || '').startsWith('zh')
        const actions: Partial<Record<NonNullable<typeof edit.kind>, [string, string]>> = {
          format:['调整格式','Formatting'], set_formula:['修改公式','Editing formula'],
          delete_text:['删除文字','Removing text'], insert_text:['新增文字','Adding text'],
          delete_image:['删除图片','Removing image'], insert_image:['新增图片','Adding image'],
          delete_row:['删除表格行','Removing row'], delete_table:['删除表格','Removing table'],
          insert_table:['新增表格','Adding table'], delete_element:['删除元素','Removing element'],
        }
        label.textContent = (edit.kind ? actions[edit.kind] : undefined)?.[zh ? 0 : 1] ?? (zh ? '替换内容' : 'Replacing text')
        measure()
      },
      enter() {
        visual.animate([
          { opacity:0, transform:'translate(-4px,5px) scale(.81)' },
          { opacity:1, transform:'translate(0,0) scale(1)' },
        ], { duration:300, easing:ease })
      },
      land() {
        pulse.animate([
          { opacity:.38, transform:'scale(.45)' },
          { opacity:0, transform:'scale(1.65)' },
        ], { duration:440, easing:ease })
      },
      async leave(immediate = false) {
        if (immediate) { cursor.remove(); return }
        const style = getComputedStyle(visual)
        const from = { opacity:style.opacity, transform:style.transform }
        visual.getAnimations().forEach(animation => animation.cancel())
        const exit = visual.animate([from, { opacity:0, transform:'translate(0,-5px) scale(.92)' }],
          { duration:200, easing:'cubic-bezier(.4,0,.65,1)', fill:'forwards' })
        await exit.finished.catch(() => {})
        cursor.remove()
      },
    }
  }

  type EditUndo = (revert:()=>void, commit?:()=>void)=>void
  function editRange(anchor: HTMLElement, oldText: string) {
    if (!oldText) return
    const previous = within('.roppo-suggestion[data-office-committed] > .acu-sug-ins',anchor)
      .filter(node=>node.textContent===oldText)
    if (previous.length===1) previous[0]!.parentElement!.replaceWith(doc.createTextNode(oldText))
    const nodes: Text[] = []
    const walker = doc.createTreeWalker(anchor, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const entry = node as Text
      if (!entry.parentElement?.closest('.roppo-suggestion')) nodes.push(entry)
    }
    const matches = nodes.filter(node=>node.data.includes(oldText))
    if (matches.length === 1) {
      const node = matches[0]!
      const start = node.data.indexOf(oldText)
      if (node.data.indexOf(oldText,start+1) !== -1) return
      const range = doc.createRange()
      range.setStart(node,start)
      range.setEnd(node,start+oldText.length)
      return range
    }
    if (matches.length || kind !== 'word' || anchor.querySelector('.roppo-suggestion')) return
    // Word can present one run as several styled spans and render spaces as nonbreaking spaces.
    const normalize = (text: string) => text.replace(/\u00a0/g,' ')
    const text = normalize(nodes.map(node=>node.data).join(''))
    const wanted = normalize(oldText)
    const start = text.indexOf(wanted)
    if (start<0 || text.indexOf(wanted,start+1)!==-1) return
    const end = start+wanted.length
    const range = doc.createRange()
    let offset = 0
    for (const node of nodes) {
      const next = offset+node.length
      if (start>=offset && start<next) range.setStart(node,start-offset)
      if (end>offset && end<=next) {
        range.setEnd(node,end-offset)
        return range
      }
      offset = next
    }
  }

  function inlineChanges(anchor: HTMLElement, edit: WordPreview['edits'][number], undo?: EditUndo) {
    const selection = editRange(anchor, edit.oldText)
    if (!selection && edit.kind !== 'insert_text' &&
        (edit.kind === 'format' || kind !== 'excel' || edit.oldText !== '(empty)')) {
      anchor.classList.add('roppo-edit-outline')
      undo?.(()=>anchor.classList.remove('roppo-edit-outline'))
      return anchor
    }
    const marker = doc.createElement('span')
    marker.className = 'roppo-suggestion'
    if (edit.kind === 'format') {
      marker.classList.add('roppo-edit-outline')
      marker.textContent = edit.oldText
      const format = edit.format
      if (format) {
        if (format.font) marker.style.fontFamily = format.font
        if (format.fontSize) marker.style.fontSize = format.fontSize + 'pt'
        if (format.bold !== undefined) marker.style.fontWeight = format.bold ? 'bold' : 'normal'
        if (format.italic !== undefined) marker.style.fontStyle = format.italic ? 'italic' : 'normal'
        if (format.underline !== undefined) marker.style.textDecoration = format.underline ? 'underline' : 'none'
        if (format.color) marker.style.color = format.color
        if ('fill' in format && format.fill) anchor.style.backgroundColor = format.fill
      }
    } else {
      if (selection) {
        const del = doc.createElement('del')
        del.className = 'acu-sug-del'
        del.textContent = selection.toString()
        marker.append(del)
      }
      if (edit.kind !== 'delete_text') {
        const ins = doc.createElement('ins')
        ins.className = 'acu-sug-ins'
        ins.textContent = edit.newText
        marker.append(ins)
      }
    }
    if (selection) {
      const previous = selection.extractContents()
      selection.insertNode(marker)
      undo?.(()=>marker.replaceWith(previous),()=>{ marker.dataset.officeCommitted='' })
    } else {
      anchor.append(marker)
      undo?.(()=>marker.remove(),()=>{ marker.dataset.officeCommitted='' })
    }
    return marker
  }

  function insertBlock(anchor: HTMLElement, edit: WordPreview['edits'][number]) {
    const block = doc.createElement('div')
    block.className = 'acu-insert-block'
    block.style.height = '0px'
    block.style.visibility = 'hidden'
    if (edit.kind === 'insert_image' && edit.image && /^data:image\/(png|jpe?g|webp|gif);base64,[\w+/=]+$/i.test(edit.image.source)) {
      const img = doc.createElement('img')
      img.alt = edit.image.description
      img.src = edit.image.source
      block.append(img)
    } else if (edit.kind === 'insert_table' && edit.table?.length) {
      const table = doc.createElement('table')
      const body = table.createTBody()
      for (const [index, values] of edit.table.entries()) {
        const row = body.insertRow()
        for (const value of values) {
          const cell = doc.createElement(index === 0 ? 'th' : 'td')
          cell.textContent = value
          row.append(cell)
        }
      }
      block.append(table)
    }
    if (!block.firstChild) return anchor
    const placement = anchor.closest('p,table,figure') ?? anchor
    placement.after(block)
    return block
  }

  async function animateEdit(element: HTMLElement, frames: Keyframe[], duration: number, signal: AbortSignal) {
    if (reducedMotion || signal.aborted) return
    const animation = element.animate(frames, { duration, easing:ease })
    const cancel = () => animation.cancel()
    signal.addEventListener('abort', cancel, { once:true })
    await animation.finished.catch(() => {})
    signal.removeEventListener('abort', cancel)
  }

  async function showEdit(anchor: HTMLElement, edit: WordPreview['edits'][number], signal: AbortSignal,
    followAnchor?: (node: HTMLElement) => void, undo?: EditUndo) {
    if (edit.kind === 'insert_image' || edit.kind === 'insert_table') {
      const block = insertBlock(anchor, edit)
      if (block === anchor) return
      undo?.(()=>block.remove())
      await Promise.allSettled(within('img', block).map(img => (img as HTMLImageElement).decode()))
      block.style.height = ''
      block.style.visibility = ''
      followAnchor?.(block)
      const height = block.getBoundingClientRect().height
      await animateEdit(block, [
        { height:'0px', opacity:0, transform:'translateY(7px) scale(.985)', clipPath:'inset(0 0 100% 0 round 6px)' },
        { height:height+'px', opacity:1, transform:'translateY(0) scale(1)', clipPath:'inset(0 0 0 0 round 6px)' },
      ], 540, signal)
      return
    }
    if (edit.kind === 'delete_image' || edit.kind === 'delete_table' || edit.kind === 'delete_row' || edit.kind === 'delete_element') {
      const target = edit.kind === 'delete_row' ? anchor.closest<HTMLElement>('tr') ?? anchor
        : edit.kind === 'delete_table' ? anchor.closest<HTMLElement>('table') ?? anchor : anchor
      const neighbors: { node: HTMLElement; top: number }[] = []
      let sibling = target.nextElementSibling
      while (sibling instanceof HTMLElement && neighbors.length < 6) {
        neighbors.push({ node:sibling, top:sibling.getBoundingClientRect().top })
        sibling = sibling.nextElementSibling
      }
      const previousDisplay = target.style.display
      undo?.(()=>{ target.style.display=previousDisplay })
      target.classList.add('acu-remove')
      await animateEdit(target, [{ opacity:1, scale:'1' }, { opacity:.8, offset:.32 },
        { opacity:0, scale:'.97', clipPath:'inset(0 0 95% 0)' }], 470, signal)
      target.classList.remove('acu-remove')
      if (signal.aborted) return
      target.style.display = 'none'
      position()
      const following = neighbors.map(({ node, top }) => ({ node, delta:top - node.getBoundingClientRect().top }))
      await Promise.all(following.filter(({ delta }) => Math.abs(delta) > 1).map(({ node, delta }) =>
        animateEdit(node, [{ translate:`0 ${delta}px` }, { translate:'0 0' }], 240, signal)))
      return
    }
    const marker = inlineChanges(anchor, edit, undo)
    followAnchor?.(marker)
    const removed = marker.querySelector<HTMLElement>('.acu-sug-del')
    const inserted = marker.querySelector<HTMLElement>('.acu-sug-ins')
    const animations: Promise<void>[] = []
    if (removed && edit.kind === 'delete_text') {
      removed.style.overflow = 'hidden'
      removed.style.verticalAlign = 'bottom'
      const width = removed.getBoundingClientRect().width
      animations.push(animateEdit(removed, [
        { opacity:1, color:'#b34b53', maxWidth:width+'px' },
        { opacity:0, color:'#b34b53', maxWidth:'0px', marginRight:'0px' },
      ], 400, signal))
    } else if (removed) animations.push(animateEdit(removed, [{ opacity:1, color:'#b34b53' }, { opacity:.58, color:'inherit' }], 320, signal))
    if (inserted) animations.push(animateEdit(inserted, [
      { opacity:0, clipPath:'inset(0 100% 0 0)', transform:'translateY(4px)' },
      { opacity:1, clipPath:'inset(0 0 0 0)', transform:'translateY(0)' },
    ], 460, signal))
    if (!animations.length) animations.push(animateEdit(marker,
      [{ backgroundColor:'#27a87948' }, { backgroundColor:getComputedStyle(marker).backgroundColor }], 510, signal))
    await Promise.all(animations)
    if (removed && edit.kind === 'delete_text' && !signal.aborted) removed.style.display = 'none'
  }

  const outline = doc.createElement('div')
  outline.className = 'roppo-cursors'
  type Marker = { anchor: HTMLElement; edit: WordPreview['edits'][number] }
  type Cursor = { pointer: ReturnType<typeof createCursor>; anchor: HTMLElement; active: boolean; moving: boolean }
  const markers: Marker[] = []
  const cursors = new Map<string, Cursor>()
  const participant = (edit: Marker['edit']) => edit.participant?.id ?? 'primary'
  let ready = false
  let playback: AbortController | undefined
  let scroll: AbortController | undefined
  const viewWaiters = new Set<()=>void>()
  const visibleEdits = new Set<HTMLElement>()
  let watching = false
  const tracks = new Map<string,Promise<void>>()
  const blocks = new WeakMap<HTMLElement,Promise<void>>()
  const colors = ['#09856e','#316cce','#8953bc','#b3612c','#b94d79']
  const assignedColors = new Map<string,string>()
  const operations = new Map<string,{ cancel:AbortController; undo:(()=>void)[]; confirm:(()=>void)[]; applied:boolean; finished:boolean }>()


  const destination = (anchor: HTMLElement): Point => {
    const rect = anchor.getBoundingClientRect()
    return { x:Math.max(4, Math.min(innerWidth - 18, rect.left + 1)), y:Math.max(4, Math.min(innerHeight - 18, rect.top + 2)) }
  }
  function visibleAnchor(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect()
    const bounds = getStyleRoot()?.getBoundingClientRect() ?? { top:0, left:0, right:innerWidth, bottom:innerHeight }
    return rect.width>0 && rect.height>0 && rect.bottom>bounds.top && rect.top<bounds.bottom &&
      rect.right>bounds.left && rect.left<bounds.right
  }
  function position() {
    for (const { pointer, anchor, active, moving } of cursors.values()) {
      if (moving) continue
      const visible = visibleAnchor(anchor)
      pointer.idle(!active, visible)
      if (visible) pointer.position(destination(anchor))
    }
  }
  function selectAnchorSheet(anchor: HTMLElement) {
    const panel = anchor.closest<HTMLElement>('.sheet-content[data-sheet]')
    if (panel && !panel.classList.contains('active'))
      selectSheet(sheets.findIndex(tab => tab.dataset.sheet === panel.dataset.sheet))
  }
  function restore(input: ReturnType<typeof view>) {
    if (!input) return
    if (typeof input.sheet === 'string') {
      const index = sheets.findIndex(tab => tab.textContent === input.sheet)
      if (index !== -1) selectSheet(index)
    }
    const root = scroller()
    const page = pages()[Math.min(Math.max(0, input.page), pages().length - 1)]
    const top = page ? root.scrollTop + page.getBoundingClientRect().top -
      (getStyleRoot()?.getBoundingClientRect().top ?? 0) + input.offset : input.top
    root.scrollTo({ top, left: input.left, behavior: 'instant' })
    position()
  }
  function dwell(ms: number, signal: AbortSignal) {
    return new Promise<void>(resolve => {
      if (signal.aborted) { resolve(); return }
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = window.setTimeout(done, ms)
      signal.addEventListener('abort', done, { once:true })
    })
  }

  function animateFrames(duration: number, signal: AbortSignal, paint: (progress: number) => void) {
    const start = performance.now()
    return new Promise<void>(resolve => {
      let frame = 0
      const stop = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort', stop); resolve() }
      function draw(time: number) {
        const progress = Math.min(1, Math.max(0, (time - start) / duration))
        paint(progress)
        if (progress === 1) stop()
        else frame = requestAnimationFrame(draw)
      }
      if (signal.aborted) { resolve(); return }
      signal.addEventListener('abort', stop, { once:true })
      frame = requestAnimationFrame(draw)
    })
  }

  function scrollToAnchor(anchor: HTMLElement, signal: AbortSignal) {
    selectAnchorSheet(anchor)
    const root = scroller()
    const bounds = getStyleRoot()?.getBoundingClientRect() ?? { top:0, left:0, right:innerWidth, bottom:innerHeight }
    const box = anchor.getBoundingClientRect()
    const from = { y:root.scrollTop, x:root.scrollLeft }
    const clamp = (value: number, max: number) => Math.min(Math.max(0, max), Math.max(0, value))
    const toY = box.top < bounds.top + 24 || box.bottom > bounds.bottom - 24
      ? clamp(from.y + box.top - bounds.top - (bounds.bottom - bounds.top - Math.min(box.height, root.clientHeight)) / 2,
        root.scrollHeight - root.clientHeight) : from.y
    const toX = box.left < bounds.left + 12 || box.left > bounds.right - 34
      ? clamp(from.x + box.left - bounds.left - 24, root.scrollWidth - root.clientWidth) : from.x
    const distance = Math.hypot(toY - from.y, toX - from.x)
    if (distance < 2) return
    if (reducedMotion) {
      root.scrollTo({ top:toY, left:toX, behavior:'instant' })
      return
    }
    return animateFrames(Math.min(850, 320 + Math.sqrt(distance) * 12), signal, progress => {
      const eased = progress < .5 ? 4 * progress ** 3 : 1 - 4 * (1 - progress) ** 3
      root.scrollTo({ top:from.y + (toY - from.y) * eased, left:from.x + (toX - from.x) * eased, behavior:'instant' })
    })
  }

  function glide(pointer: ReturnType<typeof createCursor>, anchor: HTMLElement, duration: number, signal: AbortSignal) {
    const from = pointer.point()
    const to = destination(anchor)
    return animateFrames(duration, signal, progress => {
      const eased = 1 - (1 - progress) ** 3
      const arc = Math.sin(progress * Math.PI) * Math.min(26, Math.abs(from.y - to.y) * .14)
      pointer.position({ x:from.x + (to.x - from.x) * eased + arc, y:from.y + (to.y - from.y) * eased })
    })
  }

  function cursorFor(id: string, mark: Marker) {
    const existing = cursors.get(id)
    if (existing) return existing
    const color = assignedColors.get(id) ?? colors[assignedColors.size%colors.length]!
    assignedColors.set(id,color)
    const pointer = createCursor(mark.edit.participant?.name??actor,color)
    pointer.position(destination(mark.anchor))
    pointer.enter()
    const entry = {pointer,anchor:mark.anchor,active:false,moving:false}
    cursors.set(id,entry)
    return entry
  }

  function viewChanged() {
    for (const wake of viewWaiters) wake()
  }

  function waitForView(signal: AbortSignal) {
    return new Promise<void>(resolve=>{
      if (signal.aborted) { resolve(); return }
      const wake = () => {
        viewWaiters.delete(wake)
        signal.removeEventListener('abort',wake)
        resolve()
      }
      viewWaiters.add(wake)
      signal.addEventListener('abort',wake,{once:true})
    })
  }

  function editFitsView(anchor: HTMLElement) {
    if (!visibleAnchor(anchor)) return false
    const box = anchor.getBoundingClientRect()
    const bounds = getStyleRoot()?.getBoundingClientRect() ?? {top:0,bottom:innerHeight}
    return box.top>=bounds.top+12 && (box.bottom<=bounds.bottom-12 || box.height>=bounds.bottom-bounds.top-24)
  }

  async function bringIntoView(anchor: HTMLElement, signal: AbortSignal): Promise<(() => void) | undefined> {
    while (!signal.aborted && anchor.isConnected) {
      if (!scroll && editFitsView(anchor)) return
      // Each track can start as soon as it is visible. Only moving the one pane needs a lease.
      if (!scroll && ![...visibleEdits].some(visibleAnchor)) {
        const current = new AbortController()
        scroll = current
        const release = () => {
          if (scroll!==current) return
          scroll=undefined
          viewChanged()
        }
        try {
          await scrollToAnchor(anchor,AbortSignal.any([signal,current.signal]))
          return release
        } catch (error) {
          release()
          throw error
        }
      }
      await waitForView(signal)
    }
  }

  async function playMarker(id: string, marker: Marker, signal: AbortSignal, undo?: EditUndo) {
    const {anchor,edit} = marker
    if (signal.aborted) return
    const release = await bringIntoView(anchor,signal)
    if (signal.aborted || !anchor.isConnected) { release?.(); return }
    visibleEdits.add(anchor)
    release?.()
    let entry: Cursor | undefined
    try {
      if (reducedMotion) { await showEdit(anchor,edit,signal,undefined,undo); return }
      entry = cursorFor(id,marker)
      entry.active = true
      entry.moving = true
      entry.pointer.idle(false,visibleAnchor(anchor))
      entry.pointer.describe(edit)
      const target = destination(anchor)
      const from = entry.pointer.point()
      if (Math.hypot(from.x-target.x,from.y-target.y)<4 || !visibleAnchor(entry.anchor))
        entry.pointer.position({ x:Math.max(4,target.x-27), y:Math.min(innerHeight-18,target.y+14) })
      await glide(entry.pointer,anchor,410,signal)
      if (signal.aborted) return
      entry.moving = false
      entry.anchor = anchor
      entry.pointer.land()
      position()
      await showEdit(anchor,edit,signal,node=>{ entry!.anchor=node; position() },undo)
      await dwell(170,signal)
    } finally {
      if (entry) {
        entry.active = false
        entry.moving = false
      }
      visibleEdits.delete(anchor)
      position()
      viewChanged()
    }
  }

  function enqueue(id: string, edits: Marker['edit'][], signal: AbortSignal,
    undo?: EditUndo) {
    const task = (tracks.get(id)??Promise.resolve()).then(async()=>{
      for (const edit of edits) {
        if (signal.aborted) break
        const [anchor,...ambiguous] = targetFor(edit)
        if (!anchor || ambiguous.length) continue
        const block = anchor.closest<HTMLElement>('p,td,th')??anchor
        const animation = (blocks.get(block)??Promise.resolve()).then(()=>playMarker(id,{anchor,edit},signal,undo))
        const settled = animation.catch(()=>{})
        blocks.set(block,settled)
        try { await animation } finally { if (blocks.get(block)===settled) blocks.delete(block) }
      }
    })
    const tail = task.catch(()=>{})
    tracks.set(id,tail)
    return task.finally(async()=>{
      if (tracks.get(id)!==tail) return
      tracks.delete(id)
      const entry = cursors.get(id)
      if (!entry) return
      cursors.delete(id)
      await entry.pointer.leave(reducedMotion)
    })
  }

  function receiveOperation(key: string, changes: Marker['edit'][], applied: boolean) {
    if (operations.has(key)) return
    const operation = {cancel:new AbortController(),undo:[] as (()=>void)[],confirm:[] as (()=>void)[],applied,finished:false}
    operations.set(key,operation)
    void enqueue(participant(changes[0]!),changes,operation.cancel.signal,(action,commit)=>{
      if (operation.applied) { commit?.(); return }
      operation.undo.push(action)
      if (commit) operation.confirm.push(commit)
    }).catch(()=>{}).finally(()=>{
      operation.finished=true
      if (operation.applied) operation.undo.length=0
      send('operationFinished',key)
    })
  }

  function settleOperation(key: string, applied: boolean) {
    const operation = operations.get(key)
    if (!operation) { if (!applied) send('operationFinished',key); return }
    if (applied) {
      operation.applied=true
      for (const confirm of operation.confirm) confirm()
      operation.confirm.length=0
      operation.undo.length=0
    } else {
      operation.cancel.abort()
      for (const undo of operation.undo.reverse()) undo()
      operation.undo.length=0
      operation.confirm.length=0
      if (operation.finished) send('operationFinished',key)
    }
  }

  async function follow() {
    if (watching) return
    watching = true
    playback = new AbortController()
    const { signal } = playback
    try {
      const byAgent = new Map<string,Marker['edit'][]>()
      for (const edit of edits) {
        const id = participant(edit)
        const actions = byAgent.get(id)??[]
        actions.push(edit)
        byAgent.set(id,actions)
      }
      await Promise.allSettled([...byAgent].map(([id,actions])=>enqueue(id,actions,signal)))
    } finally {
      playback = undefined
      report()
      send('followed',view())
    }
  }
  const stopFollowing = () => {
    playback?.abort()
    if (!scroll) return
    scroll.abort()
    const root = scroller()
    root.scrollTo({ top:root.scrollTop,left:root.scrollLeft,behavior:'instant' })
  }
  window.addEventListener('wheel', stopFollowing, { passive:true })
  window.addEventListener('touchstart', stopFollowing, { passive:true })
  doc.addEventListener('click', event => {
    const link = (event.target as Element)?.closest?.('a[href]')
    if (link && !link.getAttribute('href')?.startsWith('#')) event.preventDefault()
  }, true)

  window.addEventListener('message', event => {
    if (event.source !== parent) return
    if (event.data?.officePreview === 'status' && ready) send('ready', { ...view(), cursors:markers.length })
    if (event.data?.officePreview === 'restore') { restore(event.data.value); send('restored', view()) }
    if (ordinals && ready && event.data?.officePreview === 'operation' &&
        typeof event.data.key==='string' && Array.isArray(event.data.edits) && event.data.edits.length) {
      if (typeof event.data.reducedMotion==='boolean') reducedMotion=event.data.reducedMotion
      receiveOperation(event.data.key,event.data.edits,event.data.applied===true)
    }
    if (ordinals && ready && event.data?.officePreview==='operationState' && typeof event.data.key==='string')
      settleOperation(event.data.key,event.data.applied===true)
    if (event.data?.officePreview === 'show' && original && !watching) {
      if (typeof event.data.reducedMotion === 'boolean') reducedMotion = event.data.reducedMotion
      void follow()
    }
  })
  let queued = false
  window.addEventListener('scroll', () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; position(); report(); if (!scroll) viewChanged() })
  }, true)
  window.addEventListener('resize', () => { fitSlides(); for(const {pointer} of cursors.values())pointer.refresh(); position() })

  // WordCLI paginates against paper dimensions and loaded text metrics. Wait for both
  // its asynchronous layout and image decoding before the parent brings this frame forward.
  function preload(work: Promise<unknown>) {
    let limit = 0
    const deadline = new Promise<void>(resolve => { limit = window.setTimeout(resolve, 2400) })
    return Promise.race([work, deadline]).finally(() => clearTimeout(limit))
  }
  if (doc.readyState !== 'complete') await preload(new Promise<void>(resolve => window.addEventListener('load', () => resolve(), { once:true })))
  await preload(Promise.allSettled([doc.fonts.ready, ...[...doc.images].map(img => img.decode())]))
  fitSlides()
  if (kind === 'word') {
    await new Promise<void>(resolve => {
      let idle: number
      const finish = () => { clearTimeout(idle); clearTimeout(limit); observer.disconnect(); resolve() }
      const settle = () => { clearTimeout(idle); idle = window.setTimeout(finish, 280) }
      const observer = new MutationObserver(settle)
      const limit = window.setTimeout(finish, 3000)
      observer.observe(doc.body, { childList:true, subtree:true })
      settle()
    })
  }
  markPages()
  if (original && (edits.length || ordinals)) {
    doc.body.append(outline)
    for (const edit of edits) {
      const [target, ...ambiguous] = targetFor(edit)
      if (!target || ambiguous.length) continue
      markers.push({ anchor:target, edit })
    }
  }
  position()
  ready = true
  send('ready', { ...view(), cursors: markers.length })
}
