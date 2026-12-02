import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { nextPresencePhase, prefersReducedMotion, type PresencePhase } from './motion-state'

/**
 * 为 SymmetricOverlay / SlideDrawer / SymmetricToast 提供统一的对称进退场生命周期：
 * - open=true 时先以 entering 首帧绘制，再切到 open 触发 CSS 过渡；
 * - open=false 时进入 exiting，监听 transitionend（并设超时兜底），完成后再卸载；
 * - 退场途中再次 open=true 可立即打断退场、回到 open；
 * - prefers-reduced-motion: reduce 时跳过延时，立即归零开关。
 */
export function usePresence(
  open: boolean,
  elementRef: RefObject<HTMLElement | null>,
  options: {
    exitDurationMs?: number
    onExitComplete?: () => void
  } = {}
): { mounted: boolean; phase: PresencePhase } {
  const exitDurationMs = options.exitDurationMs ?? 240
  const onExitComplete = options.onExitComplete
  const [phase, setPhase] = useState<PresencePhase>(() =>
    open ? (prefersReducedMotion() ? 'open' : 'entering') : 'closed'
  )

  const finishExit = useCallback(() => {
    setPhase((current) => {
      const next = nextPresencePhase(current, 'exit-done', prefersReducedMotion())
      return next
    })
  }, [])

  // open 变化驱动进入 / 退场转移。
  useLayoutEffect(() => {
    const reduced = prefersReducedMotion()
    setPhase((current) => nextPresencePhase(current, open ? 'open' : 'close', reduced))
  }, [open])

  // entering -> open：强刷首帧布局后下一帧切入，确保首次挂载必播过渡。
  useEffect(() => {
    if (phase !== 'entering') return
    void elementRef.current?.offsetWidth
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      if (!cancelled) {
        setPhase((current) => nextPresencePhase(current, 'entered', prefersReducedMotion()))
      }
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [phase, elementRef])

  // exiting -> closed：等自身 transitionend，或兜底定时器触发后卸载。
  useEffect(() => {
    if (phase !== 'exiting') return
    if (prefersReducedMotion()) {
      finishExit()
      return
    }
    const node = elementRef.current
    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === node) {
        finishExit()
      }
    }
    node?.addEventListener('transitionend', onTransitionEnd)
    const timer = setTimeout(finishExit, exitDurationMs)
    return () => {
      node?.removeEventListener('transitionend', onTransitionEnd)
      clearTimeout(timer)
    }
  }, [phase, elementRef, exitDurationMs, finishExit])

  // closed 时通知上层（用于清除 ToastHost 的暂存快照等）。
  useEffect(() => {
    if (phase === 'closed' && !open) {
      onExitComplete?.()
    }
  }, [phase, open, onExitComplete])

  return {
    mounted: phase !== 'closed',
    phase
  }
}
