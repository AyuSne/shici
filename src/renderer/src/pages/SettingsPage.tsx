import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SettingsOverview } from '../../../shared/settings'
import { loadSettingsOverview } from '../api'
import { setChatModel } from '../chat/store'
import { ErrorBlock } from '../components/error-block'
import { SlidingIndicator } from '../components/motion/SlidingIndicator'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { showToast } from '../components/toast-store'
import { failureText } from '../errors'
import { AboutSection } from '../settings/about-section'
import { AppearanceSection } from '../settings/appearance-section'
import { DataSection } from '../settings/data-section'
import { ModelSection } from '../settings/model-section'
import { ReadingDefaultsSection } from '../settings/reading-defaults-section'
import { settingsViewSection, updateSettingsViewSection } from '../view-state'

const SECTIONS = [
  { id: 'model', label: '模型服务' },
  { id: 'reading', label: '阅读' },
  { id: 'appearance', label: '外观' },
  { id: 'data', label: '数据' },
  { id: 'about', label: '关于' }
] as const

type SectionId = (typeof SECTIONS)[number]['id']

const SECTION_IDS: readonly SectionId[] = SECTIONS.map((item) => item.id)

/**
 * 设置页：顶部 FLIP 滑动分段胶囊（模型服务 / 阅读 / 外观 / 数据 / 关于）+ 舒展单列画布。
 *
 * 这里不再有与全局左栏重复的二级导航：分区切换只换画布内容，宽度全留给表单。
 * 分段是真正的 tablist：← / → / Home / End 可切换，选中项只有一个 Tab 停靠点。
 */
export function SettingsPage() {
  const [section, setSection] = useState<SectionId>(settingsViewSection)
  const [sectionSwitchCount, setSectionSwitchCount] = useState(0)
  const [overview, setOverview] = useState<SettingsOverview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const tabsRef = useRef<HTMLDivElement>(null)
  const showLoading = useDelayedLoading(overview === null && loadError === null)

  useEffect(() => {
    let active = true
    setLoadError(null)
    loadSettingsOverview().then(
      (value) => {
        if (active) {
          setOverview(value)
          setChatModel(value.activeModel)
        }
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '设置没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [reloadToken])

  function chooseSection(next: SectionId): void {
    if (next !== section) setSectionSwitchCount((count) => count + 1)
    setSection(next)
    updateSettingsViewSection(next)
  }

  /** 分段的键盘导览：与 ARIA tabs 的惯例一致，方向键在分区之间循环。 */
  function onTabsKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const index = SECTION_IDS.indexOf(section)
    const last = SECTIONS.length - 1
    let nextIndex: number
    if (event.key === 'ArrowRight') {
      nextIndex = index === last ? 0 : index + 1
    } else if (event.key === 'ArrowLeft') {
      nextIndex = index === 0 ? last : index - 1
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = last
    } else {
      return
    }
    const target = SECTIONS[nextIndex]
    if (target === undefined) return
    event.preventDefault()
    chooseSection(target.id)
    tabsRef.current
      ?.querySelector<HTMLElement>(`[data-settings-section="${target.id}"]`)
      ?.focus()
  }

  function applyOverview(next: SettingsOverview): void {
    setOverview(next)
    setChatModel(next.activeModel)
  }

  const notify = (message: string): void => {
    showToast({ message })
  }

  /** 分区内容：每块各自读 `overview`，读到之前先给一行等待提示。 */
  function renderSection(): ReactNode {
    if (overview === null) {
      return <p className="empty-line">正在读取设置…</p>
    }
    switch (section) {
      case 'model':
        return <ModelSection overview={overview} onChange={applyOverview} notify={notify} />
      case 'reading':
        return (
          <ReadingDefaultsSection overview={overview} onChange={applyOverview} notify={notify} />
        )
      case 'appearance':
        return <AppearanceSection overview={overview} onChange={applyOverview} notify={notify} />
      case 'data':
        return <DataSection overview={overview} onChange={applyOverview} notify={notify} />
      case 'about':
        return <AboutSection overview={overview} />
    }
    // 新增分区却忘了给它内容时，这里编译报错。
    return section satisfies never
  }

  if (loadError !== null) {
    return (
      <div className="settings">
        <div className="settings-main">
          <div className="settings-inner stage-enter">
            <ErrorBlock
              message={loadError}
              onAction={() => setReloadToken((token) => token + 1)}
            />
          </div>
        </div>
      </div>
    )
  }

  if (overview === null) {
    return showLoading ? (
      <div className="settings">
        <div className="settings-main">
          <div className="settings-inner">
            <p className="empty-line" aria-busy="true">
              正在读取设置…
            </p>
          </div>
        </div>
      </div>
    ) : null
  }

  return (
    <div className="settings">
      <div className="settings-main">
        <div className="settings-inner stage-enter">
          <header className="settings-head">
            <div className="settings-head-title">
              <p className="settings-eyebrow">偏好与服务</p>
              <h1 className="page-title">设置</h1>
            </div>
            <div
              className="settings-tabs"
              role="tablist"
              aria-label="设置分区"
              ref={tabsRef}
              onKeyDown={onTabsKeyDown}
            >
              <SlidingIndicator
                axis="x"
                activeKey={section}
                containerRef={tabsRef}
                activeSelector='[role="tab"][aria-selected="true"]'
              />
              {SECTIONS.map((item) => (
                <button
                  key={item.id}
                  id={`settings-tab-${item.id}`}
                  type="button"
                  role="tab"
                  className="settings-tab"
                  data-settings-section={item.id}
                  aria-selected={section === item.id}
                  aria-controls="settings-tabpanel"
                  tabIndex={section === item.id ? 0 : -1}
                  onClick={() => chooseSection(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </header>

          <div
            id="settings-tabpanel"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${section}`}
          >
            <div key={section} className={sectionSwitchCount > 0 ? 'stage-enter' : undefined}>
              {renderSection()}
            </div>
          </div>

          <p className="settings-foot-note">设置随本机保存；密钥不进备份。</p>
        </div>
      </div>
    </div>
  )
}
