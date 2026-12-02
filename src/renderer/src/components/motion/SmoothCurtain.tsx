import { useEffect, useRef, type ReactNode } from 'react'

/**
 * 4. SmoothCurtain：grid-template-rows: 0fr ↔ 1fr 平滑拉帘。
 * 供原句前后句、思维链、文章库场次、设置连接细节与列表平滑收合共用。
 */
export function SmoothCurtain({
  open,
  className = '',
  children
}: {
  open: boolean
  className?: string
  children: ReactNode
}) {
  const innerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const inner = innerRef.current
    if (inner === null) return
    inner.inert = !open
  }, [open])

  return (
    <div
      className={[
        'motion-curtain',
        open ? 'is-open' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
      data-open={open ? 'true' : 'false'}
    >
      <div ref={innerRef} className="motion-curtain-inner" aria-hidden={!open}>
        {children}
      </div>
    </div>
  )
}
