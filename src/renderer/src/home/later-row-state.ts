/**
 * 首页「稍后看」的移除状态。它是纯界面状态，不写库：
 * - `collapsing`：刚点了移除，拉帘正在合上，行还留在 DOM 里播动画；
 * - `settled`：写库成功，行已经从列表里拿掉；5 秒内撤销会把它放回来。
 *
 * 两个集合都用数组保存（HomePage 里元素很少），转移全部返回新对象。
 */

export type LaterRemovalState = {
  collapsing: readonly string[]
  settled: readonly string[]
}

/** 点「移出」：立刻开始收拢行高。 */
export function beginLaterRemoval(state: LaterRemovalState, entryId: string): LaterRemovalState {
  if (state.collapsing.includes(entryId) || state.settled.includes(entryId)) return state
  return { ...state, collapsing: [...state.collapsing, entryId] }
}

/** 写库成功：收掉那一行，拉帘不再需要。 */
export function settleLaterRemoval(state: LaterRemovalState, entryId: string): LaterRemovalState {
  if (state.settled.includes(entryId)) return state
  return {
    collapsing: state.collapsing.filter((id) => id !== entryId),
    settled: [...state.settled, entryId]
  }
}

/** 撤销 / 失败：把行放回打开态，重新挂载。 */
export function undoLaterRemoval(state: LaterRemovalState, entryId: string): LaterRemovalState {
  if (!state.collapsing.includes(entryId) && !state.settled.includes(entryId)) return state
  return {
    collapsing: state.collapsing.filter((id) => id !== entryId),
    settled: state.settled.filter((id) => id !== entryId)
  }
}

/** 拉帘是否展开：收拢中的行已经合上。 */
export function laterRowOpen(state: LaterRemovalState, entryId: string): boolean {
  return !state.collapsing.includes(entryId) && !state.settled.includes(entryId)
}
