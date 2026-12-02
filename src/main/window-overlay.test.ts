import { describe, expect, it } from 'vitest'
import type { TitleBarOverlay } from '../shared/theme'
import type { ThemePreference } from '../shared/types'
import { createWindowOverlaySync, type OverlayWindowLike } from './window-overlay'

function fakeHost(options: { platform?: NodeJS.Platform; systemDark?: boolean } = {}) {
  let themeSource: ThemePreference = 'system'
  let systemDark = options.systemDark ?? false
  const backgroundCalls: string[] = []
  const overlayCalls: TitleBarOverlay[] = []
  const window: OverlayWindowLike = {
    setBackgroundColor(color) {
      backgroundCalls.push(color)
    },
    setTitleBarOverlay(overlay) {
      overlayCalls.push(overlay)
    }
  }
  const windows: OverlayWindowLike[] = [window]
  return {
    host: {
      platform: options.platform ?? 'win32',
      setThemeSource(preference: ThemePreference) {
        themeSource = preference
      },
      shouldUseDarkColors() {
        return systemDark
      },
      getWindows() {
        return windows
      }
    },
    setSystemDark(value: boolean) {
      systemDark = value
    },
    getThemeSource: () => themeSource,
    backgroundCalls,
    overlayCalls
  }
}

describe('createWindowOverlaySync', () => {
  it('默认底盘表面随浅色 / 深色与跟随系统同步 32px 覆盖栏', () => {
    const env = fakeHost({ systemDark: false })
    const sync = createWindowOverlaySync(env.host)

    expect(sync.applyTheme('light')).toBe('light')
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#EBE7E0',
      symbolColor: '#1B1A17',
      height: 32
    })
    expect(env.backgroundCalls.at(-1)).toBe('#EBE7E0')

    expect(sync.applyTheme('dark')).toBe('dark')
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#0F0F11',
      symbolColor: '#EEEAE1',
      height: 32
    })
    expect(env.backgroundCalls.at(-1)).toBe('#0F0F11')

    env.setSystemDark(true)
    expect(sync.applyTheme('system')).toBe('dark')
    expect(env.getThemeSource()).toBe('system')
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#0F0F11',
      symbolColor: '#EEEAE1',
      height: 32
    })
  })

  it('切到 canvas 表面时同步画布底色，且系统切换深浅仍保持当前表面', () => {
    const env = fakeHost({ systemDark: false })
    const sync = createWindowOverlaySync(env.host)
    sync.applyTheme('system')

    expect(sync.setSurface('canvas')).toEqual({
      applied: true,
      surface: 'canvas',
      theme: 'light'
    })
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#FAF9F5',
      symbolColor: '#1B1A17',
      height: 32
    })
    expect(env.backgroundCalls.at(-1)).toBe('#FAF9F5')

    // 系统切到深色时，表面仍停留在 canvas，不回退到底盘色。
    env.setSystemDark(true)
    expect(sync.applyTheme('system')).toBe('dark')
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#17171A',
      symbolColor: '#EEEAE1',
      height: 32
    })

    expect(sync.setSurface('chassis')).toEqual({
      applied: true,
      surface: 'chassis',
      theme: 'dark'
    })
    expect(env.overlayCalls.at(-1)).toEqual({
      color: '#0F0F11',
      symbolColor: '#EEEAE1',
      height: 32
    })
  })

  it('非法表面枚举被拒绝，不改写当前状态也不误调窗口', () => {
    const env = fakeHost()
    const sync = createWindowOverlaySync(env.host)
    sync.applyTheme('light')
    const countBefore = env.overlayCalls.length

    expect(sync.setSurface('bogus' as never)).toEqual({
      applied: false,
      surface: 'chassis',
      theme: 'light'
    })
    expect(env.overlayCalls).toHaveLength(countBefore)
  })

  it('macOS 不调用 setTitleBarOverlay', () => {
    const env = fakeHost({ platform: 'darwin' })
    const sync = createWindowOverlaySync(env.host)
    sync.applyTheme('dark')
    sync.setSurface('canvas')

    expect(env.overlayCalls).toEqual([])
    expect(env.backgroundCalls.at(-1)).toBe('#17171A')
  })
})
