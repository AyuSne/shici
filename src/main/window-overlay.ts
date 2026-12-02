import {
  isTitleBarSurface,
  titleBarOverlayFor,
  type TitleBarOverlay,
  type TitleBarSurface
} from '../shared/theme'
import { resolveTheme, type Theme, type ThemePreference } from '../shared/types'
import type { SetTitleBarSurfaceResult } from '../shared/ui-preferences'

export interface OverlayWindowLike {
  setBackgroundColor(color: string): void
  setTitleBarOverlay(overlay: TitleBarOverlay): void
}

export interface WindowOverlayHost {
  platform: NodeJS.Platform
  setThemeSource(preference: ThemePreference): void
  shouldUseDarkColors(): boolean
  getWindows(): readonly OverlayWindowLike[]
}

/**
 * 主进程窗口底色与原生 titleBarOverlay 同步控制器（纯内存，不落库）。
 * 常规模式下取底盘色（L 型底盘），阅读专注模式下切为画布色，且在跟随系统
 * 切换深浅时保留当前表面，不退回底盘。
 */
export function createWindowOverlaySync(host: WindowOverlayHost) {
  let currentPreference: ThemePreference = 'system'
  let currentTheme: Theme = resolveTheme(currentPreference, host.shouldUseDarkColors())
  let currentSurface: TitleBarSurface = 'chassis'

  function syncWindows(theme: Theme, surface: TitleBarSurface): void {
    const overlay = titleBarOverlayFor(theme, surface)
    for (const window of host.getWindows()) {
      window.setBackgroundColor(overlay.color)
      if (host.platform !== 'darwin') {
        window.setTitleBarOverlay(overlay)
      }
    }
  }

  function applyTheme(preference: ThemePreference): Theme {
    currentPreference = preference
    host.setThemeSource(preference)
    currentTheme = resolveTheme(preference, host.shouldUseDarkColors())
    syncWindows(currentTheme, currentSurface)
    return currentTheme
  }

  function setSurface(surface: TitleBarSurface): SetTitleBarSurfaceResult {
    if (!isTitleBarSurface(surface)) {
      return { applied: false, surface: currentSurface, theme: currentTheme }
    }
    currentSurface = surface
    currentTheme = resolveTheme(currentPreference, host.shouldUseDarkColors())
    syncWindows(currentTheme, currentSurface)
    return { applied: true, surface: currentSurface, theme: currentTheme }
  }

  return {
    applyTheme,
    setSurface,
    currentSurface: () => currentSurface,
    currentOverlay: () => titleBarOverlayFor(currentTheme, currentSurface),
    currentBackdrop: () => titleBarOverlayFor(currentTheme, currentSurface).color
  }
}
