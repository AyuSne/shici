/**
 * 阅读顶部 2px 琥珀进度丝线：把滚动容器量到的三个数折成 0–1 的比例。
 * 纯函数，供组件按 rAF 节流调用，不碰 DOM。
 */
export function readingProgress(input: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}): number {
  const { scrollTop, scrollHeight, clientHeight } = input
  if (scrollHeight <= 0 || clientHeight <= 0) return 0
  const scrollable = scrollHeight - clientHeight
  // 一屏放得下：整篇已经在眼前，丝线铺满，而不是停在 0。
  if (scrollable <= 0) return 1
  const ratio = scrollTop / scrollable
  if (!Number.isFinite(ratio)) return 0
  return Math.min(1, Math.max(0, ratio))
}
