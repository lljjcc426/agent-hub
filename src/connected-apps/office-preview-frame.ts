import type { WordPreview } from './word-preview.ts'
import type { OfficeKind } from './office-operations.ts'

// Serialized into the isolated preview. Keep all dependencies inside this function.
export async function officePreviewFrame(kind: OfficeKind, edits: WordPreview['edits'], actor: string, original: boolean) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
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
    const exact = within('[data-path]').filter(node => node.dataset.path === normalized)
    if (exact.length) return exact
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
  type Box = { left:number; top:number; right:number; bottom:number }
  function appendCursor(anchor: HTMLElement, edit: WordPreview['edits'][number]) {
    const cursor = doc.createElement('span')
    cursor.className = 'acu-cursor'
    cursor.setAttribute('aria-hidden', 'true')
    const tip = doc.createElement('span')
    tip.className = 'acu-cursor-tip'
    const flag = doc.createElement('span')
    flag.className = 'acu-cursor-flag'
    const name = doc.createElement('strong')
    name.textContent = actor
    const label = doc.createElement('span')
    const zh = (navigator.language || '').startsWith('zh')
    const action = edit.kind === 'format' ? (zh ? '调整格式' : 'Formatting')
      : edit.kind?.startsWith('delete') ? (zh ? '删除' : 'Deleting')
      : edit.kind === 'set_formula' ? (zh ? '修改公式' : 'Editing formula')
      : (zh ? '修改内容' : 'Editing')
    label.textContent = action
    flag.append(name, label)
    cursor.append(tip, flag)
    outline.append(cursor)
    return (occupied: Box[]) => {
      const to = anchor.getBoundingClientRect()
      const root = outline.getBoundingClientRect()
      cursor.hidden = !to.width || !to.height || to.bottom <= 0 || to.top >= innerHeight ||
        to.right <= 0 || to.left >= innerWidth
      if (cursor.hidden) return
      const left = Math.max(0, to.left - root.left)
      const top = to.top - root.top
      cursor.style.left = left + 'px'
      cursor.style.top = top + 'px'
      const width = flag.offsetWidth
      const height = flag.offsetHeight
      const labelLeft = Math.max(0, Math.min(left + 10, innerWidth - width - 4))
      const below = Math.max(0, top + 12)
      const overlaps = (box: Box) => occupied.some(other =>
        box.left < other.right + 4 && box.right + 4 > other.left && box.top < other.bottom + 3 && box.bottom + 3 > other.top)
      const box = { left:labelLeft, top:below, right:labelLeft + width, bottom:below + height }
      while (box.bottom <= innerHeight && overlaps(box)) {
        box.top += height + 4
        box.bottom += height + 4
      }
      if (box.bottom > innerHeight) {
        box.top = Math.min(innerHeight - height, top - height - 4)
        box.bottom = box.top + height
        while (box.top >= 0 && overlaps(box)) {
          box.top -= height + 4
          box.bottom -= height + 4
        }
      }
      flag.style.left = labelLeft - left + 'px'
      flag.style.top = Math.max(0, box.top) - top + 'px'
      occupied.push(box)
    }
  }

  function inlineChanges(anchor: HTMLElement, edit: WordPreview['edits'][number]) {
    if (edit.kind?.startsWith('delete')) {
      anchor.classList.add('roppo-delete')
      return anchor
    }
    const matches: Text[] = []
    const walker = doc.createTreeWalker(anchor, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const entry = node as Text
      if (edit.oldText && entry.data.includes(edit.oldText) && !entry.parentElement?.closest('.roppo-suggestion')) matches.push(entry)
    }
    if (matches.length !== 1 &&
        (edit.kind === 'format' || kind !== 'excel' || edit.oldText !== '(empty)')) {
      anchor.classList.add('roppo-edit-outline')
      return anchor
    }
    const existing = matches[0]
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
      if (existing) {
        const del = doc.createElement('del')
        del.className = 'acu-sug-del'
        del.textContent = edit.oldText
        marker.append(del)
      }
      const ins = doc.createElement('ins')
      ins.className = 'acu-sug-ins'
      ins.textContent = edit.newText
      marker.append(ins)
    }
    if (existing) {
      const start = existing.data.indexOf(edit.oldText)
      const rest = existing.splitText(start)
      rest.splitText(edit.oldText.length)
      rest.replaceWith(marker)
    } else anchor.append(marker)
    return marker
  }

  const outline = doc.createElement('div')
  outline.className = 'roppo-cursors'
  const markers: { anchor: HTMLElement; position: (occupied: Box[]) => void }[] = []
  function position() {
    const occupied: Box[] = []
    for (const marker of markers) marker.position(occupied)
  }
  function reveal(anchor: HTMLElement, smooth: boolean) {
    const panel = anchor.closest<HTMLElement>('.sheet-content[data-sheet]')
    if (panel) selectSheet(sheets.findIndex(tab => tab.dataset.sheet === panel.dataset.sheet))
    anchor.scrollIntoView({ block:'center', inline:'nearest', behavior:smooth && !reducedMotion ? 'smooth' : 'instant' })
    position()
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
  let followTimer: number | undefined
  let watching = false
  function follow() {
    if (watching) return
    watching = true
    const visible = (anchor: Element) => {
      const rect = anchor.getBoundingClientRect()
      return !!rect.width && !!rect.height && rect.top >= 0 && rect.bottom <= innerHeight &&
        rect.left >= 0 && rect.right <= innerWidth
    }
    function step(index: number) {
      while (index > 0 && markers[index] && visible(markers[index]!.anchor)) index++
      const anchor = markers[index]?.anchor
      if (!anchor) { followTimer = undefined; report(); send('followed', view()); return }
      reveal(anchor, index > 0)
      if (index === 0 && !reducedMotion) outline.animate([{opacity:0}, {opacity:1}], {duration:220})
      followTimer = window.setTimeout(() => step(index + 1), reducedMotion ? 450 : 680)
    }
    step(0)
  }
  const stopFollowing = () => {
    if (followTimer === undefined) return
    clearTimeout(followTimer)
    report()
    send('followed', view())
  }
  window.addEventListener('wheel', stopFollowing, { passive:true })
  window.addEventListener('touchstart', stopFollowing, { passive:true })
  doc.addEventListener('click', event => {
    const link = (event.target as Element)?.closest?.('a[href]')
    if (link && !link.getAttribute('href')?.startsWith('#')) event.preventDefault()
  }, true)

  window.addEventListener('message', event => {
    if (event.source !== parent) return
    if (event.data?.officePreview === 'restore') { restore(event.data.value); send('restored', view()) }
    if (event.data?.officePreview === 'show' && original) follow()
  })
  let queued = false
  window.addEventListener('scroll', () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; position(); report() })
  }, true)
  window.addEventListener('resize', () => { fitSlides(); position() })

  // WordCLI paginates against paper dimensions and loaded text metrics. Wait for both
  // its asynchronous layout and image decoding before the parent brings this frame forward.
  if (doc.readyState !== 'complete') await new Promise<void>(resolve => window.addEventListener('load', () => resolve(), { once:true }))
  await Promise.allSettled([doc.fonts.ready, ...[...doc.images].map(img => img.decode())])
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
  if (original && edits.length) {
    doc.body.append(outline)
    for (const edit of edits) {
      const [target, ...ambiguous] = targetFor(edit)
      if (!target || ambiguous.length) continue
      const anchor = inlineChanges(target, edit)
      markers.push({ anchor, position: appendCursor(anchor, edit) })
    }
    if (markers.length) reveal(markers[0]!.anchor, false)
  }
  position()
  send('ready', { ...view(), cursors: markers.length })
}
