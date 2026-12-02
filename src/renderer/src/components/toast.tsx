import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { SymmetricToast } from './motion/SymmetricToast'
import { toastStore, type ToastState } from './toast-store'

/**
 * 顶部 Toast 的唯一挂载点。状态与 5 秒计时器都在 toast-store 里，
 * 页面只调用 `showToast`；这里用 SymmetricToast 在顶部安全区做对称进退场。
 */
export function ToastHost() {
  const toast = useSyncExternalStore(toastStore.subscribe, toastStore.getSnapshot)
  const [rendered, setRendered] = useState<ToastState | null>(toast)

  useEffect(() => {
    if (toast !== null) {
      setRendered(toast)
    }
  }, [toast])

  const handleExitComplete = useCallback(() => {
    if (toastStore.getSnapshot() === null) {
      setRendered(null)
    }
  }, [])

  const active = toast ?? rendered
  if (active === null) {
    return null
  }

  return (
    <SymmetricToast
      key={active.id}
      toast={active}
      open={toast !== null}
      onAction={(id) => {
        void toastStore.runAction(id)
      }}
      onExitComplete={handleExitComplete}
    />
  )
}
