import { contextBridge, ipcRenderer } from 'electron'
import { createBridge } from './bridge'

let pendingLibraryEpoch: Promise<number> | null = null

/** 文档启动时领一次；失败的下一次调用再领，不把一次探询失败永久钉在文档上。 */
function libraryEpoch(): Promise<number> {
  pendingLibraryEpoch ??= ipcRenderer
    .invoke('app:epoch')
    .then((value) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('主进程没有返回有效的资料库代次')
      }
      return value
    })
    .catch((error: unknown) => {
      pendingLibraryEpoch = null
      throw error
    })
  return pendingLibraryEpoch
}

// 不等到第一次 invoke 才领：文档一启动就问，恢复后重新载入能立即拿到新代次。
void libraryEpoch().catch(() => undefined)

// 渲染层唯一能碰到主进程的对象。contextIsolation + sandbox 下别再暴露其它东西。
contextBridge.exposeInMainWorld('api', createBridge(ipcRenderer, { libraryEpoch }))
