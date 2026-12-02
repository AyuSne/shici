import { useRef, type HTMLAttributes, type ReactNode } from 'react'
import { presencePhaseClass } from './motion-state'
import { usePresence } from './use-presence'

/**
 * 3. SlideDrawer：纯 transform + opacity 合成层滑入、随时可打断的右侧抽屉。
 * 供阅读轻问抽屉、对话钉板抽屉与窄屏词条右栏共用。
 */
export function SlideDrawer({
  open,
  as = 'aside',
  exitDurationMs = 360,
  keepMounted = false,
  onExitComplete,
  className = '',
  children,
  ...rest
}: {
  open: boolean
  as?: 'aside' | 'div'
  exitDurationMs?: number
  keepMounted?: boolean
  onExitComplete?: () => void
  className?: string
  children: ReactNode
} & HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement>(null)
  const { mounted, phase } = usePresence(open, ref, { exitDurationMs, onExitComplete })

  if (!keepMounted && !mounted) {
    return null
  }

  const hidden = !open && (phase === 'closed' || phase === 'exiting')
  const Tag = as

  return (
    <Tag
      ref={ref as never}
      {...rest}
      className={['motion-drawer', presencePhaseClass(phase), className].filter(Boolean).join(' ')}
      data-motion-state={phase}
      aria-hidden={hidden ? true : rest['aria-hidden']}
      inert={hidden ? true : undefined}
    >
      {children}
    </Tag>
  )
}
