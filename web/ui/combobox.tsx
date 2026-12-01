import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'

export interface ComboboxFieldProps {
  value: string
  onChange: (value: string) => void
  options: readonly string[]
  placeholder?: string
  disabled?: boolean
  maxLength?: number
  id?: string
  'aria-label'?: string
  clearLabel?: string
  toggleLabel?: string
  emptyLabel?: string
}

/**
 * Custom searchable combobox using Top-Layer `popover="manual"` so menus render
 * cleanly above <dialog> modals without native OS <datalist> popups or clipping.
 */
export function ComboboxField({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
  maxLength,
  id,
  'aria-label': ariaLabel,
  clearLabel = 'Clear',
  toggleLabel = 'Show options',
  emptyLabel = 'No matching options',
}: ComboboxFieldProps) {
  const autoId = useId()
  const listId = autoId + '-listbox'
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const [open, setOpen] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const cleanOptions = useMemo(() => {
    const seen = new Set<string>()
    const result: string[] = []
    for (const item of options) {
      const trimmed = item.trim()
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed)
        result.push(trimmed)
      }
    }
    return result
  }, [options])

  const filtered = useMemo(() => {
    if (!filtering) return cleanOptions
    const q = value.trim().toLowerCase()
    if (!q) return cleanOptions
    return cleanOptions.filter((item) => item.toLowerCase().includes(q))
  }, [cleanOptions, filtering, value])

  useEffect(() => {
    setActiveIndex((prev) => {
      if (!filtered.length) return -1
      const exact = filtered.indexOf(value)
      if (exact >= 0 && !filtering) return exact
      return Math.min(Math.max(prev, 0), filtered.length - 1)
    })
  }, [filtered, value, filtering])

  useLayoutEffect(() => {
    const menu = menuRef.current
    const wrap = wrapRef.current
    if (!menu || !wrap) return
    if (!open) {
      if (menu.matches(':popover-open')) {
        try {
          menu.hidePopover()
        } catch {}
      }
      return
    }

    const position = () => {
      const rect = wrap.getBoundingClientRect()
      const viewportH = window.innerHeight
      const viewportW = window.innerWidth
      const spaceBelow = viewportH - rect.bottom - 10
      const spaceAbove = rect.top - 10
      const flip = spaceBelow < 210 && spaceAbove > spaceBelow
      const maxH = Math.max(120, Math.min(268, flip ? spaceAbove : spaceBelow))
      const width = Math.min(Math.max(rect.width, 200), viewportW - 16)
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
      if (!target) return
      if (wrap.contains(target) || menu.contains(target)) return
      setOpen(false)
      setFiltering(false)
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
  }, [open, filtered.length])

  const selectOption = (next: string) => {
    onChange(next)
    setOpen(false)
    setFiltering(false)
    inputRef.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setFiltering(false)
      } else if (filtered.length) {
        setActiveIndex((prev) => (prev + 1) % filtered.length)
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setFiltering(false)
      } else if (filtered.length) {
        setActiveIndex((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1))
      }
    } else if (event.key === 'Enter' && open && activeIndex >= 0 && filtered[activeIndex]) {
      event.preventDefault()
      selectOption(filtered[activeIndex]!)
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setFiltering(false)
    } else if (event.key === 'Tab') {
      setOpen(false)
      setFiltering(false)
    }
  }

  return (
    <div ref={wrapRef} className="rp-combobox" data-open={open || undefined} data-disabled={disabled || undefined}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        maxLength={maxLength}
        value={value}
        placeholder={placeholder}
        className="rp-combobox-input"
        onFocus={() => {
          if (!disabled && cleanOptions.length) {
            setOpen(true)
            setFiltering(false)
          }
        }}
        onClick={() => {
          if (!disabled && cleanOptions.length) {
            setOpen(true)
            setFiltering(false)
          }
        }}
        onChange={(event) => {
          onChange(event.target.value)
          if (!open && cleanOptions.length) setOpen(true)
          setFiltering(true)
        }}
        onKeyDown={onKeyDown}
      />
      {!disabled && value && (
        <button
          type="button"
          className="rp-combobox-action"
          aria-label={clearLabel}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange('')
            setFiltering(false)
            inputRef.current?.focus({ preventScroll: true })
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
      {cleanOptions.length > 0 && (
        <button
          type="button"
          className="rp-combobox-action rp-combobox-chevron"
          aria-label={toggleLabel}
          disabled={disabled}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (disabled) return
            const next = !open
            setOpen(next)
            setFiltering(false)
            inputRef.current?.focus({ preventScroll: true })
          }}
        >
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      )}
      <div
        ref={menuRef}
        id={listId}
        popover="manual"
        role="listbox"
        className="rp-combobox-menu"
      >
        {filtered.length > 0 ? (
          filtered.map((item, idx) => {
            const selected = item === value
            const active = idx === activeIndex
            return (
              <button
                key={item}
                type="button"
                role="option"
                aria-selected={selected}
                data-active={active || undefined}
                className="rp-combobox-option"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectOption(item)}
              >
                <span>{item}</span>
                {selected && <Check size={14} aria-hidden="true" />}
              </button>
            )
          })
        ) : (
          <div className="rp-combobox-empty">{emptyLabel}</div>
        )}
      </div>
    </div>
  )
}
