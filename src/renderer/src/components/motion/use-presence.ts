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

  // entering -> open：双帧 rAF 确保浏览器先提交首帧初始态（opacity:0 / 位移），
  // 再在下一帧切到 open 触发真实过渡，避免单帧合并导致浮层/抽屉直接闪现。
  useEffect(() => {
    if (phase !== 'entering') return
    void elementRef.current?.offsetWidth
    let cancelled = false
    let innerFrame: number | null = null
    const outerFrame = requestAnimationFrame(() => {
      if (cancelled) return
      innerFrame = requestAnimationFrame(() => {
        if (!cancelled) {
          setPhase((current) => nextPresencePhase(current, 'entered', prefersReducedMotion()))
        }
      })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(outerFrame)
      if (innerFrame !== null) cancelAnimationFrame(innerFrame)
    }
  }, [phase, elementRef])

  // exiting -> closed：若元素同时过渡 opacity 与 transform，等较长的 transform 播完
  // 再卸载（避免短 opacity 在 170ms 提前打断 240/320ms 的退场滑出）；超时兜底。
  useEffect(() => {
    if (phase !== 'exiting') return
    if (prefersReducedMotion()) {
      finishExit()
      return
    }
    const node = elementRef.current
    const waitsTransform =
      node !== null &&
      typeof getComputedStyle === 'function' &&
      getComputedStyle(node)
        .transitionProperty.split(',')
        .some((property) => property.trim() === 'transform')
    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target !== node) return
      if (waitsTransform && event.propertyName !== 'transform') return
      finishExit()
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
