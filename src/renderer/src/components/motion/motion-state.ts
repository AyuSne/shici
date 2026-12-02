/**
 * 统一动效原语的纯状态与几何计算，脱离 DOM 可独立测。
 */

export type PresencePhase = 'closed' | 'entering' | 'open' | 'exiting'
export type PresenceEvent = 'open' | 'entered' | 'close' | 'exit-done'

export function presencePhaseClass(phase: PresencePhase): 'is-entering' | 'is-open' | 'is-exiting' {
  if (phase === 'open') return 'is-open'
  if (phase === 'exiting') return 'is-exiting'
  return 'is-entering'
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * SymmetricOverlay / SlideDrawer / SymmetricToast 共用的可打断挂载与退场状态机。
 * 退场途中再次打开可直接回到 open；prefers-reduced-motion 下跳过进入与退场延迟。
 */
export function nextPresencePhase(
  current: PresencePhase,
  event: PresenceEvent,
  reducedMotion: boolean
): PresencePhase {
  if (event === 'open') {
    if (reducedMotion) return 'open'
    if (current === 'exiting' || current === 'open') return 'open'
    return 'entering'
  }
  if (event === 'entered') {
    if (current === 'entering') return 'open'
    return current
  }
  if (event === 'close') {
    if (current === 'closed') return 'closed'
    return reducedMotion ? 'closed' : 'exiting'
  }
  // 'exit-done'
  return current === 'exiting' ? 'closed' : current
}

export type IndicatorAxis = 'x' | 'y'

export type ElementBoxMetrics = {
  offsetLeft: number
  offsetTop: number
  offsetWidth: number
  offsetHeight: number
}

export type IndicatorSnapshot = {
  pos: number
  size: number
}

export type IndicatorPlan = IndicatorSnapshot & {
  animate: boolean
}

/**
 * 计算 SlidingIndicator 在指定轴向的目标位置与尺寸。
 * 首次定位（prev === null）直接落位不播动画；位置或尺寸变化且非 reducedMotion 才播 FLIP 过渡。
 */
export function measureIndicatorTarget(
  axis: IndicatorAxis,
  rect: ElementBoxMetrics,
  prev: IndicatorSnapshot | null,
  reducedMotion: boolean
): IndicatorPlan {
  const pos = axis === 'x' ? rect.offsetLeft : rect.offsetTop
  const size = axis === 'x' ? rect.offsetWidth : rect.offsetHeight
  const changed = prev !== null && (prev.pos !== pos || prev.size !== size)
  return {
    pos,
    size,
    animate: !reducedMotion && changed
  }
}

export type StatefulButtonState = 'idle' | 'loading' | 'success' | 'error'

export type StatefulButtonPresentation = {
  disabled: boolean
  busy: boolean
  showSpinner: boolean
  showCheck: boolean
}

export function resolveStatefulButton(
  state: StatefulButtonState,
  externalDisabled: boolean
): StatefulButtonPresentation {
  return {
    disabled: externalDisabled || state === 'loading',
    busy: state === 'loading',
    showSpinner: state === 'loading',
    showCheck: state === 'success'
  }
}
