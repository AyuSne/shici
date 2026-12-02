import { useRef } from 'react'
import type { NavCountKey } from '../../../shared/counts'
import { BrandMark } from './brand-mark'
import { Icon } from './icons'
import { SlidingIndicator } from './motion/SlidingIndicator'
import { navigateFromGlobal } from '../navigate'
import { NAV_ITEMS } from '../navigation'
import { useNavCounts } from '../nav-counts/use-nav-counts'
import type { Route } from '../routes'

/**
 * 计数说明用词各按对象来：对话页那个数字是未归档的钉住，不是线程数。
 * 单词写清楚，读屏与悬停都用同一句，不把「对话 N 个」拼给用户。
 */
const COUNT_TEXT: Record<NavCountKey, (value: number) => string> = {
  entries: (value) => `词条 ${value} 个`,
  articles: (value) => `文章 ${value} 篇`,
  unfiled: (value) => `未归档 ${value} 条`
}

/**
 * 统一可折叠全局侧栏：同一个 DOM 在 222px 完整栏与 58px 图标轨之间平滑切换；
 * 阅读专注模式下整栏让出画布（宽度归零、`inert`，不进无障碍树）。
 * 展开态由 SlidingIndicator（FLIP 共享元素白底胶囊）指示当前页；
 * 收起态保留悬停浮标（「页面名 + 计数」）与未归档琥珀微点。
 */
export function GlobalNav({
  route,
  collapsed,
  hidden = false,
  onToggleCollapsed,
  onOpenSearch
}: {
  route: Route
  collapsed: boolean
  hidden?: boolean
  onToggleCollapsed: () => void
  onOpenSearch: () => void
}) {
  const counts = useNavCounts().counts
  const navRef = useRef<HTMLElement>(null)
  const toggleLabel = collapsed ? '展开侧栏' : '收起侧栏'

  return (
    <aside
      className={[
        'globals',
        collapsed ? 'is-collapsed' : '',
        hidden ? 'is-hidden' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      data-sidebar-collapsed={collapsed ? 'true' : 'false'}
      data-sidebar-hidden={hidden ? 'true' : 'false'}
      aria-hidden={hidden ? true : undefined}
      inert={hidden ? true : undefined}
    >
      <div className="nav-head">
        <div className="brand">
          <BrandMark />
          <span className="nav-text">拾词</span>
        </div>
        <button
          type="button"
          className="nav-collapse"
          aria-label={toggleLabel}
          title={`${toggleLabel} (Ctrl+B)`}
          onClick={onToggleCollapsed}
        >
          <Icon name="panel" />
        </button>
      </div>
      <button
        type="button"
        className="nav-item nav-search"
        aria-label="全局搜索"
        title="全局搜索 (Ctrl+K)"
        data-search-trigger="true"
        onClick={onOpenSearch}
      >
        <Icon name="search" />
        <span className="nav-label">搜索</span>
        <kbd className="nav-kbd">Ctrl K</kbd>
        {collapsed ? (
          <span className="nav-tip" aria-hidden="true">
            全局搜索 · Ctrl K
          </span>
        ) : null}
      </button>
      <nav ref={navRef} className="nav" aria-label="全局导航">
        <SlidingIndicator
          axis="y"
          activeKey={`${route}:${collapsed ? 'c' : 'e'}`}
          containerRef={navRef}
          className="nav-pill-bg"
        />
        {NAV_ITEMS.map((item) => {
          const value = item.count === undefined || counts === null ? null : counts[item.count]
          const countText =
            item.count === undefined || value === null ? null : COUNT_TEXT[item.count](value)
          const tooltip = countText === null ? item.label : `${item.label} · ${countText}`
          const isUnfiledAccent = item.count === 'unfiled' && value !== null && value > 0
          return (
            <button
              key={item.route}
              type="button"
              className="nav-item"
              aria-label={item.label}
              title={countText ?? undefined}
              aria-current={item.route === route ? 'page' : undefined}
              aria-describedby={value === null ? undefined : `nav-count-${item.count}`}
              onClick={() => navigateFromGlobal(item.route)}
            >
              <Icon name={item.icon} />
              <span className="nav-label">{item.label}</span>
              {value === null ? null : (
                <span
                  className={isUnfiledAccent ? 'nav-count is-accent' : 'nav-count'}
                  data-nav-count={item.count}
                  aria-hidden="true"
                >
                  {value}
                </span>
              )}
              {isUnfiledAccent ? (
                <span className="nav-dot" data-nav-dot="true" aria-hidden="true" />
              ) : null}
              {collapsed ? (
                <span className="nav-tip" aria-hidden="true">
                  {tooltip}
                </span>
              ) : null}
            </button>
          )
        })}
        {/* 数字本身对读屏用户有意义，但不要把「词条 12」并进按钮的可访问名称。 */}
        {NAV_ITEMS.map((item) => {
          if (item.count === undefined || counts === null) return null
          return (
            <span
              key={item.count}
              id={`nav-count-${item.count}`}
              className="visually-hidden"
            >
              {COUNT_TEXT[item.count](counts[item.count])}
            </span>
          )
        })}
      </nav>
      <div className="nav-foot">
        <span className="nav-offline-dot" aria-hidden="true" />
        <span className="nav-text">离线可用 · 模型调用按设置</span>
      </div>
    </aside>
  )
}
