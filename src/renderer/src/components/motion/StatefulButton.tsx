import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { resolveStatefulButton, type StatefulButtonState } from './motion-state'

/**
 * 5. StatefulButton：克制 scale(0.975) 按压反馈与原地加载/绿勾绘制状态按钮。
 */
export function StatefulButton({
  state = 'idle',
  variant = 'default',
  size = 'default',
  loadingLabel,
  successLabel,
  errorLabel,
  disabled = false,
  className = '',
  children,
  type = 'button',
  ...rest
}: {
  state?: StatefulButtonState
  variant?: 'default' | 'primary' | 'accent' | 'ghost'
  size?: 'default' | 'sm'
  loadingLabel?: ReactNode
  successLabel?: ReactNode
  errorLabel?: ReactNode
  className?: string
  children: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const presentation = resolveStatefulButton(state, disabled)

  const variantClass =
    variant === 'primary'
      ? 'motion-btn-primary'
      : variant === 'accent'
        ? 'motion-btn-accent'
        : variant === 'ghost'
          ? 'motion-btn-ghost'
          : ''
  const sizeClass = size === 'sm' ? 'motion-btn-sm' : ''

  const content =
    state === 'loading' && loadingLabel !== undefined
      ? loadingLabel
      : state === 'success' && successLabel !== undefined
        ? successLabel
        : state === 'error' && errorLabel !== undefined
          ? errorLabel
          : children

  return (
    <button
      type={type}
      className={['motion-btn', variantClass, sizeClass, className].filter(Boolean).join(' ')}
      data-state={state}
      disabled={presentation.disabled}
      aria-busy={presentation.busy || undefined}
      {...rest}
    >
      {presentation.showSpinner ? <span className="motion-spinner" aria-hidden="true" /> : null}
      {presentation.showCheck ? (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path className="motion-check-draw" d="M5 13l4.5 4.5L19 7.5" />
        </svg>
      ) : null}
      <span>{content}</span>
    </button>
  )
}
