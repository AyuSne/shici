import { describe, expect, it } from 'vitest'
import {
  escapeLayerFor,
  focusModeAllowed,
  focusModeAfterRouteChange,
  titleBarSurfaceFor
} from './focus-mode'

/**
 * #87 阅读专注模式：只在阅读正文成立；切到「本篇选词」或任何别的页面自动退出；
 * Esc 严格按「浮层 / 下拉 → 轻问抽屉 → 退出专注」的层级消费，不再把人踢离阅读页。
 */

describe('专注模式的适用范围', () => {
  it('只有阅读正文允许专注模式，本篇选词与其它页面都不允许', () => {
    expect(focusModeAllowed({ route: 'reading', readingWords: false })).toBe(true)
    expect(focusModeAllowed({ route: 'reading', readingWords: true })).toBe(false)
    expect(focusModeAllowed({ route: 'home', readingWords: false })).toBe(false)
    expect(focusModeAllowed({ route: 'entries', readingWords: false })).toBe(false)
  })

  it('切到本篇选词或任何其它页面都会退出专注模式', () => {
    expect(focusModeAfterRouteChange(true, { route: 'reading', readingWords: true })).toBe(false)
    expect(focusModeAfterRouteChange(true, { route: 'library', readingWords: false })).toBe(false)
    // 同一条阅读正文里的地址变化（换篇、定位）不该退出。
    expect(focusModeAfterRouteChange(true, { route: 'reading', readingWords: false })).toBe(true)
    // 本来就没开时也不会被这些页面「打开」。
    expect(focusModeAfterRouteChange(false, { route: 'reading', readingWords: false })).toBe(false)
  })

  it('专注模式把顶边切成画布色，退出后回到底盘色', () => {
    expect(titleBarSurfaceFor(true)).toBe('canvas')
    expect(titleBarSurfaceFor(false)).toBe('chassis')
  })
})

describe('Esc 的消费层级', () => {
  const base = {
    overlayOpen: false,
    drawerOpen: false,
    focusMode: false
  }

  it('浮层 / 下拉优先', () => {
    expect(escapeLayerFor({ ...base, overlayOpen: true, drawerOpen: true, focusMode: true })).toBe(
      'overlay'
    )
  })

  it('其次轻问抽屉，最后才退出专注模式', () => {
    expect(escapeLayerFor({ ...base, drawerOpen: true, focusMode: true })).toBe('drawer')
    expect(escapeLayerFor({ ...base, focusMode: true })).toBe('focus-mode')
  })

  it('没有浮层、抽屉与专注模式时什么都不做，不离开阅读页', () => {
    expect(escapeLayerFor(base)).toBe('none')
  })
})
