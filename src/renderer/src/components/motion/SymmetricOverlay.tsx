import { useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { presencePhaseClass } from './motion-state'
import { usePresence } from './use-presence'

/**
 * 2. SymmetricOverlay：挂载进场与关闭退场对称的浮层容器。
 * 供全局搜索、自绘下拉菜单、划词/词条浮卡、排版浮层与落点弹层共用。
 * `elementRef` 给需要判断「点外面收起来」的调用方；不传时组件自己持有。
 */
export function SymmetricOverlay({
  open,
  variant = 'popover',
  exitDurationMs = 240,
  onExitComplete,
  className = '',
  elementRef,
  children,
  ...rest
}: {
  open: boolean
  variant?: 'popover' | 'scrim'
  exitDurationMs?: number
  onExitComplete?: () => void
  className?: string
  elementRef?: RefObject<HTMLElement | null>
  children: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const internalRef = useRef<HTMLDivElement>(null)
  const ref = elementRef ?? internalRef
  const { mounted, phase } = usePresence(open, ref, { exitDurationMs, onExitComplete })

  if (!mounted) {
    return null
  }

  const baseClass = variant === 'scrim' ? 'motion-scrim' : 'motion-overlay'
  const exiting = !open && phase === 'exiting'

  return (
    <div
      ref={ref as RefObject<HTMLDivElement>}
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
