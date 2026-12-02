import type { TitleBarSurface } from '../../../shared/theme'
import type { Route } from '../routes'

/**
 * #87 阅读专注模式的纯规则：它只属于阅读正文，切到「本篇选词」或任何别的页面自动退出；
 * 顶边（含主进程 titleBarOverlay）在专注模式切为纸面画布色，退出回到底盘色。
 *
 * Esc 的消费层级也放在这里：浮层 / 下拉 → 轻问抽屉 → 退出专注模式 → 收起定位回跳条。
 * 全部消费完仍停在阅读页，「不再把人踢离阅读页」。
 */

export const READING_FOCUS_SURFACE: TitleBarSurface = 'canvas'
export const READING_CHASSIS_SURFACE: TitleBarSurface = 'chassis'

export type FocusContext = {
  route: Route
  /** 正在看同一篇文章的「本篇选词」子视图。 */
  readingWords: boolean
}

/** 专注模式只对阅读正文成立；本篇选词是整理工作台，不属于清屏阅读。 */
export function focusModeAllowed(context: FocusContext): boolean {
  return context.route === 'reading' && !context.readingWords
}

/** 页面切换后专注模式是否还成立：离开阅读正文一律退出。 */
export function focusModeAfterRouteChange(
  focusMode: boolean,
  context: FocusContext
): boolean {
  if (!focusMode) return false
  return focusModeAllowed(context)
}

/** 顶边表面：专注模式融进画布，常规阅读仍是 L 型底盘。 */
export function titleBarSurfaceFor(focusMode: boolean): TitleBarSurface {
  return focusMode ? READING_FOCUS_SURFACE : READING_CHASSIS_SURFACE
}

export type EscapeLayer = 'overlay' | 'drawer' | 'focus-mode' | 'none'

/**
 * 阅读页 Esc 该交给哪一层消费；`none` 表示停在这一页、什么都不做。
 * 层级严格是「浮层 / 下拉 → 轻问抽屉 → 退出专注模式」，用完不再离开阅读页。
 */
export function escapeLayerFor(state: {
  /** 阅读排版浮层、选词卡、摘录工具等任何浮层 / 下拉。 */
  overlayOpen: boolean
  drawerOpen: boolean
  focusMode: boolean
}): EscapeLayer {
  if (state.overlayOpen) return 'overlay'
  if (state.drawerOpen) return 'drawer'
  if (state.focusMode) return 'focus-mode'
  return 'none'
}
