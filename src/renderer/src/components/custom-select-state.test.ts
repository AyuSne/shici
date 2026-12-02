import { describe, expect, it } from 'vitest'
import {
  handleSelectKeyDown,
  moveSelectActiveIndex,
  openSelectMenu,
  type SelectOption
} from './custom-select-state'

const options: readonly SelectOption<'all' | 'with' | 'disabled' | 'without'>[] = [
  { value: 'all', label: '全部词条' },
  { value: 'with', label: '有学习内容' },
  { value: 'disabled', label: '不可选', disabled: true },
  { value: 'without', label: '无学习内容' }
]

describe('CustomSelect 键盘与选值状态机', () => {
  it('收起态按 ↓ / ↑ / Enter / Space 展开菜单，并高亮当前已选项', () => {
    const down = handleSelectKeyDown(options, { open: false, activeIndex: -1 }, 'with', 'ArrowDown', false)
    expect(down.nextState).toEqual({ open: true, activeIndex: 1 })
    expect(down.preventDefault).toBe(true)
    expect(down.commitValue).toBeUndefined()

    const enter = handleSelectKeyDown(options, { open: false, activeIndex: -1 }, 'without', 'Enter', false)
    expect(enter.nextState).toEqual({ open: true, activeIndex: 3 })
    expect(enter.commitValue).toBeUndefined()

    const space = handleSelectKeyDown(options, { open: false, activeIndex: -1 }, 'all', ' ', false)
    expect(space.nextState).toEqual({ open: true, activeIndex: 0 })
  })

  it('已选值不存在或被禁用时展开回落到第一个可用项', () => {
    expect(openSelectMenu(options, 'disabled')).toEqual({ open: true, activeIndex: 0 })
    expect(openSelectMenu([{ value: 'x', label: 'x', disabled: true }], 'x')).toEqual({
      open: false,
      activeIndex: -1
    })
  })

  it('方向键与 Home / End 跳过禁用项并在两端停住', () => {
    // 从 index 1 ('with') 向下跳过 index 2 ('disabled') 到 index 3 ('without')
    expect(moveSelectActiveIndex(options, 1, 'down')).toBe(3)
    expect(moveSelectActiveIndex(options, 3, 'down')).toBe(3)

    // 从 index 3 向上跳过 index 2 回到 index 1
    expect(moveSelectActiveIndex(options, 3, 'up')).toBe(1)
    expect(moveSelectActiveIndex(options, 0, 'up')).toBe(0)

    expect(moveSelectActiveIndex(options, 1, 'last')).toBe(3)
    expect(moveSelectActiveIndex(options, 3, 'first')).toBe(0)
  })

  it('展开态按 Enter / Space 提交活动项并收起；按 Esc 不改值并阻止冒泡', () => {
    const committed = handleSelectKeyDown(
      options,
      { open: true, activeIndex: 3 },
      'all',
      'Enter',
      false
    )
    expect(committed.nextState).toEqual({ open: false, activeIndex: -1 })
    expect(committed.commitValue).toBe('without')
    expect(committed.preventDefault).toBe(true)

    const spaceCommitted = handleSelectKeyDown(
      options,
      { open: true, activeIndex: 1 },
      'all',
      ' ',
      false
    )
    expect(spaceCommitted.commitValue).toBe('with')

    const escaped = handleSelectKeyDown(
      options,
      { open: true, activeIndex: 3 },
      'all',
      'Escape',
      false
    )
    expect(escaped.nextState).toEqual({ open: false, activeIndex: -1 })
    expect(escaped.commitValue).toBeUndefined()
    expect(escaped.preventDefault).toBe(true)
    expect(escaped.stopPropagation).toBe(true)
  })

  it('展开态按 Tab 收起菜单但不拦截焦点切换；输入法组合态直接放行', () => {
    const tabbed = handleSelectKeyDown(
      options,
      { open: true, activeIndex: 1 },
      'all',
      'Tab',
      false
    )
    expect(tabbed).toEqual({
      nextState: { open: false, activeIndex: -1 },
      preventDefault: false,
      stopPropagation: false
    })

    const composing = handleSelectKeyDown(
      options,
      { open: true, activeIndex: 1 },
      'all',
      'Enter',
      true
    )
    expect(composing).toEqual({
      nextState: { open: true, activeIndex: 1 },
      preventDefault: false,
      stopPropagation: false
    })
  })
})
