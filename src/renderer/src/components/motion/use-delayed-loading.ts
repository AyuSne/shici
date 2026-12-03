import { useEffect, useState } from 'react'

/**
 * 延迟显示加载提示：本机 SQLite 读取通常在 2–10ms 内完成，首帧立刻画「正在读取…」
 * 会让每次切页都闪一下占位文案再硬切到内容；只有真的慢于 delayMs 时才提示。
 */
export function useDelayedLoading(loading: boolean, delayMs = 120): boolean {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!loading) {
      setVisible(false)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [loading, delayMs])

  return loading && visible
}
