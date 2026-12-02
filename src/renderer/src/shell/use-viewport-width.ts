import { useEffect, useState } from 'react'

/**
 * 视口宽度：外壳用它判断「轻问抽屉打开时要不要临时收起侧栏」。
 * 只监听 resize，不轮询；初值直接取 window.innerWidth，首帧就按真实宽度排版。
 */
export function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth)

  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return width
}
