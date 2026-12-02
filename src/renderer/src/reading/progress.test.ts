import { describe, expect, it } from 'vitest'
import { readingProgress } from './progress'

/** 顶部 2px 琥珀进度丝线：0 起、1 止，永远落在可绘制的区间里。 */
describe('阅读进度丝线', () => {
  it('按滚动位置线性推进', () => {
    expect(readingProgress({ scrollTop: 0, scrollHeight: 2000, clientHeight: 1000 })).toBe(0)
    expect(readingProgress({ scrollTop: 500, scrollHeight: 2000, clientHeight: 1000 })).toBe(0.5)
    expect(readingProgress({ scrollTop: 1000, scrollHeight: 2000, clientHeight: 1000 })).toBe(1)
  })

  it('滚动越界与负值都夹在 0–1', () => {
    expect(readingProgress({ scrollTop: -40, scrollHeight: 2000, clientHeight: 1000 })).toBe(0)
    expect(readingProgress({ scrollTop: 5000, scrollHeight: 2000, clientHeight: 1000 })).toBe(1)
  })

  it('正文一屏放得下时视为整篇可见', () => {
    expect(readingProgress({ scrollTop: 0, scrollHeight: 800, clientHeight: 900 })).toBe(1)
  })

  it('还没有量到尺寸时不出线', () => {
    expect(readingProgress({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 })).toBe(0)
  })
})
