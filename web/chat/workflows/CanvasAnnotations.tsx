import {Crosshair, Tag, X} from 'lucide-react'
import {useEffect, useRef, useState, type PointerEvent, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {useReactFlow, useStore} from '@xyflow/react'
import {TextAreaField} from '../../ui/controls.tsx'
import {GlassButton} from '../lumina/LuminaPrimitives.tsx'
import type {Labels} from './FlowCanvas.tsx'

type Point = {x: number; y: number}
type Region = Point & {width: number; height: number}
type Target = {kind: 'node' | 'edge'; id: string}
export type WorkflowAnnotation = {
  number: number
  title: string
  instruction: string
  targets: Target[]
  point: Point
  region?: Region
}

export function CanvasAnnotationIcon({size = 14}: {size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 9V7a3 3 0 0 1 3-3h2m4 0h2a3 3 0 0 1 3 3v2M4 14v2a3 3 0 0 0 3 3h2" />
    <path d="m12.2 12.5 2.2 8a.5.5 0 0 0 .9.1l1.8-3.3 3.4-1.6a.5.5 0 0 0-.1-.9l-7.6-2.9a.5.5 0 0 0-.6.6Z" />
  </svg>
}

function rectangle(start: Point, end: Point): Region {
  return {x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y)}
}

function targetsInRegion(canvas: HTMLElement, region: Region): Target[] {
  const right = region.x + region.width, bottom = region.y + region.height
  const nodes = [...canvas.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')].filter(node => {
    const bounds = node.getBoundingClientRect()
    return bounds.left <= right && bounds.right >= region.x && bounds.top <= bottom && bounds.bottom >= region.y
  }).map(node => ({kind: 'node' as const, id: node.dataset.id!}))
  const edges = [...canvas.querySelectorAll<SVGPathElement>('.react-flow__edge[data-id] .wf-edge-path')].flatMap(path => {
    const matrix = path.getScreenCTM()
    if (!matrix) return []
    const length = path.getTotalLength()
    const samples = Math.max(1, Math.ceil(length * Math.abs(matrix.a) / 6))
    for (let index = 0; index <= samples; index++) {
      const {x, y} = path.getPointAtLength(index * length / samples).matrixTransform(matrix)
      if (x >= region.x && x <= right && y >= region.y && y <= bottom) {
        return [{kind: 'edge' as const, id: path.closest<SVGElement>('.react-flow__edge')!.dataset.id!}]
      }
    }
    return []
  })
  return [...nodes, ...edges]
}

export function CanvasAnnotations({canvas, active, close, busy, label, submit, L}: {
  canvas: RefObject<HTMLDivElement | null>
  active: boolean
  close: () => void
  busy: boolean
  label: (target: Target) => string
  submit: (annotations: WorkflowAnnotation[]) => Promise<void>
  L: Labels
}) {
  const {screenToFlowPosition} = useReactFlow()
  const [panX, panY, zoom] = useStore(state => state.transform)
  const [items, setItems] = useState<WorkflowAnnotation[]>([])
  const [selected, setSelected] = useState<number>()
  const [space, setSpace] = useState(false)
  const [drag, setDrag] = useState<Region>()
  const start = useRef<Point | undefined>(undefined)
  const nextNumber = useRef(1)
  const current = items.find(item => item.number === selected)
  const toScreen = ({x, y}: Point) => ({left: x * zoom + panX, top: y * zoom + panY})

  useEffect(() => {
    if (!active) return
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (selected !== undefined) setSelected(undefined)
        else close()
      }
      if (event.code === 'Space' && !(event.target instanceof Element &&
        event.target.closest('input, textarea, select, button, [contenteditable=true]'))) {
        event.preventDefault()
        setSpace(true)
      }
    }
    function keyup(event: KeyboardEvent) {
      if (event.code === 'Space') setSpace(false)
    }
    const reset = () => setSpace(false)
    window.addEventListener('keydown', keydown)
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('keyup', keyup)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [active, close, selected])

  function finish(event: PointerEvent<HTMLDivElement>) {
    const origin = start.current
    const shell = canvas.current
    start.current = undefined
    setDrag(undefined)
    if (!origin || !shell) return
    const end = {x: event.clientX, y: event.clientY}
    const region = rectangle(origin, end)
    const isRegion = Math.max(region.width, region.height) > 5
    let targets: Target[] = []
    if (isRegion) {
      targets = targetsInRegion(shell, region)
    } else {
      const element = document.elementsFromPoint(end.x, end.y)
        .filter(hit => shell.contains(hit))
        .map(hit => hit.closest<HTMLElement>('.react-flow__node[data-id], .react-flow__edge[data-id], .wf-edge-overlay[data-id]'))
        .find(hit => hit !== null)
      if (element?.dataset.id) targets = [{kind: element.classList.contains('react-flow__node') ? 'node' : 'edge', id: element.dataset.id}]
      if (!targets.length) {
        const nearby = targetsInRegion(shell, {x: end.x - 9, y: end.y - 9, width: 18, height: 18})
        if (nearby.length === 1) targets = nearby
      }
      const target = targets[0]
      const existing = target && items.find(item => !item.region && item.targets[0]?.id === target.id &&
        item.targets[0]?.kind === target.kind)
      if (existing) {
        setSelected(existing.number)
        return
      }
    }
    const point = screenToFlowPosition(isRegion ? region : end, {snapToGrid: false})
    const number = nextNumber.current++
    const nodes = targets.filter(target => target.kind === 'node')
    if (nodes.length) targets = nodes
    const title = targets.length > 1 ? L(`${targets.length} selected`, `已框选 ${targets.length} 项`) :
      targets[0] ? label(targets[0]) : L('Empty area','空白位置')
    setItems(previous => [...previous, {
      number, point, targets, title, instruction: '',
      ...(isRegion ? {region: {...point, width: region.width / zoom, height: region.height / zoom}} : {}),
    }])
    setSelected(number)
  }

  if (!active) return null
  const editorHost = canvas.current?.parentElement
  return <><div className="wf-annotations">
    <div className="wf-annotation-hit" data-panning={space} aria-hidden="true"
      onContextMenu={event => event.preventDefault()}
      onPointerDown={event => {
        if (busy || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = {x: event.clientX, y: event.clientY}
      }}
      onPointerMove={event => {
        if (start.current) setDrag(rectangle(start.current, {x: event.clientX, y: event.clientY}))
      }}
      onPointerUp={finish}
      onPointerCancel={() => { start.current = undefined; setDrag(undefined) }} />
    {drag && <div className="wf-annotation-region" style={{
      left: drag.x - (canvas.current?.getBoundingClientRect().left ?? 0),
      top: drag.y - (canvas.current?.getBoundingClientRect().top ?? 0), width: drag.width, height: drag.height,
    }} />}
    {items.map(item => <div key={item.number} className="wf-annotation-anchor" style={toScreen(item.point)}>
      {item.region && <div className="wf-annotation-region" style={{width: item.region.width * zoom, height: item.region.height * zoom}} />}
      <button type="button" className="wf-annotation-pin" aria-label={item.number + ' · ' + item.title}
        aria-pressed={selected === item.number} onClick={() => setSelected(item.number)}>{item.number}</button>
    </div>)}
    <div className="wf-annotation-hint" role="status">
      <Crosshair size={14} />
      <span>{L('Click or drag to annotate.', '点击或拖框标注。')}</span>
      <button type="button" className="wf-node-mini-btn" aria-label={L('Exit annotation mode', '退出标注模式')} onClick={close}>
        <X size={15} />
      </button>
    </div>
    </div>
    {items.length > 0 && editorHost && createPortal(<section className="wf-annotation-editor" aria-label={L('Workflow annotations', '修改标注')}>
      <div className="wf-annotation-tags">
        {items.map(item => <span key={item.number} className="wf-annotation-tag" data-selected={item.number === selected}>
          <button type="button" aria-pressed={item.number === selected} onClick={() => setSelected(item.number)}>
            <Tag size={12} /> {item.number} · {item.title}
          </button>
          <button type="button" aria-label={L('Remove annotation', '删除标注') + ' ' + item.number} disabled={busy}
            onClick={() => {
              setItems(previous => previous.filter(entry => entry.number !== item.number))
              if (selected === item.number) setSelected(undefined)
            }}><X size={12} /></button>
        </span>)}
      </div>
      {current && <TextAreaField key={current.number} autoFocus rows={2} disabled={busy}
        aria-label={L('Change for this annotation', '这处要怎么改？')}
        placeholder={L('What should change here?', '这处要怎么改？')} value={current.instruction}
        onChange={event => {
          const instruction = event.target.value
          setItems(previous => previous.map(item => item.number === current.number ? {...item, instruction} : item))
        }} />}
      <div className="wf-btn-row wf-btn-row-end">
        <GlassButton size="sm" tone="primary" busy={busy}
          onClick={() => void submit(items).then(() => {
            setItems([])
            setSelected(undefined)
            nextNumber.current = 1
          }, () => {})}>{L('Add to conversation','带入当前对话')}</GlassButton>
      </div>
    </section>, editorHost)}
  </>
}
