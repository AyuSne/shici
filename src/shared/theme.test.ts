import { describe, expect, it } from 'vitest'
import {
  isTitleBarSurface,
  THEME_CANVAS,
  THEME_CHASSIS,
  THEME_INK,
  TITLEBAR_HEIGHT,
  titleBarOverlayFor
} from './theme'

/**
 * 原生覆盖标题栏的颜色来自 docs/ui-tokens.md 的底盘/画布/墨色规范。
 * 期望值直接写死文档 hex 与 32px 高度，不从实现常数反推。
 */
describe('原生覆盖标题栏配色与表面同步', () => {
  it('标题栏高度对齐 32px', () => {
    expect(TITLEBAR_HEIGHT).toBe(32)
  })

  it('浅色：底盘为 #EBE7E0、专注画布为 #FAF9F5、符号为 #1B1A17', () => {
    expect(THEME_CHASSIS.light).toBe('#EBE7E0')
    expect(THEME_CANVAS.light).toBe('#FAF9F5')
    expect(THEME_INK.light).toBe('#1B1A17')
    expect(titleBarOverlayFor('light')).toEqual({
      color: '#EBE7E0',
      symbolColor: '#1B1A17',
      height: 32
    })
    expect(titleBarOverlayFor('light', 'chassis')).toEqual({
      color: '#EBE7E0',
      symbolColor: '#1B1A17',
      height: 32
    })
    expect(titleBarOverlayFor('light', 'canvas')).toEqual({
      color: '#FAF9F5',
      symbolColor: '#1B1A17',
      height: 32
    })
  })

  it('深色：底盘为 #0F0F11、专注画布为 #17171A、符号为 #EEEAE1', () => {
    expect(THEME_CHASSIS.dark).toBe('#0F0F11')
    expect(THEME_CANVAS.dark).toBe('#17171A')
    expect(THEME_INK.dark).toBe('#EEEAE1')
    expect(titleBarOverlayFor('dark')).toEqual({
      color: '#0F0F11',
      symbolColor: '#EEEAE1',
      height: 32
    })
    expect(titleBarOverlayFor('dark', 'chassis')).toEqual({
      color: '#0F0F11',
      symbolColor: '#EEEAE1',
      height: 32
    })
    expect(titleBarOverlayFor('dark', 'canvas')).toEqual({
      color: '#17171A',
      symbolColor: '#EEEAE1',
      height: 32
    })
  })

  it('只接受 chassis / canvas 两种表面枚举', () => {
    expect(isTitleBarSurface('chassis')).toBe(true)
    expect(isTitleBarSurface('canvas')).toBe(true)
    expect(isTitleBarSurface('paper')).toBe(false)
    expect(isTitleBarSurface(null)).toBe(false)
    expect(isTitleBarSurface(undefined)).toBe(false)
  })
})
