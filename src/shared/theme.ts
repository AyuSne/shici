import type { Theme } from './types'

/**
 * 窗口外壳底盘色，与 docs/ui-tokens.md 的 --bg-chassis 一致。
 * 常规模式下顶部 32px 纯底盘拖动条、左侧全局栏与原生 titleBarOverlay 同色。
 */
export const THEME_CHASSIS: Record<Theme, string> = {
  light: '#EBE7E0',
  dark: '#0F0F11'
}

/**
 * 内嵌工作画布色，与 docs/ui-tokens.md 的 --bg-canvas 一致。
 * 阅读「专注模式」下顶边与原生 titleBarOverlay 同步切为此色，融入纸面。
 */
export const THEME_CANVAS: Record<Theme, string> = {
  light: '#FAF9F5',
  dark: '#17171A'
}

/** 兼容旧引用：等同画布底色。 */
export const THEME_PAPER = THEME_CANVAS

/** 原生窗口控制区的符号色，取 token 表的 --ink。 */
export const THEME_INK: Record<Theme, string> = {
  light: '#1B1A17',
  dark: '#EEEAE1'
}

/** 顶部纯底盘拖动条与原生覆盖控制区共用高度。 */
export const TITLEBAR_HEIGHT = 32

/** 顶部拖动条与 titleBarOverlay 的表面角色：常规 L 型底盘 vs 专注模式纸面画布。 */
export type TitleBarSurface = 'chassis' | 'canvas'

export function isTitleBarSurface(value: unknown): value is TitleBarSurface {
  return value === 'chassis' || value === 'canvas'
}

/**
 * `titleBarOverlay` 的一份值：底色随解析后的主题与当前表面走，符号色取主墨色。
 */
export type TitleBarOverlay = {
  color: string
  symbolColor: string
  height: number
}

export function titleBarOverlayFor(
  theme: Theme,
  surface: TitleBarSurface = 'chassis'
): TitleBarOverlay {
  return {
    color: surface === 'canvas' ? THEME_CANVAS[theme] : THEME_CHASSIS[theme],
    symbolColor: THEME_INK[theme],
    height: TITLEBAR_HEIGHT
  }
}
