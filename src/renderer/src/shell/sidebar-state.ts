/**
 * #87 应用外壳的侧栏状态机：渲染宽度只有 0 / 58 / 222 三档，纯粹由「持久化偏好 +
 * 专注模式 + 轻问抽屉让位」决定。让位（autoYielded）是纯内存态：绝不写回 setting，
 * 抽屉关上、视口变宽或退出专注模式就还原。所有转移都是纯函数，便于单元测试。
 */

/** 展开的完整侧栏；与 app.css 的 grid 轨道一致。 */
export const SIDEBAR_WIDTH_FULL = 222
/** 收起后的图标轨。 */
export const SIDEBAR_WIDTH_RAIL = 58
/** 专注模式：侧栏整栏让出画布。 */
export const SIDEBAR_WIDTH_HIDDEN = 0
/** 视口低于这一宽度时，轻问抽屉打开会临时把侧栏收成图标轨。 */
export const SIDEBAR_YIELD_BREAKPOINT = 1440

export type ShellState = {
  /** 用户持久化的偏好：侧栏收成 58px 图标轨。 */
  userCollapsed: boolean
  /** 纯内存让位：抽屉打开且视口偏紧时临时收轨。 */
  autoYielded: boolean
  /** 用户在这次让位里显式展开过：本次抽屉会话不再自动收。 */
  yieldSuppressed: boolean
  /** 阅读专注模式：隐藏侧栏、顶边与 titleBarOverlay 切画布色。 */
  focusMode: boolean
  /** 阅读轻问抽屉是否打开。 */
  drawerOpen: boolean
  /** 当前视口宽度，来自渲染层的 window.innerWidth。 */
  viewportWidth: number
}

export type ShellEvent =
  | { kind: 'toggle-sidebar' }
  | { kind: 'set-drawer'; open: boolean }
  | { kind: 'set-viewport'; width: number }
  | { kind: 'set-focus'; active: boolean }

export function initialShellState(input: {
  userCollapsed: boolean
  viewportWidth: number
}): ShellState {
  return reconcile({
    userCollapsed: input.userCollapsed,
    autoYielded: false,
    yieldSuppressed: false,
    focusMode: false,
    drawerOpen: false,
    viewportWidth: input.viewportWidth
  })
}

/** 让位条件：抽屉开着、不在专注模式、用户偏好展开、视口偏紧、且这次没有被显式压过。 */
export function shouldYieldSidebar(state: ShellState): boolean {
  return (
    state.drawerOpen &&
    !state.focusMode &&
    !state.userCollapsed &&
    state.viewportWidth < SIDEBAR_YIELD_BREAKPOINT &&
    !state.yieldSuppressed
  )
}

/** 从原始输入推出 autoYielded，其余字段原样保留。 */
function reconcile(state: ShellState): ShellState {
  const autoYielded = shouldYieldSidebar(state)
  return autoYielded === state.autoYielded ? state : { ...state, autoYielded }
}

/** 当前是否呈现为图标轨（用户偏好或自动让位），与专注模式的隐藏互不干扰。 */
export function effectiveCollapsed(state: ShellState): boolean {
  return state.userCollapsed || state.autoYielded
}

/** 侧栏在网格里实际占的宽度：专注模式整栏让出，否则 58 / 222。 */
export function sidebarWidth(state: ShellState): number {
  if (state.focusMode) return SIDEBAR_WIDTH_HIDDEN
  return effectiveCollapsed(state) ? SIDEBAR_WIDTH_RAIL : SIDEBAR_WIDTH_FULL
}

/**
 * 侧栏的唯一状态转移入口。显式切换会写持久化偏好，并取消本次抽屉会话里的自动让位：
 * 用户手动展开就该留在展开态，直到抽屉关掉再打开。
 */
export function reduceShellState(state: ShellState, event: ShellEvent): ShellState {
  switch (event.kind) {
    case 'toggle-sidebar': {
      // 让位中呈现的就是收起：这一点点击在语义上是「展开」，同时不再让位。
      const expandFromYield = state.autoYielded && !state.userCollapsed
      return reconcile({
        ...state,
        userCollapsed: expandFromYield ? false : !state.userCollapsed,
        autoYielded: false,
        yieldSuppressed: yieldSuppressionAfterToggle(state, expandFromYield)
      })
    }
    case 'set-drawer':
      return reconcile({
        ...state,
        drawerOpen: event.open,
        // 抽屉关掉就结束这次让位会话，下次打开重新判断。
        yieldSuppressed: event.open ? state.yieldSuppressed : false
      })
    case 'set-viewport':
      return reconcile({ ...state, viewportWidth: event.width })
    case 'set-focus':
      return reconcile({
        ...state,
        focusMode: event.active,
        // 进出专注模式都重新判断让位：退出时抽屉还开着就恢复临时收轨。
        yieldSuppressed: false
      })
  }
}

/** 显式展开被让位压住的侧栏时，这次抽屉会话不再自动收；其余切换保持原样。 */
function yieldSuppressionAfterToggle(state: ShellState, expanded: boolean): boolean {
  if (expanded) return true
  return state.drawerOpen ? state.yieldSuppressed : false
}
