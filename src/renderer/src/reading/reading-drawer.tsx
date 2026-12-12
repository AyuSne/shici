import { useEffect, useRef, type ReactNode } from 'react'
import type { ReadingDrawerTab } from './use-reading-drawer'

export type ReadingDrawerTabSpec = {
  id: ReadingDrawerTab
  label: string
}

/**
 * 题目、轻问与原卷对照共用的一处右侧抽屉。
 *
 * - 一次只看见一个面板，但面板一旦打开过就保持挂载：切走再回来，滚动位置、选中与
 *   正在生成的回答都还在，也不会因此再发一次请求。
 * - 抽屉自己滚动；正文的垂直阅读点由外面的舞台负责，开关抽屉不改它。
 * - 关闭按钮与 Esc 都只收回抽屉；焦点回到打开它的那个顶栏按钮。
 */
export function ReadingDrawer({
  title,
  tabs,
  active,
  onSelect,
  onClose,
  panels,
  allowCloseOnEscape = true
}: {
  /** 抽屉顶部的那一行上下文（卷名或篇名）；不给时用当前面板名。 */
  title?: string
  /** 这次阅读里可用的面板，按顶栏顺序排列。 */
  tabs: readonly ReadingDrawerTabSpec[]
  active: ReadingDrawerTab
  onSelect: (tab: ReadingDrawerTab) => void
  onClose: () => void
  /** 每个面板的内容；给出即挂载，未给出就不占位。 */
  panels: Partial<Record<ReadingDrawerTab, ReactNode>>
  /** 上面还有浮层时为 false：Esc 先关浮层，不越级收起抽屉。 */
  allowCloseOnEscape?: boolean
}) {
  const tabRefs = useRef<Partial<Record<ReadingDrawerTab, HTMLButtonElement | null>>>({})
  const returnFocus = useRef<HTMLElement | null>(null)
  const mounted = useRef(false)

  // 记住打开抽屉前焦点在哪，收起时还回去；键盘用户不会掉到页面别处。
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      const element = document.activeElement
      returnFocus.current = element instanceof HTMLElement ? element : null
      if (active !== 'ask') {
        tabRefs.current[active]?.focus()
      }
    }
  }, [active])

  useEffect(
    () => () => {
      const element = returnFocus.current
      if (element !== null && element.isConnected) element.focus()
    },
    []
  )

  // Esc 只收回抽屉；轻问面板内部的弹层会在自己的监听器里先消费并阻止冒泡。
  useEffect(() => {
    if (!allowCloseOnEscape) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [allowCloseOnEscape, onClose])

  function focusTabAt(index: number): void {
    const target = tabs[index]
    if (!target) return
    onSelect(target.id)
    tabRefs.current[target.id]?.focus()
  }

  const activeSpec = tabs.find((tab) => tab.id === active) ?? tabs[0]
  const effectiveActive = activeSpec?.id ?? active

  return (
    <aside
      className="reading-drawer"
      aria-label="阅读抽屉"
      data-reading-drawer="true"
      data-panel={effectiveActive}
    >
      <header className="reading-drawer-head">
        <div className="reading-drawer-heading">
          <h2 className="reading-drawer-title">
            {title ?? activeSpec?.label ?? '阅读抽屉'}
          </h2>
        </div>
        <div className="reading-drawer-head-actions">
          <button
            type="button"
            className="reading-drawer-close"
            aria-label="收回抽屉"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </header>

      {tabs.length <= 1 ? null : (
        <div
          className="reading-drawer-tabs"
          role="tablist"
          aria-label="阅读抽屉面板"
          aria-orientation="horizontal"
        >
          {tabs.map((tab, index) => {
            const selected = tab.id === effectiveActive
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  tabRefs.current[tab.id] = element
                }}
                type="button"
                role="tab"
                id={`reading-drawer-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`reading-drawer-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className={selected ? 'reading-drawer-tab is-active' : 'reading-drawer-tab'}
                onClick={() => onSelect(tab.id)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                    event.preventDefault()
                    focusTabAt((index + 1) % tabs.length)
                  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    focusTabAt((index - 1 + tabs.length) % tabs.length)
                  } else if (event.key === 'Home') {
                    event.preventDefault()
                    focusTabAt(0)
                  } else if (event.key === 'End') {
                    event.preventDefault()
                    focusTabAt(tabs.length - 1)
                  }
                }}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      )}

      <div className="reading-drawer-panels">
        {tabs.map((tab) => {
          const content = panels[tab.id]
          if (content === undefined) return null
          const selected = tab.id === effectiveActive
          return (
            <section
              key={tab.id}
              role={tabs.length > 1 ? 'tabpanel' : 'region'}
              id={`reading-drawer-panel-${tab.id}`}
              aria-labelledby={tabs.length > 1 ? `reading-drawer-tab-${tab.id}` : undefined}
              aria-label={tabs.length > 1 ? undefined : title ?? activeSpec?.label}
              aria-hidden={selected ? undefined : true}
              data-active={selected ? 'true' : 'false'}
              className={
                selected ? 'reading-drawer-panel is-active' : 'reading-drawer-panel'
              }
            >
              {content}
            </section>
          )
        })}
      </div>
    </aside>
  )
}
