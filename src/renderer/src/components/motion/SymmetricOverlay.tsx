import { useRef, type HTMLAttributes, type ReactNode } from 'react'
import { presencePhaseClass } from './motion-state'
import { usePresence } from './use-presence'

/**
 * 2. SymmetricOverlay：挂载进场与关闭退场对称的浮层容器。
 * 供全局搜索、自绘下拉菜单、划词/词条浮卡、排版浮层与落点弹层共用。
 */
export function SymmetricOverlay({
  open,
  variant = 'popover',
  exitDurationMs = 240,
  onExitComplete,
  className = '',
  children,
  ...rest
}: {
  open: boolean
  variant?: 'popover' | 'scrim'
  exitDurationMs?: number
  onExitComplete?: () => void
  className?: string
  children: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  const { mounted, phase } = usePresence(open, ref, { exitDurationMs, onExitComplete })

  if (!mounted) {
    return null
  }

  const baseClass = variant === 'scrim' ? 'motion-scrim' : 'motion-overlay'
  const exiting = !open && phase === 'exiting'

  return (
    <div
      ref={ref}
      {...rest}
      className={[baseClass, presencePhaseClass(phase), className].filter(Boolean).join(' ')}
      data-motion-state={phase}
      aria-hidden={exiting ? true : rest['aria-hidden']}
      inert={exiting ? true : undefined}
    >
      {children}
    </div>
  )
}
