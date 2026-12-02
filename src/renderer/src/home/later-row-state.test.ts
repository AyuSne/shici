import { describe, expect, it } from 'vitest'
import {
  beginLaterRemoval,
  laterRowOpen,
  settleLaterRemoval,
  undoLaterRemoval,
  type LaterRemovalState
} from './later-row-state'

/**
 * 首页「稍后看」移除：点「移出」先平滑收拢行高，拉帘卸载那一刻才记成「已收掉」；
 * 5 秒内撤销要能原样长回来。状态只有「收拢中」与「已收掉」两个集合。
 */

const EMPTY: LaterRemovalState = { collapsing: [], settled: [] }

describe('稍后看行的移除状态', () => {
  it('初始行是展开的', () => {
    expect(laterRowOpen(EMPTY, 'a')).toBe(true)
  })

  it('点移除先收拢：拉帘合上，但还不算已移除', () => {
    const state = beginLaterRemoval(EMPTY, 'a')
    expect(laterRowOpen(state, 'a')).toBe(false)
    expect(state.settled).toEqual([])
    // 别的行不受牵连。
    expect(laterRowOpen(state, 'b')).toBe(true)
  })

  it('拉帘卸载后记成已收掉；撤销后原样长回来', () => {
    const collapsed = beginLaterRemoval(EMPTY, 'a')
    const settled = settleLaterRemoval(collapsed, 'a')
    expect(settled.collapsing).toEqual([])
    expect(laterRowOpen(settled, 'a')).toBe(false)

    const undone = undoLaterRemoval(settled, 'a')
    expect(laterRowOpen(undone, 'a')).toBe(true)
  })

  it('落库失败时把收拢中的行放回来', () => {
    const collapsed = beginLaterRemoval(EMPTY, 'a')
    const restored = undoLaterRemoval(collapsed, 'a')
    expect(laterRowOpen(restored, 'a')).toBe(true)
  })

  it('状态转移是幂等的，重复撤销不会留下两份记录', () => {
    const collapsed = beginLaterRemoval(EMPTY, 'a')
    const settled = settleLaterRemoval(collapsed, 'a')
    const once = undoLaterRemoval(settled, 'a')
    const twice = undoLaterRemoval(once, 'a')
    expect(twice.settled).toEqual([])
    expect(twice.collapsing).toEqual([])
  })
})
