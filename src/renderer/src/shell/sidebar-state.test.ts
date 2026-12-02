import { describe, expect, it } from 'vitest'
import {
  SIDEBAR_WIDTH_FULL,
  SIDEBAR_WIDTH_HIDDEN,
  SIDEBAR_WIDTH_RAIL,
  effectiveCollapsed,
  initialShellState,
  reduceShellState,
  sidebarWidth,
  type ShellState
} from './sidebar-state'

/**
 * #87 外壳状态：侧栏渲染宽度只有 0 / 58 / 222 三档，且「自动让位」是纯内存态——
 * 它绝不改写用户持久化的折叠偏好，关闭抽屉或视口变宽就还原。
 */

const WIDE = 1600
const TIGHT = 1280

function start(patch: Partial<Parameters<typeof initialShellState>[0]> = {}): ShellState {
  return initialShellState({ userCollapsed: false, viewportWidth: WIDE, ...patch })
}

function reduce(state: ShellState, ...events: Parameters<typeof reduceShellState>[1][]): ShellState {
  return events.reduce((current, event) => reduceShellState(current, event), state)
}

describe('侧栏渲染宽度', () => {
  it('默认展开为 222，显式收起后为 58，专注模式隐藏为 0', () => {
    const expanded = start()
    expect(sidebarWidth(expanded)).toBe(SIDEBAR_WIDTH_FULL)
    expect(effectiveCollapsed(expanded)).toBe(false)

    const collapsed = reduce(expanded, { kind: 'toggle-sidebar' })
    expect(sidebarWidth(collapsed)).toBe(SIDEBAR_WIDTH_RAIL)
    expect(effectiveCollapsed(collapsed)).toBe(true)

    const focused = reduce(collapsed, { kind: 'set-focus', active: true })
    expect(sidebarWidth(focused)).toBe(SIDEBAR_WIDTH_HIDDEN)

    const restored = reduce(focused, { kind: 'set-focus', active: false })
    expect(sidebarWidth(restored)).toBe(SIDEBAR_WIDTH_RAIL)
  })
})

describe('轻问抽屉的临时让位', () => {
  it('视口 < 1440 打开抽屉时收成图标轨，关闭后还原，且从不改写持久化偏好', () => {
    const opened = reduce(start({ viewportWidth: TIGHT }), { kind: 'set-drawer', open: true })
    expect(sidebarWidth(opened)).toBe(SIDEBAR_WIDTH_RAIL)
    // 让位是纯内存态：持久化偏好仍是展开。
    expect(opened.userCollapsed).toBe(false)

    const closed = reduce(opened, { kind: 'set-drawer', open: false })
    expect(sidebarWidth(closed)).toBe(SIDEBAR_WIDTH_FULL)
  })

  it('视口 ≥ 1440 打开抽屉不动侧栏', () => {
    const opened = reduce(start({ viewportWidth: WIDE }), { kind: 'set-drawer', open: true })
    expect(sidebarWidth(opened)).toBe(SIDEBAR_WIDTH_FULL)
  })

  it('用户本来就收起时，抽屉开关都停在 58', () => {
    const collapsed = reduce(start({ userCollapsed: true, viewportWidth: TIGHT }), {
      kind: 'set-drawer',
      open: true
    })
    expect(sidebarWidth(collapsed)).toBe(SIDEBAR_WIDTH_RAIL)
    expect(sidebarWidth(reduce(collapsed, { kind: 'set-drawer', open: false }))).toBe(
      SIDEBAR_WIDTH_RAIL
    )
  })

  it('抽屉开着时视口变宽会立刻还原完整侧栏', () => {
    const opened = reduce(start({ viewportWidth: TIGHT }), { kind: 'set-drawer', open: true })
    expect(sidebarWidth(opened)).toBe(SIDEBAR_WIDTH_RAIL)
    const widened = reduce(opened, { kind: 'set-viewport', width: WIDE })
    expect(sidebarWidth(widened)).toBe(SIDEBAR_WIDTH_FULL)
  })

  it('抽屉开着时视口变紧也让位，退回宽视口即刻还原', () => {
    const opened = reduce(start({ viewportWidth: WIDE }), { kind: 'set-drawer', open: true })
    expect(sidebarWidth(opened)).toBe(SIDEBAR_WIDTH_FULL)
    const narrowed = reduce(opened, { kind: 'set-viewport', width: TIGHT })
    expect(sidebarWidth(narrowed)).toBe(SIDEBAR_WIDTH_RAIL)
    expect(narrowed.userCollapsed).toBe(false)
    const widened = reduce(narrowed, { kind: 'set-viewport', width: WIDE })
    expect(sidebarWidth(widened)).toBe(SIDEBAR_WIDTH_FULL)
  })
})

describe('让位期间的显式操作', () => {
  it('让位时点展开会真正展开，并在本次抽屉会话内不再自动收', () => {
    const opened = reduce(start({ viewportWidth: TIGHT }), { kind: 'set-drawer', open: true })
    const expanded = reduce(opened, { kind: 'toggle-sidebar' })
    expect(sidebarWidth(expanded)).toBe(SIDEBAR_WIDTH_FULL)
    expect(expanded.userCollapsed).toBe(false)

    // 抽屉仍然开着，但不该把用户刚展开的栏再自动收回去。
    expect(sidebarWidth(reduce(expanded, { kind: 'set-viewport', width: TIGHT }))).toBe(
      SIDEBAR_WIDTH_FULL
    )

    // 抽屉关掉再打开，让位重新生效。
    const reopened = reduce(expanded, { kind: 'set-drawer', open: false }, {
      kind: 'set-drawer',
      open: true
    })
    expect(sidebarWidth(reopened)).toBe(SIDEBAR_WIDTH_RAIL)
  })

  it('让位中显式展开后再收起，持久化偏好写成收起，关闭抽屉后仍是图标轨', () => {
    const opened = reduce(start({ viewportWidth: TIGHT }), { kind: 'set-drawer', open: true })
    const expanded = reduce(opened, { kind: 'toggle-sidebar' })
    const collapsed = reduce(expanded, { kind: 'toggle-sidebar' })
    expect(collapsed.userCollapsed).toBe(true)
    expect(sidebarWidth(collapsed)).toBe(SIDEBAR_WIDTH_RAIL)
    expect(sidebarWidth(reduce(collapsed, { kind: 'set-drawer', open: false }))).toBe(
      SIDEBAR_WIDTH_RAIL
    )
  })

  it('退出专注模式时若抽屉仍开着且视口偏紧，让位重新生效', () => {
    const focused = reduce(
      start({ viewportWidth: TIGHT }),
      { kind: 'set-drawer', open: true },
      { kind: 'set-focus', active: true }
    )
    expect(sidebarWidth(focused)).toBe(SIDEBAR_WIDTH_HIDDEN)
    expect(sidebarWidth(reduce(focused, { kind: 'set-focus', active: false }))).toBe(
      SIDEBAR_WIDTH_RAIL
    )
  })
})
