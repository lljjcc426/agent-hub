import '../../src/ui/form-menus.js'
import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ComponentPropsWithRef,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'
import { SelectionIndicator } from './transitions.tsx'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'primary' | 'secondary' | 'quiet'
  busy?: boolean
}
export function Button({
  tone = 'secondary',
  busy,
  disabled,
  type = 'button',
  className = '',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={'rp-button ' + className}
      data-tone={tone}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy && <LoaderCircle className="rp-spin" size={16} aria-hidden="true" />}
      {children}
    </button>
  )
}

export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      {...props}
      className={'rp-icon-button ' + className}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  )
}

/** A field with an external or wrapping label. */
export function InputControl({ className = '', ...props }: ComponentPropsWithRef<'input'>) {
  return <input {...props} className={'rp-field-input ' + className} />
}

export function TextField({
  label,
  icon,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; icon?: ReactNode }) {
  return (
    <label className={'rp-input ' + className}>
      {icon && <span aria-hidden="true">{icon}</span>}
      <input {...props} aria-label={label} />
    </label>
  )
}

export function TextAreaField({
  label, ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string }) {
  return <textarea {...props} className={'rp-textarea ' + (props.className || '')} aria-label={label ?? props['aria-label']} />
}

type ParsedOption = { value: string; label: string; disabled?: boolean }

function extractSelectOptions(children: ReactNode): ParsedOption[] {
  const result: ParsedOption[] = []
  const visit = (node: ReactNode) => {
    for (const child of Children.toArray(node)) {
      if (!isValidElement(child)) continue
      const el = child as ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>
      if (el.type === 'option') {
        const text = Children.toArray(el.props.children)
          .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : ''))
          .join('')
          .trim()
        const val = el.props.value !== undefined ? String(el.props.value) : text
        result.push({ value: val, label: text || val, disabled: !!el.props.disabled })
      } else if (el.props?.children) {
        visit(el.props.children)
      }
    }
  }
  visit(children)
  return result
}

export function SelectField({
  label,
  className = '',
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  id,
  multiple,
  name,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  if (multiple) {
    return (
      <select
        {...rest}
        id={id}
        name={name}
        multiple
        disabled={disabled}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        className={'rp-select-field ' + className}
        aria-label={label ?? ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
      >
        {children}
      </select>
    )
  }

  const autoId = useId()
  const listId = autoId + '-select-list'
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const options = useMemo(() => extractSelectOptions(children), [children])
  const [uncontrolled, setUncontrolled] = useState(() =>
    defaultValue !== undefined ? String(defaultValue) : options[0]?.value ?? '',
  )
  const currentValue = value !== undefined ? String(value) : uncontrolled
  const selectedOption = options.find((opt) => opt.value === currentValue) ?? options[0]
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    const idx = options.findIndex((opt) => opt.value === currentValue)
    setActiveIndex(idx >= 0 ? idx : 0)
  }, [currentValue, options])

  useLayoutEffect(() => {
    const menu = menuRef.current
    const trigger = triggerRef.current
    if (!menu || !trigger) return
    if (!open) {
      if (menu.matches(':popover-open')) {
        try {
          menu.hidePopover()
        } catch {}
      }
      return
    }
    const position = () => {
      const rect = trigger.getBoundingClientRect()
      const viewportH = window.innerHeight
      const viewportW = window.innerWidth
      const spaceBelow = viewportH - rect.bottom - 10
      const spaceAbove = rect.top - 10
      const flip = spaceBelow < 180 && spaceAbove > spaceBelow
      const maxH = Math.max(120, Math.min(268, flip ? spaceAbove : spaceBelow))
      const width = Math.min(Math.max(rect.width, 180), viewportW - 16)
      const left = Math.max(8, Math.min(rect.left, viewportW - width - 8))
      menu.style.width = `${width}px`
      menu.style.left = `${left}px`
      menu.style.maxHeight = `${maxH}px`
      if (flip) {
        menu.style.top = 'auto'
        menu.style.bottom = `${viewportH - rect.top + 6}px`
      } else {
        menu.style.bottom = 'auto'
        menu.style.top = `${rect.bottom + 6}px`
      }
    }
    if (!menu.matches(':popover-open')) {
      try {
        menu.showPopover()
      } catch {}
    }
    position()
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || trigger.contains(target) || menu.contains(target)) return
      setOpen(false)
    }
    const onScrollOrResize = (event: Event) => {
      if (event.target instanceof Node && menu.contains(event.target)) return
      position()
    }
    document.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('resize', onScrollOrResize)
    document.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      document.removeEventListener('pointerdown', onOutside, true)
      window.removeEventListener('resize', onScrollOrResize)
      document.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [open, options.length])

  const commit = (nextValue: string) => {
    setOpen(false)
    if (value === undefined) setUncontrolled(nextValue)
    if (onChange && nextValue !== currentValue) {
      const synthetic = {
        target: { value: nextValue, name: name ?? '' },
        currentTarget: { value: nextValue, name: name ?? '' },
      } as unknown as ChangeEvent<HTMLSelectElement>
      onChange(synthetic)
    }
    triggerRef.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) setOpen(true)
      else if (options.length) setActiveIndex((prev) => (prev + 1) % options.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) setOpen(true)
      else if (options.length) setActiveIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1))
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault()
      const opt = options[activeIndex]
      if (opt && !opt.disabled) commit(opt.value)
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div className={'rp-select-custom ' + className} data-open={open || undefined}>
      {name ? <input type="hidden" name={name} value={currentValue} /> : null}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={label ?? ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className="rp-select-trigger"
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={onKeyDown}
      >
        <span className="rp-select-value">{selectedOption?.label ?? currentValue}</span>
        <ChevronDown size={15} className="rp-select-chevron" aria-hidden="true" />
      </button>
      <div ref={menuRef} id={listId} popover="manual" role="listbox" className="rp-combobox-menu">
        {options.map((opt, idx) => {
          const selected = opt.value === currentValue
          const active = idx === activeIndex
          return (
            <button
              key={opt.value + ':' + idx}
              type="button"
              role="option"
              disabled={opt.disabled}
              aria-selected={selected}
              data-active={active || undefined}
              className="rp-combobox-option"
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => !opt.disabled && commit(opt.value)}
            >
              <span>{opt.label}</span>
              {selected && <Check size={14} aria-hidden="true" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export interface Choice<T extends string> {
  value: T
  label: string
  visual?: ReactNode
  disabled?: boolean
}

/** Segments and illustrated preferences both select exactly one value. */
export function ChoiceGroup<T extends string>({
  label,
  choices,
  value,
  onChange,
  appearance = 'segments',
}: {
  label: string
  choices: readonly Choice<T>[]
  value: T
  onChange: (value: T) => void
  appearance?: 'segments' | 'tiles'
}) {
  const name = useId()
  const drag = useRef<{ x: number; y: number; moving: boolean } | null>(null)
  const suppressClick = useRef(false)
  function optionAt(root: HTMLFieldSetElement, x: number) {
    const options = Array.from(
      root.querySelectorAll<HTMLLabelElement>('.rp-choice:not(:has(input:disabled))'),
    )
    return options.find((option) => x <= option.getBoundingClientRect().right) ?? options.at(-1)
  }
  function move(event: ReactPointerEvent<HTMLFieldSetElement>) {
    const start = drag.current
    if (!start) return
    if (!event.buttons) {
      drag.current = null
      return
    }
    const root = event.currentTarget,
      dx = event.clientX - start.x,
      dy = event.clientY - start.y
    if (!start.moving) {
      if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) {
        drag.current = null
        return
      }
      if (Math.abs(dx) < 6) return
      start.moving = true
      root.setPointerCapture(event.pointerId)
      root.dataset.dragging = ''
    }
    const marker = root.querySelector<HTMLElement>('.rp-selection-indicator')!
    const x = Math.max(
      3,
      Math.min(
        root.clientWidth - marker.offsetWidth - 3,
        event.clientX - root.getBoundingClientRect().left - marker.offsetWidth / 2,
      ),
    )
    root.style.setProperty('--rp-drag-x', x + 'px')
  }
  function end(event: ReactPointerEvent<HTMLFieldSetElement>) {
    if (drag.current?.moving) {
      const root = event.currentTarget
      if (event.type === 'pointerup') {
        const input = optionAt(root, event.clientX)?.querySelector('input')
        if (input) {
          onChange(input.value as T)
          input.focus({ preventScroll: true })
        }
        suppressClick.current = true
      }
      delete root.dataset.dragging
      root.style.removeProperty('--rp-drag-x')
    }
    drag.current = null
  }
  return (
    <fieldset
      className="rp-choices"
      data-appearance={appearance}
      onPointerDown={(e) => {
        suppressClick.current = false
        if (
          appearance === 'segments' &&
          e.button === 0 &&
          e.isPrimary &&
          (e.target as HTMLElement).closest('.rp-choice')
        )
          drag.current = { x: e.clientX, y: e.clientY, moving: false }
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={(e) => {
        delete e.currentTarget.dataset.dragging
        drag.current = null
      }}
      onClickCapture={(e) => {
        if (suppressClick.current && e.detail !== 0) {
          suppressClick.current = false
          e.preventDefault()
          e.stopPropagation()
        }
      }}
    >
      <legend className="rp-sr-only">{label}</legend>
      <SelectionIndicator selector=".rp-choice[data-current]" selection={value} />
      {choices.map((choice) => (
        <label
          key={choice.value}
          className="rp-choice"
          data-current={choice.value === value ? '' : undefined}
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={value === choice.value}
            disabled={choice.disabled}
            onChange={() => onChange(choice.value)}
          />
          <span className="rp-choice-content">
            <span className="rp-choice-title">
              {appearance === 'tiles' && (
                <span className="rp-choice-tick" aria-hidden="true">
                  <Check size={13} />
                </span>
              )}
              {choice.label}
            </span>
            {choice.visual}
          </span>
        </label>
      ))}
    </fieldset>
  )
}

export function CheckField({
  label,
  appearance = 'checkbox',
  hideLabel = false,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label: string
  appearance?: 'switch' | 'checkbox'
  hideLabel?: boolean
}) {
  return (
    <label className="rp-check" data-appearance={appearance}>
      <input {...props} type="checkbox" role={appearance === 'switch' ? 'switch' : undefined} />
      <span className="rp-check-glyph" aria-hidden="true">
        {appearance === 'checkbox' && <Check size={13} />}
      </span>
      <span className={hideLabel ? 'rp-sr-only' : undefined}>{label}</span>
    </label>
  )
}
