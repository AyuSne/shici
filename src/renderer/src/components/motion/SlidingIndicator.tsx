import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  measureIndicatorTarget,
  prefersReducedMotion,
  type IndicatorAxis,
  type IndicatorSnapshot
} from './motion-state'

const DEFAULT_ACTIVE_SELECTOR =
  '[aria-current="page"], [aria-current="true"], [aria-selected="true"], [aria-pressed="true"]'

/**
 * 1. SlidingIndicator：基于位置测量的 FLIP 共享元素滑块。
 * 供侧栏选中白底胶囊、设置顶部分段、词条列表高亮、钉板 tab 与阅读排版分段共用。
 */
export function SlidingIndicator({
  axis,
  activeKey,
  containerRef,
  activeSelector = DEFAULT_ACTIVE_SELECTOR,
  className
}: {
  axis: IndicatorAxis
  activeKey: string | number | null
  containerRef: RefObject<HTMLElement | null>
  activeSelector?: string
  className?: string
}) {
  const indicatorRef = useRef<HTMLDivElement>(null)
  const prevRef = useRef<IndicatorSnapshot | null>(null)
  const frameRef = useRef<number | null>(null)
  const applyRef = useRef<() => void>(() => undefined)

  applyRef.current = () => {
    const container = containerRef.current
    const indicator = indicatorRef.current
    if (container === null || indicator === null) return

    const active = container.querySelector<HTMLElement>(activeSelector)
    if (active === null) {
      indicator.style.opacity = '0'
      prevRef.current = null
      return
    }

    const prev = prevRef.current
    const plan = measureIndicatorTarget(axis, active, prev, prefersReducedMotion())
    // 目标几何没变时直接跳过：不碰 transition、不强制回流，避免 ResizeObserver 首帧回调或
    // 侧栏收折途中的宽度变化把正在飞行的弹性滑块瞬间掐死。
    if (prev !== null && prev.pos === plan.pos && prev.size === plan.size) {
      return
    }
    prevRef.current = { pos: plan.pos, size: plan.size }

    const writeGeometry = (): void => {
      if (axis === 'y') {
        indicator.style.height = `${plan.size}px`
        indicator.style.transform = `translateY(${plan.pos}px)`
        indicator.style.width = ''
      } else {
        indicator.style.width = `${plan.size}px`
        indicator.style.transform = `translateX(${plan.pos}px)`
        indicator.style.height = ''
      }
      indicator.style.opacity = '1'
    }

    if (!plan.animate) {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      indicator.style.transition = 'none'
      writeGeometry()
      void indicator.offsetWidth
      frameRef.current = requestAnimationFrame(() => {
        indicator.style.transition = ''
        frameRef.current = null
      })
    } else {
      // 首帧定位的 rAF 若尚未跑完就立刻点击切换，先恢复 transition 并提交起点再滑向目标。
      if (frameRef.current !== null || indicator.style.transition === 'none') {
        if (frameRef.current !== null) {
          cancelAnimationFrame(frameRef.current)
          frameRef.current = null
        }
        indicator.style.transition = ''
        void indicator.offsetWidth
      }
      writeGeometry()
    }
  }

  useLayoutEffect(() => {
    let retryFrame: number | null = null
    let retries = 0

    // 父级容器的 ref 在子组件的 layout effect 之后才挂上，所以首帧可能还量不到：
    // 量不到就下一帧再试（最多几帧），否则抽屉、下拉这类后挂载的容器永远停在未测量状态。
    const measure = (): void => {
      if (containerRef.current === null) {
        retryFrame = null
        if (retries >= 3) return
        retries += 1
        retryFrame = requestAnimationFrame(measure)
        return
      }
      retryFrame = null
      applyRef.current()
    }
    measure()

    return () => {
      if (retryFrame !== null) cancelAnimationFrame(retryFrame)
    }
  }, [axis, activeKey, containerRef, activeSelector])

  // ResizeObserver 独立挂在容器生命周期上，不随 activeKey 反复销毁重建，
  // 避免每次点选导航项都触发首帧观察回调。
  useEffect(() => {
    if (typeof ResizeObserver !== 'function') return
    let observer: ResizeObserver | null = null
    let retryFrame: number | null = null
    let retries = 0

    const attach = (): void => {
      const container = containerRef.current
      if (container === null) {
        retryFrame = null
        if (retries >= 3) return
        retries += 1
        retryFrame = requestAnimationFrame(attach)
        return
      }
      retryFrame = null
      observer = new ResizeObserver(() => applyRef.current())
      observer.observe(container)
    }
    attach()

    return () => {
      if (retryFrame !== null) cancelAnimationFrame(retryFrame)
      observer?.disconnect()
    }
  }, [containerRef])

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    },
    []
  )

  return (
    <div
      ref={indicatorRef}
      className={className ? `motion-indicator ${className}` : 'motion-indicator'}
      data-axis={axis}
      aria-hidden="true"
    />
  )
}
