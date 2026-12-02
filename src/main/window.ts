import { app, BrowserWindow, nativeTheme } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TitleBarSurface } from '../shared/theme'
import type { Theme, ThemePreference } from '../shared/types'
import type { SetTitleBarSurfaceResult } from '../shared/ui-preferences'
import { createWindowOverlaySync } from './window-overlay'

const overlaySync = createWindowOverlaySync({
  platform: process.platform,
  setThemeSource(preference) {
    nativeTheme.themeSource = preference
  },
  shouldUseDarkColors() {
    return nativeTheme.shouldUseDarkColors
  },
  getWindows() {
    return BrowserWindow.getAllWindows()
  }
})

/**
 * 开发态窗口宿主仍是通用 electron.exe，需显式指到随产物复制的 icon.ico；
 * 打包产物已把 build/icon.ico 嵌进拾词.exe 资源段，无需再从 asar 读文件路径。
 */
function resolveWindowIcon(): string | undefined {
  if (app.isPackaged) {
    return undefined
  }
  const devIcon = join(__dirname, 'icon.ico')
  return existsSync(devIcon) ? devIcon : undefined
}

/**
 * 主题偏好落到原生侧：themeSource、窗口底色与覆盖标题栏配色，返回解析后的实际配色。
 * 跟随系统时 Windows 改了深浅，调用方用 nativeTheme 的 updated 事件再调一次。
 */
export function applyThemePreference(preference: ThemePreference): Theme {
  return overlaySync.applyTheme(preference)
}

/**
 * 同步原生覆盖标题栏的视觉表面（常规 L 型底盘 vs 专注模式纸面画布），纯内存不落库。
 */
export function setTitleBarSurface(surface: TitleBarSurface): SetTitleBarSurfaceResult {
  return overlaySync.setSurface(surface)
}

export function createMainWindow(themePreference: ThemePreference): BrowserWindow {
  // 先让 Electron 按偏好解析系统配色，窗口底色与界面首帧才一致。
  applyThemePreference(themePreference)

  const icon = resolveWindowIcon()
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    // 900 是界面最后一个断点；融合标题栏后窗口不再有系统边框，
    // 最小宽度按内容给 884，等价于旧版 900 外框里的可用正文宽度。
    minWidth: 884,
    minHeight: 640,
    show: false,
    title: '拾词',
    // 融合式原生标题栏：渲染层顶部 32px 纯底盘拖动条，颜色随主题与表面实时更新。
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? {}
      : { titleBarOverlay: overlaySync.currentOverlay() }),
    ...(icon === undefined ? {} : { icon }),
    backgroundColor: overlaySync.currentBackdrop(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  window.once('ready-to-show', () => window.show())

  // 应用内不打开窗口、不离开本地页面：所有跳转都由渲染层的视图切换完成。
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== new URL(window.webContents.getURL()).origin) {
        event.preventDefault()
      }
    } catch {
      event.preventDefault()
    }
  })

  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}
