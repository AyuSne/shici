import { useCallback, useEffect, useRef, useState } from 'react'
import type { ImportReport } from '../../shared/library'
import { resolveTheme, type AppBootstrap } from '../../shared/types'
import { loadBootstrap, saveSidebarPreference, setTitleBarSurface } from './api'
import { setChatModel } from './chat/store'
import { GlobalNav } from './components/GlobalNav'
import { TitleBar } from './components/title-bar'
import { ToastHost } from './components/toast'
import { showToast } from './components/toast-store'
import { navCountsStore } from './nav-counts/instance'
import { ChatPage } from './pages/ChatPage'
import { EntriesPage } from './pages/EntriesPage'
import { HomePage } from './pages/HomePage'
import { LibraryPage } from './pages/LibraryPage'
import { PaperReadingPage } from './pages/PaperReadingPage'
import { ReadingPage } from './pages/ReadingPage'
import { WordsPage } from './reading/words-page'
import { GlobalSearch } from './search/global-search'
import { SettingsPage } from './pages/SettingsPage'
import { focusModeAfterRouteChange, titleBarSurfaceFor } from './shell/focus-mode'
import {
  effectiveCollapsed,
  initialShellState,
  reduceShellState,
  sidebarWidth,
  type ShellEvent,
  type ShellState
} from './shell/sidebar-state'
import { useViewportWidth } from './shell/use-viewport-width'
import { setThemePreference, useSystemPrefersDark, useThemePreference } from './theme'
import { useView } from './use-view'

/**
 * 应用外壳：融合标题栏 + 可折叠全局栏 + 页面 + 全局搜索 + 顶部 Toast。
 *
 * 六页共用同一套外壳：阅读页与「本篇选词」也留在左侧全局栏里，Ctrl+B 在任何页面都可用。
 * 侧栏宽度只有 0 / 58 / 222 三档，由 `sidebar-state` 的纯状态机决定：
 * - 专注模式 → 0（画布铺满、顶边与原生 titleBarOverlay 切画布色）；
 * - 用户偏好收起，或轻问抽屉在 < 1440px 视口下临时让位 → 58；
 * - 其余 → 222。
 * 让位是纯内存态，绝不写回 setting；只有用户显式切换才落库。
 */
export function App() {
  const view = useView()
  const themePreference = useThemePreference()
  const systemPrefersDark = useSystemPrefersDark()
  const viewportWidth = useViewportWidth()
  const openSearch = useCallback((query = '') => {
    setSearchQuery(query)
    setSearchOpen(true)
  }, [])
  const closeSearch = useCallback(() => setSearchOpen(false), [])
  const [bootstrap, setBootstrap] = useState<AppBootstrap | null>(null)
  const [corpusImport, setCorpusImport] = useState<ImportReport | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  // 搜索覆盖层只是叠在当前页面上方：开关它不写路由、不重挂载底页。
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [shell, setShell] = useState<ShellState>(() =>
    initialShellState({ userCollapsed: false, viewportWidth: window.innerWidth })
  )
  // 事件处理与键盘监听里要读当前外壳状态，不把监听器绑在每次 state 变化上。
  const shellRef = useRef(shell)
  // 点搜索结果是一次显式定位请求：即使地址与当前完全相同（同一条学习内容/同一句），
  // 也要让底页重新执行一次「打开并滚到目标」。它与 URL 状态分开，不写历史、不重挂载。
  const [focusRevision, setFocusRevision] = useState(0)
  const requestTargetFocus = useCallback(() => setFocusRevision((revision) => revision + 1), [])
  // 首次挂载时主进程已经是底盘色，不需要再发一次；只有专注模式切换才同步表面。
  const surfaceSynced = useRef(false)

  useEffect(() => {
    let active = true
    loadBootstrap().then(
      (value) => {
        if (!active) return
        setChatModel(value.chatModel)
        setThemePreference(value.theme)
        const hydrated = initialShellState({
          userCollapsed: value.sidebarCollapsed,
          viewportWidth: window.innerWidth
        })
        shellRef.current = hydrated
        setShell(hydrated)
        setCorpusImport(value.corpusImport)
        setBootstrap(value)
      },
      (error: unknown) => {
        if (active) setBootError(error instanceof Error ? error.message : String(error))
      }
    )
    return () => {
      active = false
    }
  }, [])

  // 跟随系统时，Windows 切深浅不用重启；浅色与深色则按选择固定。
  useEffect(() => {
    document.documentElement.dataset.theme = resolveTheme(
      themePreference,
      systemPrefersDark
    )
  }, [themePreference, systemPrefersDark])

  /**
   * 外壳状态的唯一入口：先按当前状态算出下一份，再同步给 React。
   * 只有「持久化偏好」变了才写 setting；让位、专注模式这些纯内存态一律不落库。
   */
  const applyShellEvent = useCallback((event: ShellEvent) => {
    const current = shellRef.current
    const next = reduceShellState(current, event)
    if (next === current) return
    shellRef.current = next
    setShell(next)
    if (next.userCollapsed !== current.userCollapsed) {
      saveSidebarPreference(next.userCollapsed).then(
        (result) => {
          if (!result.saved) {
            showToast({
              message: '侧栏偏好没有保存，下次启动会按上次保存的状态。',
              tone: 'error'
            })
          }
        },
        () => {
          showToast({
            message: '侧栏偏好没有保存，下次启动会按上次保存的状态。',
            tone: 'error'
          })
        }
      )
    }
  }, [])

  /** 切换侧栏：先在本地立即生效（不闪跳），再写 setting。专注模式里先退出专注并展开。 */
  const toggleSidebar = useCallback(() => {
    if (shellRef.current.focusMode) {
      applyShellEvent({ kind: 'set-focus', active: false })
      if (effectiveCollapsed(shellRef.current)) {
        applyShellEvent({ kind: 'toggle-sidebar' })
      }
      return
    }
    applyShellEvent({ kind: 'toggle-sidebar' })
  }, [applyShellEvent])

  // 视口宽度变化只影响让位判断，不碰用户偏好。
  useEffect(() => {
    applyShellEvent({ kind: 'set-viewport', width: viewportWidth })
  }, [applyShellEvent, viewportWidth])

  // 切到「本篇选词」或任何别的页面都退出专注模式；同篇正文内的定位变化不受影响。
  useEffect(() => {
    const active = focusModeAfterRouteChange(shellRef.current.focusMode, {
      route: view.route,
      readingWords: view.readingWords
    })
    applyShellEvent({ kind: 'set-focus', active })
  }, [applyShellEvent, view.route, view.readingWords])

  // 专注模式与原生覆盖标题栏同步：画布色 ↔ 底盘色，零落库。
  useEffect(() => {
    if (!surfaceSynced.current) {
      surfaceSynced.current = true
      return
    }
    void setTitleBarSurface(titleBarSurfaceFor(shell.focusMode))
  }, [shell.focusMode])

  /** 阅读轻问抽屉开关：抽屉打开且视口偏紧时让侧栏临时收成图标轨。 */
  const onReadingDrawerChange = useCallback(
    (open: boolean) => {
      applyShellEvent({ kind: 'set-drawer', open })
    },
    [applyShellEvent]
  )

  const toggleFocusMode = useCallback(() => {
    applyShellEvent({ kind: 'set-focus', active: !shellRef.current.focusMode })
  }, [applyShellEvent])

  // Ctrl/Cmd+B 折叠侧栏、Ctrl/Cmd+K 唤起搜索。输入法组合态与长按重复一律忽略；
  // 搜索覆盖层打开时不再去动底下的侧栏，Esc 的所有权仍归覆盖层与各页面。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        if (searchOpen) {
          document.querySelector<HTMLInputElement>('.global-search-input')?.focus()
        } else {
          openSearch()
        }
        return
      }
      if (key === 'b') {
        event.preventDefault()
        if (!searchOpen) toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openSearch, searchOpen, toggleSidebar])

  // 每次进入一个页面非阻塞重查一次计数。
  // store 自己在飞时只记一次补查：不轮询、不挡住导航；失败时保留已有数字。
  useEffect(() => {
    void navCountsStore.refresh()
  }, [view.route])

  if (bootError !== null) {
    return (
      <div className="boot boot-error" role="alert">
        <h1>启动失败</h1>
        <p>{bootError}</p>
        <button type="button" className="button" onClick={() => window.location.reload()}>
          再试一次
        </button>
      </div>
    )
  }

  if (!bootstrap) {
    return <div className="boot" aria-busy="true" />
  }

  const collapsed = effectiveCollapsed(shell)
  const reading = view.route === 'reading'
  const mainClass = reading
    ? 'main main-reading'
    : view.route === 'chat'
      ? 'main main-chat'
      : view.route === 'settings'
        ? 'main main-settings'
        : 'main'
  const appClass = [
    'app',
    collapsed ? 'is-sidebar-collapsed' : '',
    shell.focusMode ? 'is-focus-mode' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="app-shell">
      <TitleBar surface={titleBarSurfaceFor(shell.focusMode)} />

      <div
        className={appClass}
        data-focus-mode={shell.focusMode ? 'true' : 'false'}
        data-sidebar-width={sidebarWidth(shell)}
      >
        <GlobalNav
          route={view.route}
          collapsed={collapsed}
          hidden={shell.focusMode}
          onToggleCollapsed={toggleSidebar}
          onOpenSearch={() => openSearch()}
        />
        <div className="app-canvas">
          <main className={mainClass}>
            {view.route === 'home' ? (
              <HomePage />
            ) : reading ? (
              view.readingWords ? (
                <WordsPage
                  paperId={view.paperId}
                  articleId={view.articleId}
                  scope={view.readingWordsScope ?? 'article'}
                  entrySentenceId={view.entrySentenceId}
                  readingFrom={view.readingFrom}
                  fromPaperId={view.fromPaperId}
                  searchParagraphId={view.searchParagraphId}
                  searchSentenceOrdinal={view.searchSentenceOrdinal}
                  searchQuery={view.searchQuery}
                  onDrawerOpenChange={onReadingDrawerChange}
                />
              ) : view.paperId !== null ? (
                <PaperReadingPage
                  paperId={view.paperId}
                  paperUnitId={view.paperUnitId}
                  paperUnitStandalone={view.paperUnitStandalone}
                  focusPaperSourceId={view.entryPaperSourceId}
                  readingFrom={view.readingFrom}
                  focusRevision={focusRevision}
                  focusMode={shell.focusMode}
                  onToggleFocusMode={toggleFocusMode}
                  onDrawerOpenChange={onReadingDrawerChange}
                  onOpenSearch={openSearch}
                />
              ) : (
                <ReadingPage
                  articleId={view.articleId}
                  entrySentenceId={view.entrySentenceId}
                  reselect={view.reselect}
                  readingFrom={view.readingFrom}
                  fromPaperId={view.fromPaperId}
                  searchParagraphId={view.searchParagraphId}
                  searchSentenceOrdinal={view.searchSentenceOrdinal}
                  searchQuery={view.searchQuery}
                  focusRevision={focusRevision}
                  focusMode={shell.focusMode}
                  onToggleFocusMode={toggleFocusMode}
                  onDrawerOpenChange={onReadingDrawerChange}
                  onOpenSearch={openSearch}
                />
              )
            ) : view.route === 'entries' ? (
              <EntriesPage
                entryId={view.entryId}
                entrySentenceId={view.entrySentenceId}
                entryPaperSourceId={view.entryPaperSourceId}
                noteId={view.noteId}
                focusRevision={focusRevision}
              />
            ) : view.route === 'chat' ? (
              <ChatPage
                threadId={view.threadId}
                pinId={view.pinId}
                fromEntryId={view.fromEntryId}
              />
            ) : view.route === 'library' ? (
              <LibraryPage
                articleId={view.articleId}
                paperId={view.paperId}
                corpusImport={corpusImport ?? bootstrap.corpusImport}
                onReimport={setCorpusImport}
              />
            ) : (
              <SettingsPage />
            )}
          </main>
        </div>
      </div>

      <GlobalSearch
        open={searchOpen}
        initialQuery={searchQuery}
        onClose={closeSearch}
        onChooseResult={requestTargetFocus}
      />
      <ToastHost />
    </div>
  )
}
