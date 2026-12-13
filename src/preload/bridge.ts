import {
  isIpcChannel,
  isIpcEventChannel,
  type IpcBridge,
  type IpcChannel,
  type IpcContract,
  type IpcEventChannel,
  type IpcEventContract
} from '../shared/ipc-contract'

export interface IpcRendererLike {
  invoke(channel: string, payload?: unknown, epoch?: number): Promise<unknown>
  on(channel: string, listener: (event: unknown, payload: unknown) => void): void
  removeListener(channel: string, listener: (event: unknown, payload: unknown) => void): void
}

export type BridgeOptions = {
  /**
   * 当前文档领到的资料库代次。第一次调用时向主进程领取，之后由本模块缓存；
   * 恢复备份后页面会重新载入，新文档重新领取。
   */
  libraryEpoch?: () => Promise<number>
}

/**
 * 渲染层访问主进程的唯一入口。不在契约里的 channel 在这里就被拦下，
 * 不会发到主进程，也不会静默返回 undefined。
 */
export function createBridge(ipc: IpcRendererLike, options: BridgeOptions = {}): IpcBridge {
  return {
    async invoke<C extends IpcChannel>(channel: C, payload?: IpcContract[C]['payload']) {
      if (!isIpcChannel(channel)) {
        throw new Error(`Unknown IPC channel: ${String(channel)}`)
      }
      // 领代次本身不能带代次，否则恢复后新文档也会被上一次的代次卡住。
      const epoch =
        channel === 'app:epoch' ? undefined : await options.libraryEpoch?.()
      return (await ipc.invoke(channel, payload, epoch)) as IpcContract[C]['result']
    },

    subscribe<E extends IpcEventChannel>(
      event: E,
      handler: (payload: IpcEventContract[E]) => void
    ): () => void {
      if (!isIpcEventChannel(event)) {
        throw new Error(`Unknown IPC event channel: ${String(event)}`)
      }
      const listener = (_event: unknown, payload: unknown): void => {
        handler(payload as IpcEventContract[E])
      }
      ipc.on(event, listener)
      return () => ipc.removeListener(event, listener)
    }
  }
}
