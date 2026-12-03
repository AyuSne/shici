import { useEffect, useRef, useState, type ReactNode } from 'react'
import { prefersReducedMotion } from './motion-state'

/** 与 --dur-normal 保持一致：收拢动画跑完再把内容从 DOM 里拿掉。 */
const COLLAPSE_MS = 240

/**
 * 4. SmoothCurtain：grid-template-rows: 0fr ↔ 1fr 平滑拉帘。
 * 供原句前后句、思维链、文章库场次、设置连接细节与列表平滑收合共用。
 *
 * `unmountClosed` 用于文章库与首页「稍后看」这类「折叠后不该还在无障碍树与计数里」的列表：
 * 展开时先挂上闭合态、下一帧再张开（保证从 0fr 起播），收拢播完才卸载，
 * 并在那一刻回调 `onCollapsed`，让上层把「行已真的消失」写进自己的状态。
 * 系统开启「减少动态效果」时收拢不排队，立即卸载。
 */
export function SmoothCurtain({
  open,
  className = '',
  unmountClosed = false,
  onCollapsed,
  children
}: {
  open: boolean
  className?: string
  unmountClosed?: boolean
  onCollapsed?: () => void
  children: ReactNode
}) {
  const innerRef = useRef<HTMLDivElement>(null)
  const collapsed = useRef(onCollapsed)
  collapsed.current = onCollapsed
  const [mounted, setMounted] = useState(() => !unmountClosed || open)
  const [animatedOpen, setAnimatedOpen] = useState(open)

  useEffect(() => {
    if (!unmountClosed) {
      setAnimatedOpen(open)
      return
    }
    if (open) {
      if (prefersReducedMotion()) {
        setMounted(true)
        setAnimatedOpen(true)
        return
      }
      if (!mounted) {
        setMounted(true)
        return
      }
      if (animatedOpen) return
      let innerFrame: number | null = null
      const outerFrame = requestAnimationFrame(() => {
        innerFrame = requestAnimationFrame(() => setAnimatedOpen(true))
      })
      return () => {
        cancelAnimationFrame(outerFrame)
        if (innerFrame !== null) cancelAnimationFrame(innerFrame)
      }
    }
    if (!mounted) {
      if (animatedOpen) setAnimatedOpen(false)
      return
    }
    setAnimatedOpen(false)
    if (prefersReducedMotion()) {
      setMounted(false)
      collapsed.current?.()
      return
    }
    const timer = window.setTimeout(() => {
      setMounted(false)
      collapsed.current?.()
    }, COLLAPSE_MS)
    return () => window.clearTimeout(timer)
  }, [open, unmountClosed, mounted, animatedOpen])

  useEffect(() => {
    const inner = innerRef.current
    if (inner === null) return
    inner.inert = !animatedOpen
  }, [animatedOpen])

  if (unmountClosed && !mounted) {
    return null
  }

  return (
    <div
      className={['motion-curtain', animatedOpen ? 'is-open' : '', className]
        .filter(Boolean)
        .join(' ')}
      data-open={animatedOpen ? 'true' : 'false'}
    >
      <div ref={innerRef} className="motion-curtain-inner" aria-hidden={!animatedOpen}>
        {children}
      </div>
    </div>
  )
}
