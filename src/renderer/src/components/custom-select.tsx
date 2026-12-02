import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  handleSelectKeyDown,
  openSelectMenu,
  type CustomSelectState,
  type SelectOption
} from './custom-select-state'
import { SymmetricOverlay } from './motion/SymmetricOverlay'

export type { SelectOption } from './custom-select-state'

/**
 * 通用无障碍自绘下拉组件（combobox / listbox / option）：
 * - 支持 ↑ / ↓ / Home / End 跳过禁用项移动活动项、Enter / Space 确认、Esc 关闭、点击外部关闭；
 * - 弹层走 SymmetricOverlay 对称进退场，遵守 prefers-reduced-motion: reduce。
 */
export function CustomSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  placeholder = '请选择',
  disabled = false,
  className = '',
  buttonClassName = '',
  valueClassName = '',
  id
}: {
  label: string
  options: readonly SelectOption<T>[]
  value: T | null | undefined
  onChange: (nextValue: T) => void
  placeholder?: string
  disabled?: boolean
  className?: string
  buttonClassName?: string
  valueClassName?: string
  id?: string
}) {
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [state, setState] = useState<CustomSelectState>({ open: false, activeIndex: -1 })

  const selected = options.find((option) => option.value === value) ?? null
  const activeOption =
    state.open && state.activeIndex >= 0 ? options[state.activeIndex] : undefined
  const activeId = activeOption ? `${listboxId}-${activeOption.value}` : undefined

  // 点击下拉外部时收起；Esc 在按键处理中直接截断。
  useEffect(() => {
    if (!state.open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      setState({ open: false, activeIndex: -1 })
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [state.open])

  const commitValue = (nextValue: T): void => {
    setState({ open: false, activeIndex: -1 })
    if (nextValue !== value) {
      onChange(nextValue)
    }
    triggerRef.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    const command = handleSelectKeyDown(
      options,
      state,
      value,
      event.key,
      event.nativeEvent.isComposing
    )
    if (command.preventDefault) event.preventDefault()
    if (command.stopPropagation) event.stopPropagation()
    if (command.commitValue !== undefined) {
      commitValue(command.commitValue)
      return
    }
    setState(command.nextState)
  }

  return (
    <div
      ref={rootRef}
      className={['custom-select', className].filter(Boolean).join(' ')}
      data-open={state.open ? 'true' : 'false'}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={['custom-select-btn', buttonClassName].filter(Boolean).join(' ')}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-controls={listboxId}
        aria-activedescendant={activeId}
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          setState((current) =>
            current.open
              ? { open: false, activeIndex: -1 }
              : openSelectMenu(options, value, 'selected')
          )
        }}
        onKeyDown={onKeyDown}
      >
        <span className={['custom-select-value', valueClassName].filter(Boolean).join(' ')}>
          {selected ? selected.label : placeholder}
        </span>
        <svg
          className="custom-select-chevron"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      <SymmetricOverlay open={state.open} className="custom-select-menu" exitDurationMs={220}>
        <ul id={listboxId} className="custom-select-list" role="listbox" aria-label={label}>
          {options.map((option, index) => {
            const isSelected = option.value === value
            const isActive = index === state.activeIndex
            return (
              <li
                key={option.value}
                id={`${listboxId}-${option.value}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                data-active={isActive ? 'true' : 'false'}
                className="custom-select-opt"
                onMouseEnter={() => {
                  if (!option.disabled) {
                    setState((current) => ({ ...current, activeIndex: index }))
                  }
                }}
                onMouseDown={(event) => {
                  event.preventDefault()
                }}
                onClick={() => {
                  if (!option.disabled) commitValue(option.value)
                }}
              >
                <span>{option.label}</span>
                {option.detail ? (
                  <span className="custom-select-detail">{option.detail}</span>
                ) : null}
                {isSelected ? (
                  <svg
                    className="custom-select-check"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 13l4.5 4.5L19 7.5" />
                  </svg>
                ) : null}
              </li>
            )
          })}
        </ul>
      </SymmetricOverlay>
    </div>
  )
}
