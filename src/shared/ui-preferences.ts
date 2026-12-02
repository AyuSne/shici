import type { TitleBarSurface } from './theme'
import type { Theme } from './types'

/**
 * 界面偏好的跨层类型。它们都落在既有 `setting` 表里，不进任何业务表，
 * 因此整库备份 / 恢复天然带上，也不改变 schema 版本。
 */

/** 侧栏折叠偏好的 setting 键；值是 'true' / 'false'。 */
export const SIDEBAR_COLLAPSED_SETTING_KEY = 'ui.sidebarCollapsed'

/** 渲染层启动时读到的一组界面偏好。 */
export type UiPreferences = {
  /** 全局侧栏是否收成 58px 图标轨道。 */
  sidebarCollapsed: boolean
}

/** 写入侧栏折叠偏好；只接受布尔值，坏输入原样返回当前值。 */
export type SaveSidebarPreferenceRequest = {
  collapsed: boolean
}

export type SaveSidebarPreferenceResult = {
  saved: boolean
  collapsed: boolean
}

/** 纯视觉信号：同步原生 titleBarOverlay 表面（L 型底盘 vs 专注模式纸面画布），零落库。 */
export type SetTitleBarSurfaceRequest = {
  surface: TitleBarSurface
}

export type SetTitleBarSurfaceResult = {
  applied: boolean
  surface: TitleBarSurface
  theme: Theme
}
