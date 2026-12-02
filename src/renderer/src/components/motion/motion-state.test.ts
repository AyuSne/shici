import { describe, expect, it } from 'vitest'
import {
  measureIndicatorTarget,
  nextPresencePhase,
  presencePhaseClass,
  resolveStatefulButton
} from './motion-state'

describe('nextPresencePhase（SymmetricOverlay / SlideDrawer / SymmetricToast 状态转移）', () => {
  it('presencePhaseClass 把生命周期状态映射为一致的 CSS 类名', () => {
    expect(presencePhaseClass('closed')).toBe('is-entering')
    expect(presencePhaseClass('entering')).toBe('is-entering')
    expect(presencePhaseClass('open')).toBe('is-open')
    expect(presencePhaseClass('exiting')).toBe('is-exiting')
  })

  it('正常动效下按 closed → entering → open → exiting → closed 对称流转', () => {
    let phase = nextPresencePhase('closed', 'open', false)
    expect(phase).toBe('entering')

    phase = nextPresencePhase(phase, 'entered', false)
    expect(phase).toBe('open')

    phase = nextPresencePhase(phase, 'close', false)
    expect(phase).toBe('exiting')

    phase = nextPresencePhase(phase, 'exit-done', false)
    expect(phase).toBe('closed')
  })

  it('退场途中重新打开时可打断退场、直接回到 open', () => {
    expect(nextPresencePhase('exiting', 'open', false)).toBe('open')
    expect(nextPresencePhase('entering', 'close', false)).toBe('exiting')
  })

  it('已关闭时重复 close 或 exit-done 保持 closed', () => {
    expect(nextPresencePhase('closed', 'close', false)).toBe('closed')
    expect(nextPresencePhase('closed', 'exit-done', false)).toBe('closed')
  })

  it('prefers-reduced-motion 下跳过进入与退场过渡，立即开关', () => {
    expect(nextPresencePhase('closed', 'open', true)).toBe('open')
    expect(nextPresencePhase('open', 'close', true)).toBe('closed')
    expect(nextPresencePhase('entering', 'close', true)).toBe('closed')
    expect(nextPresencePhase('exiting', 'open', true)).toBe('open')
  })
})

describe('measureIndicatorTarget（SlidingIndicator FLIP 测量）', () => {
  const rect = { offsetLeft: 120, offsetTop: 78, offsetWidth: 88, offsetHeight: 36 }

  it('x 轴按 offsetLeft 与 offsetWidth 定位，y 轴按 offsetTop 与 offsetHeight 定位', () => {
    expect(measureIndicatorTarget('x', rect, null, false)).toEqual({
      pos: 120,
      size: 88,
      animate: false
    })
    expect(measureIndicatorTarget('y', rect, null, false)).toEqual({
      pos: 78,
      size: 36,
      animate: false
    })
  })

  it('首次测量不播放滑入动画，之后位置或尺寸变化才触发 FLIP 过渡', () => {
    const first = measureIndicatorTarget('y', rect, null, false)
    expect(first.animate).toBe(false)

    const same = measureIndicatorTarget('y', rect, { pos: 78, size: 36 }, false)
    expect(same.animate).toBe(false)

    const moved = measureIndicatorTarget(
      'y',
      { ...rect, offsetTop: 117 },
      { pos: 78, size: 36 },
      false
    )
    expect(moved).toEqual({ pos: 117, size: 36, animate: true })
  })

  it('减少动态效果时即使位置变化也不启用滑块过渡', () => {
    expect(measureIndicatorTarget('x', rect, { pos: 12, size: 70 }, true)).toEqual({
      pos: 120,
      size: 88,
      animate: false
    })
  })
})

describe('resolveStatefulButton（StatefulButton 原地状态变形）', () => {
  it('loading 态锁定点击并标记 aria-busy', () => {
    expect(resolveStatefulButton('loading', false)).toEqual({
      disabled: true,
      busy: true,
      showSpinner: true,
      showCheck: false
    })
  })

  it('success 态展示绘制对勾且恢复可点击（除非外部显式 disabled）', () => {
    expect(resolveStatefulButton('success', false)).toEqual({
      disabled: false,
      busy: false,
      showSpinner: false,
      showCheck: true
    })
    expect(resolveStatefulButton('success', true).disabled).toBe(true)
  })

  it('idle 与 error 态不显示加载旋钮或成功对勾', () => {
    expect(resolveStatefulButton('idle', false)).toEqual({
      disabled: false,
      busy: false,
      showSpinner: false,
      showCheck: false
    })
    expect(resolveStatefulButton('error', false)).toEqual({
      disabled: false,
      busy: false,
      showSpinner: false,
      showCheck: false
    })
  })
})
