import { useRef, type CSSProperties } from 'react'
import type { ToastState } from '../toast-store'
import { presencePhaseClass } from './motion-state'
import { usePresence } from './use-presence'

/**
 * 6. SymmetricToast：顶部居中对称进退场 + 5 秒倒计时与撤销动作。
 */
export function SymmetricToast({
  toast,
  open,
  onAction,
  onExitComplete
}: {
  toast: ToastState
  open: boolean
  onAction: (toastId: number) => void
  onExitComplete: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { mounted, phase } = usePresence(open, ref, {
    exitDurationMs: 220,
    onExitComplete
  })

  if (!mounted) {
    return null
  }

  const exiting = !open && phase === 'exiting'

  return (
    <div
      ref={ref}
      key={toast.id}
      className={`toast toast-top ${presencePhaseClass(phase)}${toast.tone === 'error' ? ' toast-error' : ''}`}
      role={exiting ? undefined : toast.tone === 'error' ? 'alert' : 'status'}
      aria-hidden={exiting ? true : undefined}
      inert={exiting ? true : undefined}
      data-toast-id={String(toast.id)}
      data-motion-state={phase}
      style={{ '--toast-duration': `${toast.durationMs}ms` } as CSSProperties}
    >
      <span className="toast-message">{toast.message}</span>
      {toast.action === null ? null : (
        <button
          type="button"
          className="toast-undo"
          onClick={() => onAction(toast.id)}
        >
          {toast.action.label}
        </button>
      )}
      <span key={toast.id} className="toast-progress" aria-hidden="true" />
    </div>
  )
}
