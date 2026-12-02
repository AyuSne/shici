import type { TitleBarSurface } from '../../../shared/theme'

/**
 * 顶部纯底盘拖动条：32px 高、无文字、无底线，与左侧全局栏共同组成连续 L 型底盘；
 * 右上角留出原生最小化 / 最大化 / 关闭控制区（≥ 138px），不放任何交互控件。
 */
export function TitleBar({ surface = 'chassis' }: { surface?: TitleBarSurface }) {
  return (
    <header
      className="titlebar"
      data-titlebar="true"
      data-surface={surface}
      aria-hidden="true"
    />
  )
}
