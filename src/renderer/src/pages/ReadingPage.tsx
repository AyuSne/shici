import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import type { EntrySentence, ReadingCollectionMark } from '../../../shared/entries'
import type { DictionaryLookup } from '../../../shared/dictionary'
import type { PaperUnitPanelContext } from '../../../shared/paper'
import type { PaperCollectionMark, PaperTextTarget } from '../../../shared/entries'
import type {
  ReadingGlobalPreferences,
  ReadingPreferences,
  ReadingSettings,
  ReadingSettingsResult,
  ReadingView
} from '../../../shared/reading'
import { DEFAULT_READING_GLOBAL_PREFERENCES, DEFAULT_READING_PREFERENCES } from '../../../shared/reading'
import {
  collectPaperSelection,
  collectSelection,
  completeArticleReading,
  deleteEntryPaperSource,
  deleteEntrySentence,
  loadEntrySentenceTarget,
  loadPaperUnitPanel,
  loadWordEntryCard,
  openReadingView,
  reselectEntrySentence,
  restoreEntrySentence,
  saveReadingGlobalPreferences,
  saveReadingSettings
} from '../api'
import { lookupDictionaryOrUnavailable, type DictionaryLookupState } from '../dictionary/lookup'
import { phoneticText, posLabel, statusText } from '../dictionary/presentation'
import { ErrorBlock } from '../components/error-block'
import { failureText } from '../errors'
import { showToast, toastStore } from '../components/toast-store'
import { Icon } from '../components/icons'
import { SlideDrawer } from '../components/motion/SlideDrawer'
import { SymmetricOverlay } from '../components/motion/SymmetricOverlay'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { escapeLayerFor } from '../shell/focus-mode'
import { useLaterMark } from '../later/use-later-mark'
import { readingPointText } from '../library/format'
import {
  forgetLibraryArticle,
  navigate,
  replaceLocation,
  replaceRoute
} from '../navigate'
import { buildReadingBlocks } from '../reading/content'
import { searchUiOwns } from '../search/ownership'
import { readSearchSession } from '../search/session'
import {
  CollectedPanelView,
  EntryPanelView,
  type EntryPanel,
  type PanelState
} from '../reading/entry-panel'
import { ReadingParagraphView, type ReadingMarginNote } from '../reading/paragraph'
import { AskPanel } from '../reading/ask-panel'
import { QuestionsPanel } from '../reading/questions-panel'
import { paperTargetKey } from '../reading/paper-text'
import { ReadingDrawer } from '../reading/reading-drawer'
import { SourcePanel } from '../reading/source-panel'
import {
  sentenceFocusOf,
  type SourceFocus
} from '../reading/source-focus'
import { readingProgress } from '../reading/progress'
import { scrollTargetIntoReading } from '../reading/scroll'
import { readParagraphSelection, readReadingExcerpt, selectionOffsets, locateWordAt, selectParagraphRange, type ReadingSelection, type ReadingExcerpt } from '../reading/selection'
import { ReadingSettingsPanel } from '../reading/settings-panel'
import { useReadingDrawer, type AskRequest } from '../reading/use-reading-drawer'
import { useReadingPosition } from '../reading/use-reading-position'
import type { ReadingSource } from '../routes'

type ReadingPageProps = {
  articleId: string | null
  /** 从词条页跳过来时要定位的那条原句。 */
  entrySentenceId: string | null
  /** 定位的同时就把这条原句的范围换掉。 */
  reselect: boolean
  readingFrom: ReadingSource | null
  /** 从整卷进入单篇时携带的来源试卷 id，用于返回整卷。 */
  fromPaperId?: string | null
  /** 全局搜索命中的普通句：段落 id + 段内句序（0 起）；它与原句 id 是两回事。 */
  searchParagraphId: string | null
  searchSentenceOrdinal: number | null
  /** 产生这次正文定位的搜索词。 */
  searchQuery: string | null
  /** 显式点搜索结果的代次；同 hash 时也靠它重新滚回命中句/段。 */
  focusRevision: number
  /** 阅读专注模式：隐藏侧栏、顶边切画布色。 */
  focusMode: boolean
  /** 打开 / 退出专注模式。 */
  onToggleFocusMode: () => void
  /** 轻问抽屉开关：外壳据此决定要不要临时把侧栏收成图标轨。 */
  onDrawerOpenChange: (open: boolean) => void
  /** 阅读顶栏的搜索入口：与全局栏共用同一个覆盖层。 */
  onOpenSearch: (query?: string) => void
}

/** 本次圈下的表达：先画麦色底，收下后再补上词条 id，点它可以打开词条卡。 */
type ActiveSelection = ReadingSelection & {
  entryId: string | null
  entryMainForm: string
  /** 刚收下的这一处做一次落墨；不是收集反馈，重复收词不触发。 */
  ink?: boolean
}

/** 从词条页跳过来时的目标：把这一句滚到眼前、底色高亮，或就地换范围。 */
type FocusTarget = {
  entryId: string
  entryMainForm: string
  sentence: EntrySentence
  mode: 'highlight' | 'reselect'
}

/** 悬停一瞥：独立浮层的位置与词典结果，不参与正文布局。 */
type GlanceState = {
  mark: ReadingCollectionMark
  rect: DOMRect
  dictionary: DictionaryLookupState
}

/** 从点击目标找到已收集标记的词条 id；普通正文返回 null。 */
function entryIdOf(target: EventTarget | null): string | null {
  const mark = (target as Element | null)?.closest<HTMLElement>('[data-entry-id]')
  return mark?.dataset.entryId ?? null
}

/**
 * 阅读页：留在统一可折叠外壳里，620 列宽正文居中，长篇匹配在段首标原卷字母。
 * 字号行距、注释与弱高亮按篇记住；滚动时把最后读到的位置写回本机库。
 *
 * 圈选一个词或短语就完成选词：当场麦色高亮，落成词条下的一条原句；
 * 已收集的表达在重读时弱高亮，点一下打开词条卡，可从卡里删原句。
 * 顶部 2px 琥珀丝线跟着滚动推进；轻问抽屉打开时正文平滑让位，专注模式把侧栏整栏让出。
 */
export function ReadingPage({
  articleId,
  entrySentenceId,
  reselect,
  readingFrom,
  fromPaperId = null,
  searchParagraphId,
  searchSentenceOrdinal,
  searchQuery,
  focusRevision,
  focusMode,
  onToggleFocusMode,
  onDrawerOpenChange,
  onOpenSearch
}: ReadingPageProps) {
  const [view, setView] = useState<ReadingView | null>(null)
  const [knownWordCount, setKnownWordCount] = useState(0)
  const [settings, setSettings] = useState<ReadingSettings | null>(null)
  const [globals, setGlobals] = useState<ReadingGlobalPreferences>(
    DEFAULT_READING_GLOBAL_PREFERENCES
  )
  /** 全局偏好的最新一份；连点两个开关时以后一次的结果为准，不从旧渲染快照叠加。 */
  const globalsRef = useRef<ReadingGlobalPreferences>(DEFAULT_READING_GLOBAL_PREFERENCES)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [collected, setCollected] = useState<ReadingCollectionMark[]>([])
  const [activeSelection, setActiveSelection] = useState<ActiveSelection | null>(null)
  const [panel, setPanel] = useState<PanelState | null>(null)
  const [focus, setFocus] = useState<FocusTarget | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [collectError, setCollectError] = useState<string | null>(null)
  /** 本篇所属卷内单元的题面与原卷来源；不是卷内文章时为 null（只有轻问面板）。 */
  const [unitPanel, setUnitPanel] = useState<PaperUnitPanelContext | null>(null)
  /** 本篇所属单元卷面文字（题干与选项）的已收集标记；与整卷、词条页共用同一份出处。 */
  const [paperMarks, setPaperMarks] = useState<PaperCollectionMark[]>([])
  const [activePaperSelection, setActivePaperSelection] =
    useState<{
      targetKey: string
      entryId: string | null
      label: string
      start: number
      end: number
      ink?: boolean
    } | null>(null)
  /** 题目面板里当前写的那一题 / 那一项；切到原卷对照时优先落这里。 */
  const [activeQuestion, setActiveQuestion] = useState<SourceFocus | null>(null)
  /** 原卷对照当前要落到的目标。 */
  const [sourceFocus, setSourceFocus] = useState<SourceFocus | null>(null)
  /** 原卷对照第一次被打开后才挂载：不在别的面板后面预先解析整份 PDF。 */
  const [sourceVisited, setSourceVisited] = useState(false)
  /** 阅读页底部「读完并整理本篇选词」是唯一写完成时间的显式手势。 */
  const [completing, setCompleting] = useState(false)
  const [completeError, setCompleteError] = useState<string | null>(null)
  const [excerpt, setExcerpt] = useState<(ReadingExcerpt & { rect: DOMRect }) | null>(null)
  const [glance, setGlance] = useState<GlanceState | null>(null)
  const [revealedMaskIds, setRevealedMaskIds] = useState<ReadonlySet<string>>(new Set())
  /** 顶部 2px 琥珀丝线：0–1，跟着正文滚动推进。 */
  const [scrollProgress, setScrollProgress] = useState(0)
  /** 拾词后顶部计数滚轮跳一下；打开文章时读回的已收词不跳。 */
  const [countBumped, setCountBumped] = useState(false)
  const countBaseline = useRef<{ articleId: string | null; count: number }>({
    articleId: null,
    count: 0
  })
  const later = useLaterMark()

  const { scrollRef, position, writeError, retryWrite } = useReadingPosition(view)
  /** 本页的阅读对象身份：换文章就整份重置抽屉状态。 */
  const readingIdentity = view?.article.id ?? articleId ?? null
  const drawer = useReadingDrawer({
    identity: readingIdentity,
    askMain: view === null ? null : { kind: 'article', articleId: view.article.id },
    onOpenChange: onDrawerOpenChange
  })
  // 换文章：上一份的题目选中与原卷落点都不套用。
  useEffect(() => {
    setActiveQuestion(null)
    setSourceFocus(null)
    setSourceVisited(false)
  }, [readingIdentity])
  // 原卷对照第一次打开后才挂载面板。
  useEffect(() => {
    if (drawer.panel === 'source') setSourceVisited(true)
  }, [drawer.panel])
  /** 原卷题面与来源：按文章所属的卷内单元按需读取；生成文章没有这一段。 */
  const unitPanelRequest = useRef(0)
  const currentSentenceFocus = useMemo(
    () =>
      sentenceFocusOf(
        view?.paragraphs ?? [],
        position?.paragraphId ?? null,
        position === null ? null : position.sentenceOrdinal - 1
      ),
    [view, position]
  )
  const questionsAvailable =
    unitPanel !== null && (unitPanel.content?.questions.length ?? 0) > 0
  const sourceAvailable = unitPanel !== null
  const drawerTabs = useMemo(
    () => [
      ...(questionsAvailable ? [{ id: 'questions' as const, label: '题目' }] : []),
      { id: 'ask' as const, label: '轻问' },
      ...(sourceAvailable ? [{ id: 'source' as const, label: '原卷对照' }] : [])
    ],
    [questionsAvailable, sourceAvailable]
  )

  useEffect(() => {
    const paperId = view?.article.paperId ?? null
    const unitId = view?.article.unitId ?? null
    if (paperId === null || unitId === null) {
      setUnitPanel(null)
      return
    }
    const request = ++unitPanelRequest.current
    setUnitPanel(null)
    loadPaperUnitPanel(paperId, unitId).then(
      (panel) => {
        if (request === unitPanelRequest.current) {
          setUnitPanel(panel)
          setPaperMarks(panel?.collected ?? [])
        }
      },
      () => {
        if (request === unitPanelRequest.current) {
          setUnitPanel(null)
          setPaperMarks([])
        }
      }
    )
  }, [view?.article.paperId, view?.article.unitId])

  const settingsRequest = useRef(0)
  const globalsRequest = useRef(0)
  /** 保存失败时留住「本来想存的那一份」，重试存的还是它，不是回退后的旧值。 */
  const failedPreferences = useRef<ReadingPreferences | null>(null)
  const settingsPanelRef = useRef<HTMLElement>(null)
  const settingsButtonRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const collectRequest = useRef(0)
  const collecting = useRef(false)
  /** 换文章就递增；所有异步返回先对一次，旧文章的结果不能写到新文章界面上。 */
  const articleToken = useRef(0)
  /** 卸载后迟到的完成 / 删除结果连导航与提示都不做，数据库那笔写仍已完成。 */
  const mounted = useRef(true)
  /** 当前可撤销的那次收词；Toast 被替换或过期后 Ctrl+Z 不再动它。 */
  const undoRef = useRef<{
    toastId: number
    articleToken: number
    entryId: string
    entrySentenceId: string
  } | null>(null)
  /** 悬停 250ms 的计时器与词典请求代次；离开、开卡、换文章、卸载都要清。 */
  const glanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const glanceRequest = useRef(0)

  /** 收起悬停一瞥，并让在途的词典结果作废。 */
  function clearGlance(): void {
    if (glanceTimer.current !== null) {
      clearTimeout(glanceTimer.current)
      glanceTimer.current = null
    }
    glanceRequest.current += 1
    setGlance(null)
  }

  /**
   * 悬停到已收集词上先等 250ms：期间移开就什么都不发生。
   * 浮层位置当场从元素量一次，之后不再读写正文布局。
   */
  function glanceAfterHover(mark: ReadingCollectionMark, element: HTMLElement): void {
    if (glanceTimer.current !== null) {
      clearTimeout(glanceTimer.current)
    }
    const token = articleToken.current
    glanceTimer.current = setTimeout(() => {
      glanceTimer.current = null
      const request = glanceRequest.current + 1
      glanceRequest.current = request
      setGlance({
        mark,
        rect: element.getBoundingClientRect(),
        dictionary: { lookup: null, loading: true }
      })
      lookupDictionaryOrUnavailable(mark.surface).then((lookup) => {
        if (request !== glanceRequest.current || token !== articleToken.current) return
        setGlance((current) =>
          current !== null && current.mark.id === mark.id
            ? { ...current, dictionary: { lookup, loading: false } }
            : current
        )
      })
    }, 250)
  }

  useEffect(() => {
    return () => {
      mounted.current = false
      // 离开阅读页：在途的轻问打开请求立刻失去调用方，晚到的结果不能激活线程。
      if (glanceTimer.current !== null) {
        clearTimeout(glanceTimer.current)
        glanceTimer.current = null
      }
    }
  }, [])

  // 顶部丝线：按滚动容器实际尺寸算比例；一屏放得下时铺满。
  useEffect(() => {
    const container = scrollRef.current
    if (container === null) return
    let frame = 0
    const measure = (): void => {
      frame = 0
      setScrollProgress(
        readingProgress({
          scrollTop: container.scrollTop,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight
        })
      )
    }
    const onScroll = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(measure)
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    measure()
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [view, scrollRef])

  // 拾词后顶部计数滚轮跳一下。打开一篇时读回的已收词只是校准基线，
  // 不滚数字：只有这次真的新收下（或撤销后回退）才处理。
  useEffect(() => {
    const article = view?.article.id ?? null
    const baseline = countBaseline.current
    if (baseline.articleId !== article) {
      countBaseline.current = { articleId: article, count: collected.length }
      return
    }
    const previous = baseline.count
    countBaseline.current = { articleId: article, count: collected.length }
    if (collected.length <= previous) return
    setCountBumped(true)
    const timer = window.setTimeout(() => setCountBumped(false), 320)
    return () => window.clearTimeout(timer)
  }, [collected.length, view?.article.id])

  useEffect(() => {
    if (articleId === null) {
      setView(null)
      setLoadError(null)
      setFocus(null)
      return
    }

    let active = true
    articleToken.current += 1
    settingsRequest.current += 1
    globalsRequest.current += 1
    undoRef.current = null
    collecting.current = false
    clearGlance()
    setRevealedMaskIds(new Set())
    setView(null)
    setKnownWordCount(0)
    setLoadError(null)
    setSettingsError(null)
    setCollected([])
    setActiveSelection(null)
    setExcerpt(null)
    setPanel(null)
    setFocus(null)
    setHint(null)
    setCollectError(null)
    setCompleting(false)
    setCompleteError(null)
    openReadingView(articleId).then(
      (value) => {
        if (!active) return
        if (value === null) {
          // 文章可能刚在文章库里被删掉；清掉最近文章并回到文章库，不把阅读页停在死地址上。
          forgetLibraryArticle(articleId)
          replaceRoute('library')
          return
        }
        setView(value)
        setKnownWordCount(value.knownWordCount)
        setSettings(value.settings)
        globalsRef.current = value.globalPreferences
        setGlobals(value.globalPreferences)
        setCollected(value.collected)
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '这篇文章没有打开。'))
      }
    )

    if (entrySentenceId !== null) {
      loadEntrySentenceTarget(entrySentenceId).then(
        (target) => {
          if (!active) return
          if (target === null) {
            setHint('这条原句已经不在了。')
            return
          }
          setFocus({
            entryId: target.entry.id,
            entryMainForm: target.entry.mainForm,
            sentence: target.sentence,
            mode: reselect ? 'reselect' : 'highlight'
          })
        },
        (error: unknown) => {
          if (active) setHint(failureText(error, '这条原句没有读出来。'))
        }
      )
    }

    return () => {
      active = false
    }
  }, [articleId, entrySentenceId, reselect])

  // 从词条跳过来：把那一句滚到眼前。位置恢复了之后再做，免得被「上次读到」盖住。
  useEffect(() => {
    if (view === null || focus === null) return
    const container = scrollRef.current
    if (!container) return
    const target = Array.from(
      container.querySelectorAll<HTMLElement>('.reading-sentence')
    ).find(
      (element) =>
        element.dataset.paragraphId === focus.sentence.paragraphId &&
        element.dataset.sentenceOrdinal === String(focus.sentence.sentenceOrdinal)
    )
    if (!target) return
    scrollTargetIntoReading(container, target)
  }, [view, focus, scrollRef])

  // 全局搜索的正文定位：等正文渲染、上次读到的位置恢复之后再滚，
  // 保证搜索目标最后覆盖旧进度；同一篇再次搜索也会重新落到新的一句。
  useEffect(() => {
    if (view === null || searchParagraphId === null) return
    const container = scrollRef.current
    if (!container) return
    const sentences = Array.from(
      container.querySelectorAll<HTMLElement>('.reading-sentence')
    )
    const target =
      searchSentenceOrdinal === null
        ? Array.from(container.querySelectorAll<HTMLElement>('.reading-paragraph')).find(
            (element) => element.dataset.paragraphId === searchParagraphId
          )
        : sentences.find(
            (element) =>
              element.dataset.paragraphId === searchParagraphId &&
              element.dataset.sentenceOrdinal === String(searchSentenceOrdinal)
          )
    if (!target) return
    scrollTargetIntoReading(container, target)
  }, [view, searchParagraphId, searchSentenceOrdinal, scrollRef, focusRevision])

  /**
   * 回到「搜索结果」本身：按原来的查询重新打开覆盖层，并回到搜索前的那一页——
   * 不伪装标签，也不把用户丢到首页。常规阅读不再有返回文章库 / 首页的按钮，
   * 换页统一走左侧全局栏；这条只在定位回跳条上出现。
   */
  function backToSearchResults(): void {
    const session = readSearchSession()
    onOpenSearch(session?.query ?? '')
    if (session !== null) replaceLocation(session.originHash)
  }

  // Esc 严格按「浮层 / 下拉 → 阅读抽屉 → 退出专注模式」的层级消费。
  // 抽屉打开时 Esc 归抽屉自己（它管钉住弹层与选中胶囊）；层级用完就停在阅读页，
  // 不再把人踢回文章库或首页——离开阅读走左侧全局栏。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing) return
      // 还在打开轻问的途中：这一次打开作废，晚到的结果不再把抽屉打开。
      if (drawer.openingAsk && drawer.panel === null) {
        event.preventDefault()
        event.stopImmediatePropagation()
        drawer.close()
        return
      }
      const layer = escapeLayerFor({
        overlayOpen: excerpt !== null || settingsOpen || panel !== null,
        drawerOpen: drawer.panel !== null,
        focusMode
      })
      if (layer === 'overlay') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (excerpt !== null) {
          setExcerpt(null)
          window.getSelection()?.removeAllRanges()
          return
        }
        if (settingsOpen) {
          setSettingsOpen(false)
          return
        }
        if (panel !== null) {
          setPanel(null)
          setActiveSelection(null)
        }
        return
      }
      if (layer === 'focus-mode') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onToggleFocusMode()
      }
      // drawer：让抽屉自己的监听器收；none：停在阅读页。
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    excerpt,
    panel,
    settingsOpen,
    focusMode,
    onToggleFocusMode,
    drawer.panel,
    drawer.openingAsk,
    drawer.close
  ])

  /**
   * Ctrl/Cmd+Z 只撤销当前那条还活着的收词提示。输入框里不抢浏览器自身的撤销，
   * Toast 已被替换或过期时也是 no-op。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.altKey || event.shiftKey) return
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]') !== null) return
      const undo = undoRef.current
      const snapshot = toastStore.getSnapshot()
      if (undo === null || snapshot === null || snapshot.id !== undo.toastId) return
      if (snapshot.action === null) return
      event.preventDefault()
      void toastStore.runAction(undo.toastId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!settingsOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null
      if (target === null) return
      // 搜索覆盖层与它的入口都不归阅读页处理，别顺手收掉前面的选中态。
      if (searchUiOwns(target)) return
      if (settingsPanelRef.current?.contains(target)) return
      if (settingsButtonRef.current?.contains(target)) return
      setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [settingsOpen])

  // 点正文别处、栏位按钮或空白都收起词条卡与这次的选中态；点已收集的词、定位条或
  // 被定位的那一句不算，底色留着方便对照。
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null
      if (target === null) return
      if (searchUiOwns(target)) return
      if (target.closest('.reading-excerpt-toolbar')) return
      // 顶部 Toast 是全局操作条：点「撤销」不该顺手收掉正文选中、词条卡或摘录工具。
      if (target.closest('.toast') !== null) return
      clearGlance()
      setExcerpt(null)
      if (panelRef.current?.contains(target)) return
      if (target.closest('.reading-settings') !== null) return
      if (settingsButtonRef.current?.contains(target)) return
      if (target.closest('.reading-context') !== null) return
      if (target.closest('.reading-foot') !== null) return
      if (target.closest('.reading-sentence-focused') !== null) return
      if (entryIdOf(target) !== null) return
      setActiveSelection(null)
      setPanel(null)
      setHint(null)
      setCollectError(null)
      setFocus(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  // 阅读页的轻提示与失败都交给全局顶部 Toast：5 秒、同一套计时与动作形态。
  useEffect(() => {
    if (hint === null) return
    showToast({ message: hint })
    setHint(null)
  }, [hint])

  useEffect(() => {
    if (collectError === null) return
    showToast({ message: collectError, tone: 'error' })
    setCollectError(null)
  }, [collectError])

  const blocks = useMemo(() => {
    if (!view) return []
    // 弱高亮只决定「已收集」的样式；轻遮重读是独立开关，关掉弱高亮也不能
    // 连遮罩与首字母线索一起过滤掉。两个开关都关时才不渲染已收集标记。
    const showCollected = settings?.weakHighlight !== false || globals.lightMask
    return view.paragraphs.map((paragraph) => {
      const highlights = [
        ...(showCollected
          ? collected
              .filter((mark) => mark.paragraphId === paragraph.id)
              .map((mark) => ({
                entryId: mark.entryId,
                markId: mark.id,
                label: mark.entryMainForm,
                start: mark.start,
                end: mark.end,
                masked: globals.lightMask,
                maskRevealed: revealedMaskIds.has(mark.id)
              }))
          : []),
        ...(activeSelection === null || activeSelection.paragraphId !== paragraph.id
          ? []
          : [
              {
                entryId: activeSelection.entryId,
                label: activeSelection.entryMainForm,
                start: activeSelection.start,
                end: activeSelection.end,
                selected: true,
                ...(activeSelection.ink === true ? { ink: true } : {})
              }
            ])
      ]
      return {
        paragraph,
        blocks: buildReadingBlocks(paragraph, highlights)
      }
    })
  }, [view, collected, activeSelection, settings?.weakHighlight, globals.lightMask, revealedMaskIds])

  /**
   * 本段已拾词里带置顶学习内容的那几条。同一个词条在一段里出现多次只留一行；
   * 页边眉批顺序跟正文里的首次出现走。
   */
  const marginPinnedByParagraph = useMemo(() => {
    const notes = new Map<string, ReadingMarginNote[]>()
    const seen = new Map<string, Set<string>>()
    for (const mark of collected) {
      const pinned = mark.glance.pinnedNote
      if (pinned === null) continue
      const paragraphSeen = seen.get(mark.paragraphId) ?? new Set<string>()
      if (paragraphSeen.has(mark.entryId)) continue
      paragraphSeen.add(mark.entryId)
      seen.set(mark.paragraphId, paragraphSeen)
      const rows = notes.get(mark.paragraphId) ?? []
      rows.push({
        entryId: mark.entryId,
        mainForm: mark.entryMainForm,
        excerpt: pinned.excerpt
      })
      notes.set(mark.paragraphId, rows)
    }
    return notes
  }, [collected])

  function updatePreferences(patch: Partial<ReadingPreferences>): void {
    if (!view || !settings) return
    const previous = settings
    const preferences: ReadingPreferences = {
      fontSize: patch.fontSize ?? settings.fontSize,
      lineHeight: patch.lineHeight ?? settings.lineHeight,
      annotationsVisible: patch.annotationsVisible ?? settings.annotationsVisible,
      weakHighlight: patch.weakHighlight ?? settings.weakHighlight
    }
    setSettings({ ...preferences, source: 'article' })
    setSettingsError(null)
    failedPreferences.current = null
    persistPreferences(view.article.id, preferences, previous)
  }

  /** 保存失败后再存一次：重发上一次没写进去的那份值。 */
  function retryPreferences(): void {
    const preferences = failedPreferences.current
    if (!view || !settings || preferences === null) return
    setSettingsError(null)
    persistPreferences(view.article.id, preferences, settings)
  }

  function persistPreferences(
    articleId: string,
    preferences: ReadingPreferences,
    previous: ReadingSettings
  ): void {
    const request = settingsRequest.current + 1
    settingsRequest.current = request
    const token = articleToken.current
    saveReadingSettings({ articleId, preferences }).then(
      (result: ReadingSettingsResult | null) => {
        if (request !== settingsRequest.current || token !== articleToken.current) return
        if (result === null) {
          setSettings(previous)
          failedPreferences.current = preferences
          setSettingsError('这篇的阅读设置没有记住。')
          return
        }
        setSettings(result.settings)
        if (!result.saved) {
          failedPreferences.current = preferences
          setSettingsError('这次阅读设置没有写入本机资料库。')
        } else {
          failedPreferences.current = null
        }
      },
      (error: unknown) => {
        if (request === settingsRequest.current && token === articleToken.current) {
          setSettings(previous)
          failedPreferences.current = preferences
          setSettingsError(failureText(error, '这次阅读设置没有写入本机资料库。'))
        }
      }
    )
  }

  function updateGlobals(patch: Partial<ReadingGlobalPreferences>): void {
    const token = articleToken.current
    const previous = globalsRef.current
    const preferences = { ...globalsRef.current, ...patch }
    globalsRef.current = preferences
    setGlobals(preferences)
    const request = globalsRequest.current + 1
    globalsRequest.current = request
    saveReadingGlobalPreferences(preferences).then(
      (result) => {
        if (request !== globalsRequest.current || token !== articleToken.current) return
        if (!result.saved) {
          globalsRef.current = previous
          setGlobals(previous)
          setCollectError('这次阅读偏好没有写入本机资料库。')
          return
        }
        globalsRef.current = result.preferences
        setGlobals(result.preferences)
      },
      (error: unknown) => {
        if (request !== globalsRequest.current || token !== articleToken.current) return
        globalsRef.current = previous
        setGlobals(previous)
        setCollectError(failureText(error, '这次阅读偏好没有记住。'))
      }
    )
  }

  function updateEntryPanel(update: (panel: EntryPanel) => EntryPanel): void {
    setPanel((current) =>
      current !== null && current.kind === 'entry' ? update(current) : current
    )
  }

  /** 选词卡上的词典只认这一次圈下的词形，换词或关面板后到的结果直接丢掉。 */
  function updateCollectedDictionary(
    entryId: string,
    surface: string,
    dictionary: DictionaryLookup
  ): void {
    setPanel((current) =>
      current !== null &&
      current.kind === 'collected' &&
      current.entryId === entryId &&
      current.surface === surface
        ? { ...current, dictionary: { lookup: dictionary, loading: false } }
        : current
    )
  }

  function lookupCollectedWord(entryId: string, surface: string): void {
    lookupDictionaryOrUnavailable(surface).then((dictionary) =>
      updateCollectedDictionary(entryId, surface, dictionary)
    )
  }

  function openEntryCard(entryId: string, entrySentenceId: string | null): void {
    // 右侧同一时间只留一块：开词条卡就收回抽屉，避免两层浮层互相遮挡。
    drawer.close()
    clearGlance()
    setActiveSelection(null)
    setHint(null)
    setPanel({
      kind: 'entry',
      entryId,
      entrySentenceId,
      card: null,
      error: null,
      confirmingDelete: false,
      deleting: false,
      laterNotice: null
    })
    const token = articleToken.current
    loadWordEntryCard(entryId, view?.article.id).then(
      (card) => {
        if (!mounted.current || token !== articleToken.current) return
        updateEntryPanel((current) =>
          current.entryId === entryId
            ? { ...current, card, error: card === null ? '这个词条已经不在了。' : null }
            : current
        )
      },
      (error: unknown) => {
        if (!mounted.current || token !== articleToken.current) return
        updateEntryPanel((current) =>
          current.entryId === entryId
            ? { ...current, error: failureText(error, '这个词条没有读出来。') }
            : current
        )
      }
    )
  }

  /** 撤销删除后按库里的真实状态重读这张卡；只属于当前文章与当前挂载。 */
  function reloadEntryCard(entryId: string, articleId: string, token: number): void {
    loadWordEntryCard(entryId, articleId).then(
      (card) => {
        if (!mounted.current || token !== articleToken.current) return
        updateEntryPanel((current) =>
          current.kind === 'entry' && current.entryId === entryId
            ? { ...current, card, error: card === null ? '这个词条已经不在了。' : null }
            : current
        )
      },
      (error: unknown) => {
        if (!mounted.current || token !== articleToken.current) return
        updateEntryPanel((current) =>
          current.kind === 'entry' && current.entryId === entryId
            ? { ...current, error: failureText(error, '这个词条没有读出来。') }
            : current
        )
      }
    )
  }

  /**
   * 撤销刚收下的一条原句。只删这次新加的关联：词条若因此空了会一并清掉，
   * 之前就存在的同篇同句重复关联不在撤销范围内（duplicate 不弹撤销）。
   * 换文章后迟到的删除仍会落库，但不再改新文章的界面。
   */
  async function undoCollected(target: {
    articleToken: number
    entryId: string
    entrySentenceId: string
  }): Promise<void> {
    const result = await deleteEntrySentence(target.entrySentenceId)
    if (result.status === 'missing') {
      throw new Error('这条原句已经不在了。')
    }
    if (target.articleToken !== articleToken.current) {
      return
    }
    if (result.articleId === view?.article.id) {
      setCollected(result.marks)
      setKnownWordCount(result.knownWordCount)
    }
    setActiveSelection(null)
    setFocus((current) =>
      current !== null && current.sentence.id === target.entrySentenceId ? null : current
    )
    setPanel((current) =>
      current !== null && current.entryId === target.entryId ? null : current
    )
  }

  function collectCurrentSelection(): void {
    if (!view || collecting.current) return
    const token = articleToken.current
    const read = readParagraphSelection(view.paragraphs)
    setExcerpt(null)
    if (read === null) {
      const passage = readReadingExcerpt(view.paragraphs)
      if (passage && focus?.mode !== 'reselect') {
        setHint(null)
        setPanel(null)
        setActiveSelection(null)
        setExcerpt(passage)
        return
      }
      if ((window.getSelection()?.toString().trim().length ?? 0) > 0) {
        setHint('一次圈一个词或短语（同一句内）。')
      }
      return
    }

    const { paragraph, selection } = read

    if (focus !== null && focus.mode === 'reselect') {
      if (
        paragraph.id !== focus.sentence.paragraphId ||
        selection.sentenceOrdinal !== focus.sentence.sentenceOrdinal
      ) {
        setHint('重新圈定只在原句所在的这一句里换范围。')
        return
      }
      window.getSelection()?.removeAllRanges()
      collecting.current = true
      setHint(null)
      setCollectError(null)

      const request = collectRequest.current + 1
      collectRequest.current = request
      reselectEntrySentence({
        entrySentenceId: focus.sentence.id,
        start: selection.start,
        end: selection.end
      }).then(
        (result) => {
          if (request !== collectRequest.current || token !== articleToken.current) return
          collecting.current = false
          if (result.status === 'resaved') {
            setCollected(result.marks)
            setFocus({
              entryId: result.entry.id,
              entryMainForm: result.entry.mainForm,
              sentence: result.sentence,
              mode: 'highlight'
            })
            setHint(`已重新圈定为「${result.sentence.surface}」。`)
            return
          }
          if (result.status === 'missing') {
            setCollectError('这条原句已经不在了。')
            return
          }
          setCollectError(
            result.reason === 'empty'
              ? '圈中的内容不算一个词，再圈一次试试。'
              : '圈中的范围不在原句里，再圈一次试试。'
          )
        },
        (error: unknown) => {
          if (request !== collectRequest.current || token !== articleToken.current) return
          collecting.current = false
          setCollectError(`${failureText(error, '这次没有收进来')} 再圈一次试试。`)
        }
      )
      return
    }

    window.getSelection()?.removeAllRanges()
    setActivePaperSelection(null)
    collecting.current = true
    setHint(null)
    setCollectError(null)
    setPanel(null)
    setActiveSelection({
      ...selection,
      entryId: null,
      entryMainForm: selection.surface
    })

    const request = collectRequest.current + 1
    collectRequest.current = request
    collectSelection({
      articleId: view.article.id,
      paragraphId: paragraph.id,
      sentenceOrdinal: selection.sentenceOrdinal,
      start: selection.start,
      end: selection.end
    }).then(
      (result) => {
        if (request !== collectRequest.current || token !== articleToken.current) return
        collecting.current = false
        if (result.status === 'rejected') {
          setActiveSelection(null)
          setCollectError('这次没有收进来，再圈一次试试。')
          return
        }
        setCollected(result.marks)
        setKnownWordCount(result.knownWordCount)
        setActiveSelection((current) =>
          current !== null &&
          current.paragraphId === selection.paragraphId &&
          current.start === selection.start &&
          current.end === selection.end
            ? {
                ...current,
                entryId: result.entry.id,
                entryMainForm: result.entry.mainForm,
                ink: result.status === 'collected'
              }
            : current
        )
        if (result.status === 'collected') {
          const toast = showToast({
            message: `已拾下「${result.sentence.surface}」`,
            action: {
              label: '撤销',
              run: () =>
                undoCollected({
                  articleToken: token,
                  entryId: result.entry.id,
                  entrySentenceId: result.sentence.id
                }),
              failureMessage: '撤销没有完成，再试一次。'
            }
          })
          undoRef.current =
            toast === null
              ? null
              : {
                  toastId: toast.id,
                  articleToken: token,
                  entryId: result.entry.id,
                  entrySentenceId: result.sentence.id
                }
        } else {
          // 重复收词没有可撤销的新关联；换掉上一条撤销提示，免得 Ctrl+Z 误删旧原句。
          undoRef.current = null
          showToast({ message: '这条原句已经收过' })
        }
        if (!globals.silentCollection) {
          setPanel({
            kind: 'collected',
            entryId: result.entry.id,
            entryMainForm: result.entry.mainForm,
            surface: result.sentence.surface,
            sentenceText: result.sentence.sentenceText,
            sentenceCount: result.entry.sentenceCount,
            paperCount: result.entry.paperCount,
            articleCount: result.entry.articleCount,
            duplicate: result.status === 'duplicate',
            dictionary: { lookup: null, loading: true },
            glance: result.glance
          })
          lookupCollectedWord(result.entry.id, result.sentence.surface)
        }
      },
      (error: unknown) => {
        if (request !== collectRequest.current || token !== articleToken.current) return
        collecting.current = false
        setActiveSelection(null)
        undoRef.current = null
        setCollectError(failureText(error, '这次没有收进来，再圈一次试试。'))
      }
    )
  }

  /**
   * 题目抽屉里收下一段卷面文字：与正文、整卷共用同一份词条与出处，
   * 同一处重复圈只返回已有记录。
   */
  function collectPaperTarget(
    target: PaperTextTarget,
    range: { start: number; end: number }
  ): void {
    const context = unitPanel
    if (context === null || view === null) return
    const token = articleToken.current
    const paperId = context.paper.id
    const unitId = context.unit.unitId
    const targetKey = paperTargetKey(target)
    const request = collectRequest.current + 1
    collectRequest.current = request

    setActivePaperSelection({
      targetKey,
      entryId: null,
      label: '',
      start: range.start,
      end: range.end
    })

    collectPaperSelection({
      paperId,
      unitId,
      target,
      start: range.start,
      end: range.end
    }).then(
      (result) => {
        if (request !== collectRequest.current || token !== articleToken.current) return
        if (result.status === 'rejected') {
          setActivePaperSelection(null)
          showToast({
            message:
              result.reason === 'empty'
                ? '圈中的内容不算一个词，再圈一次试试。'
                : result.reason === 'target'
                  ? '这一段卷面已经不在当前版本里。'
                  : '这段选区没有收下来，再圈一次试试。',
            tone: 'error'
          })
          return
        }
        setPaperMarks(result.paperMarks)
        setActivePaperSelection({
          targetKey,
          entryId: result.entry.id,
          label: result.entry.mainForm,
          start: range.start,
          end: range.end,
          ink: result.status === 'collected'
        })
        setPanel({
          kind: 'collected',
          entryId: result.entry.id,
          entryMainForm: result.entry.mainForm,
          surface: result.paper.surface,
          sentenceText: result.paper.text,
          sentenceCount: result.entry.sentenceCount,
          paperCount: result.entry.paperCount,
          articleCount: result.entry.articleCount,
          duplicate: result.status === 'duplicate',
          glance: result.glance,
          dictionary: { lookup: null, loading: true }
        })
        lookupDictionaryOrUnavailable(result.paper.surface).then((lookup) => {
          if (request !== collectRequest.current || token !== articleToken.current) return
          setPanel((current) =>
            current !== null &&
            current.kind === 'collected' &&
            current.entryId === result.entry.id
              ? { ...current, dictionary: { lookup, loading: false } }
              : current
          )
        })

        if (result.status === 'collected') {
          showToast({
            message: `已拾下「${result.paper.surface}」`,
            action: {
              label: '撤销',
              run: async () => {
                const deleted = await deleteEntryPaperSource(result.paper.id)
                if (deleted.status === 'missing') {
                  throw new Error('撤销没有完成。')
                }
                if (token !== articleToken.current) return
                setPaperMarks(deleted.paperMarks)
                setActivePaperSelection(null)
                if (deleted.entryDeleted) setPanel(null)
              },
              failureMessage: '撤销没有完成，再试一次。'
            }
          })
        } else {
          showToast({ message: '这条出处已经收过' })
        }
      },
      (error: unknown) => {
        if (request !== collectRequest.current || token !== articleToken.current) return
        setActivePaperSelection(null)
        showToast({ message: failureText(error, '选词没有保存成功。'), tone: 'error' })
      }
    )
  }

  function removeSentence(entrySentenceId: string): void {
    const token = articleToken.current
    const articleAtDelete = view?.article.id ?? null
    if (articleAtDelete === null) return
    updateEntryPanel((current) => ({
      ...current,
      deleting: true,
      error: null,
      confirmingDelete: false
    }))
    deleteEntrySentence(entrySentenceId).then(
      (result) => {
        // 换文章 / 离开阅读页后，数据库那笔删除已经完成，但不再改新文章的界面或提示。
        if (!mounted.current || token !== articleToken.current) return
        if (result.status === 'missing') {
          updateEntryPanel((current) => ({
            ...current,
            deleting: false,
            error: '这条原句已经不在了。'
          }))
          return
        }
        const panelEntryId = panel?.kind === 'entry' ? panel.entryId : null

        if (result.articleId === view?.article.id) {
          setCollected(result.marks)
          setKnownWordCount(result.knownWordCount)
        }
        const entry = result.entry
        if (result.entryDeleted || entry === null) {
          setPanel(null)
          setActiveSelection(null)
          setHint('原句与这个词条已删除。')
          return
        }
        updateEntryPanel((current) =>
          current.card === null
            ? {
                ...current,
                entryId: entry.id,
                entrySentenceId:
                  current.entrySentenceId === entrySentenceId ? null : current.entrySentenceId,
                deleting: false,
                error: null,
                confirmingDelete: false
              }
            : {
                ...current,
                entryId: entry.id,
                entrySentenceId:
                  current.entrySentenceId === entrySentenceId ? null : current.entrySentenceId,
                deleting: false,
                error: null,
                confirmingDelete: false,
                card: {
                  ...current.card,
                  entry,
                  sentences: current.card.sentences.filter(
                    (sentence) => sentence.id !== entrySentenceId
                  )
                }
              }
        )

        const snapshot = result.snapshot
        if (snapshot === undefined) return
        showToast({
          message: '原句已删除。',
          action: {
            label: '撤销',
            run: async () => {
              const restored = await restoreEntrySentence(snapshot)
              if (restored.status !== 'restored') {
                throw new Error('restore rejected')
              }
              // 撤销可以晚于离开/换文章：数据库照原样恢复，但界面只在自己的生命周期里更新。
              if (!mounted.current || token !== articleToken.current) return
              if (restored.articleId === articleAtDelete) {
                setCollected(restored.marks)
                setKnownWordCount(restored.knownWordCount)
              }
              if (panelEntryId !== null) {
                reloadEntryCard(panelEntryId, articleAtDelete, token)
              }
            },
            failureMessage: '撤销没有完成，原句可能已被改动，再试一次。'
          }
        })
      },
      (error: unknown) => {
        if (!mounted.current || token !== articleToken.current) return
        updateEntryPanel((current) => ({
          ...current,
          deleting: false,
          error: failureText(error, '这条原句没有删掉，再试一次。')
        }))
      }
    )
  }

  function requestDeleteSentence(entrySentenceId: string): void {
    if (panel === null || panel.kind !== 'entry' || panel.card === null) return
    if (panel.card.entry.sentenceCount <= 1) {
      updateEntryPanel((current) => ({ ...current, confirmingDelete: true }))
      return
    }
    removeSentence(entrySentenceId)
  }

  /** 阅读词条卡上的「稍后看」：只写独立标记，卡片与首页共享同一份持久状态。 */
  function togglePanelLater(): void {
    if (panel === null || panel.kind !== 'entry' || panel.card === null) return
    const entry = panel.card.entry
    const next = entry.laterMarkedAt === null
    void later.setLater(
      { entryId: entry.id, mainForm: entry.mainForm, later: next },
      {
        failureMessage: '稍后看没有改成功，再试一次。',
        onSettled: ({ entryId, markedAt, notice }) => {
          updateEntryPanel((current) => {
            if (current.entryId !== entryId || current.card === null) return current
            return {
              ...current,
              laterNotice: notice,
              card: {
                ...current.card,
                entry: { ...current.card.entry, laterMarkedAt: markedAt }
              }
            }
          })
        },
        onMissing: (entryId) => {
          updateEntryPanel((current) =>
            current.entryId === entryId
              ? { ...current, error: '这个词条已经不在了。' }
              : current
          )
        },
        onError: ({ entryId, message }) => {
          updateEntryPanel((current) =>
            current.entryId === entryId ? { ...current, error: message } : current
          )
        }
      }
    )
  }

  function confirmDeleteLast(): void {
    if (panel === null || panel.kind !== 'entry' || panel.card === null) return
    const last = panel.card.sentences[0]
    if (last) removeSentence(last.id)
  }

  function closePanel(): void {
    setPanel(null)
    setActiveSelection(null)
    setActivePaperSelection(null)
  }

  /**
   * 顶栏「查看本篇已拾词」只是查看：不写完成时间、不改阅读位置与设置。
   * 子视图与正文共用同一篇的文章地址（`#/reading/<id>/words`），刷新或直接打开
   * 都能回到这里；`wordsFrom=reader` 让子视图的返回目标明确指向阅读页，同时把
   * 阅读页自己的来源原样带回去。
   */
  function openArticleWords(forArticleId: string | null = view?.article.id ?? null): void {
    if (forArticleId === null) return
    setCompleteError(null)
    navigate('reading', {
      articleId: forArticleId,
      words: true,
      entrySentenceId,
      searchParagraphId,
      searchSentenceOrdinal,
      searchQuery,
      readingFrom,
      wordsFrom: 'reader'
    })
  }

  /**
   * 底部「读完并整理本篇选词」：先发显式完成命令，成功后才进子视图。
   * 失败就留在阅读页、把原因摆出来并可再试，不拿乐观的 100% 冒充已读完。
   * 回调只属于发起它的那一篇与那一次挂载；离开、换文章后迟到的结果不导航。
   */
  function finishAndOpenArticleWords(): void {
    if (!view || completing) return
    const articleId = view.article.id
    const token = articleToken.current
    setCompleting(true)
    setCompleteError(null)
    completeArticleReading(articleId).then(
      (result) => {
        if (!mounted.current || token !== articleToken.current) return
        setCompleting(false)
        if (result.status === 'missing') {
          setCompleteError('这篇文章已经不在库里了。')
          return
        }
        openArticleWords(articleId)
      },
      (failure: unknown) => {
        if (!mounted.current || token !== articleToken.current) return
        setCompleting(false)
        setCompleteError(failureText(failure, '没有把这篇标记成已读完，再试一次。'))
      }
    )
  }

  /**
   * 就地打开轻问：复用同一份对话 store 与打开语义，只是不跳去对话页。
   * 抽屉和词条卡、摘录工具条是同一块右侧空间，打开抽屉就收起它们。
   */
  function openAsk(request?: AskRequest): void {
    setCollectError(null)
    clearGlance()
    setPanel(null)
    setActiveSelection(null)
    setExcerpt(null)
    setSettingsOpen(false)
    drawer.openAsk(request)
  }

  /** 顶栏的题目入口：抽屉打开时按当前面板切换，不做第二次读取。 */
  function openQuestions(): void {
    clearGlance()
    setPanel(null)
    setExcerpt(null)
    setSettingsOpen(false)
    drawer.select('questions')
  }

  /** 顶栏的原卷对照入口：默认落到正在读的那一句，没有位置时退回本单元。 */
  function openSource(focus?: SourceFocus | null): void {
    clearGlance()
    setPanel(null)
    setExcerpt(null)
    setSettingsOpen(false)
    setSourceFocus(focus ?? currentSentenceFocus)
    drawer.select('source')
  }

  function sentenceIdOf(target: EventTarget | null, entryId: string): string | null {
    const sentence = (target as Element | null)?.closest<HTMLElement>('.reading-sentence')
    if (!sentence) return null
    return (
      collected.find(
        (mark) =>
          mark.entryId === entryId &&
          mark.paragraphId === sentence.dataset.paragraphId &&
          String(mark.sentenceOrdinal) === sentence.dataset.sentenceOrdinal
      )?.id ?? null
    )
  }

  const handleBodyClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    // 轻遮重读：第一次轻点只揭开词形，再点才打开词条卡。
    if (globals.lightMask) {
      const maskElement = (event.target as Element | null)?.closest<HTMLElement>('[data-mark-id]')
      const maskId = maskElement?.dataset.markId
      if (maskElement !== null && maskElement !== undefined && maskId !== undefined) {
        if (!revealedMaskIds.has(maskId)) {
          setRevealedMaskIds((current) => new Set(current).add(maskId))
          return
        }
      }
    }
    const entryId = entryIdOf(event.target)
    if (entryId !== null) openEntryCard(entryId, sentenceIdOf(event.target, entryId))
  }

  const handleBodyMouseOver = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const element = (event.target as Element | null)?.closest<HTMLElement>('[data-mark-id]')
    const markId = element?.dataset.markId
    if (element === null || element === undefined || markId === undefined) return
    if (glance?.mark.id === markId) return
    const mark = collected.find((candidate) => candidate.id === markId)
    if (mark === undefined) return
    glanceAfterHover(mark, element)
  }

  const handleBodyMouseOut = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const from = (event.target as Element | null)?.closest<HTMLElement>('[data-mark-id]')
    if (from === null || from === undefined) return
    const to = event.relatedTarget as Element | null
    if (to !== null && (from === to || from.contains(to))) return
    clearGlance()
  }

  /**
   * 双击英文词直接收词。落点先吸附成完整词形；已经是收集过的词就交给单击打开词条卡，
   * 不再产生 duplicate 的选词结果。双击的第二下 mouseup 不重复走拖选流程。
   */
  const handleBodyDoubleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (view === null || collecting.current) return
    const paragraphElement = (event.target as Element | null)?.closest<HTMLElement>(
      '.reading-paragraph'
    )
    if (!paragraphElement) return
    const paragraph = view.paragraphs.find(
      (candidate) => candidate.id === paragraphElement.dataset.paragraphId
    )
    if (!paragraph) return
    const offsets = selectionOffsets(paragraphElement)
    if (offsets === null) return
    const word = locateWordAt(paragraph, offsets.start)
    if (word === null) return
    if (
      focus?.mode !== 'reselect' &&
      collected.some(
        (mark) =>
          mark.paragraphId === word.paragraphId &&
          mark.start < word.end &&
          mark.end > word.start
      )
    ) {
      return
    }
    if (!selectParagraphRange(paragraphElement, word.start, word.end)) return
    collectCurrentSelection()
  }

  const handleBodyKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const entryId = entryIdOf(event.target)
    if (entryId === null) return
    event.preventDefault()
    openEntryCard(entryId, sentenceIdOf(event.target, entryId))
  }

  const hasLetters = view?.article.kind === 'long_match'
  const showAnnotationRows =
    globals.marginNoteMode === 'all' && settings?.annotationsVisible !== false
  const marginColumnVisible =
    view !== null &&
    globals.marginNoteMode !== 'hidden' &&
    view.paragraphs.some(
      (paragraph) =>
        (showAnnotationRows && paragraph.annotations.length > 0) ||
        (marginPinnedByParagraph.get(paragraph.id)?.length ?? 0) > 0
    )
  const bodyClassName = [
    'reading-body',
    hasLetters ? 'reading-body-letters' : '',
    marginColumnVisible ? 'reading-body-with-notes' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const [renderedPanel, setRenderedPanel] = useState<PanelState | null>(null)
  const [renderedGlance, setRenderedGlance] = useState<GlanceState | null>(null)
  const [renderedExcerpt, setRenderedExcerpt] = useState<(ReadingExcerpt & { rect: DOMRect }) | null>(null)

  useEffect(() => {
    if (panel !== null) setRenderedPanel(panel)
  }, [panel])

  useEffect(() => {
    if (glance !== null) setRenderedGlance(glance)
  }, [glance])

  useEffect(() => {
    if (excerpt !== null) setRenderedExcerpt(excerpt)
  }, [excerpt])

  const activePanel = panel ?? renderedPanel
  const activeGlance = glance ?? renderedGlance
  const activeExcerpt = excerpt ?? renderedExcerpt

  const glanceLookup = activeGlance?.dictionary.lookup ?? null
  const glancePhonetic =
    glanceLookup?.status === 'found' ? phoneticText(glanceLookup.entry.phonetic) : ''
  const glanceBody =
    activeGlance === null
      ? ''
      : activeGlance.mark.glance.pinnedNote !== null
        ? activeGlance.mark.glance.pinnedNote.excerpt
        : activeGlance.dictionary.loading || glanceLookup === null
          ? '正在查词典…'
          : glanceLookup.status !== 'found'
            ? statusText(glanceLookup)
            : glanceLookup.entry.senses.length === 0
              ? '词典里没有释义。'
              : `${posLabel(glanceLookup.entry.senses[0]!.pos)} ${
                  glanceLookup.entry.senses[0]!.text
                }`.trim()

  const ready = articleId === null || loadError !== null || view !== null
  const showLoading = useDelayedLoading(!ready)

  if (!ready) {
    return showLoading ? (
      <div className="reading" data-reading-page="true">
        <div className="reading-empty" aria-busy="true">
          <p className="reading-empty-line">正在打开文章…</p>
        </div>
      </div>
    ) : null
  }

  return (
    <div
      key={view?.article.id ?? (articleId === null ? 'empty' : 'error')}
      className="reading"
      data-annotations={settings?.annotationsVisible === false ? 'hidden' : 'visible'}
      data-reading-page="true"
      data-margin-notes={marginColumnVisible ? 'true' : 'false'}
      data-panel={panel === null ? 'false' : 'true'}
      data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
      data-focus-mode={focusMode ? 'true' : 'false'}
      style={
        {
          '--reading-font-size': `${settings?.fontSize ?? DEFAULT_READING_PREFERENCES.fontSize}px`,
          '--reading-line-height':
            settings?.lineHeight ?? DEFAULT_READING_PREFERENCES.lineHeight,
          '--reading-grid-width': `${hasLetters ? 852 : 820}px`
        } as CSSProperties
      }
    >
      {/* 顶部 2px 琥珀丝线：跟着正文滚动推进，不占布局、不挡点击。 */}
      <div className="reading-progress" aria-hidden="true" data-reading-progress="true">
        <div
          className="reading-progress-fill"
          style={{ transform: `scaleX(${scrollProgress})` }}
        />
      </div>

      <header className="reading-bar stage-enter">
        <div className="reading-bar-text">
          <h1 className="reading-bar-title">{view?.article.title ?? '阅读'}</h1>
          {view === null ? null : (
            <p className="reading-bar-line">
              <span className="reading-bar-meta">本篇含 {knownWordCount} 个曾收词</span>
              <span className="reading-bar-separator" aria-hidden="true">
                ·
              </span>
              <span className="reading-bar-count">
                本篇已拾{' '}
                <span className={countBumped ? 'roll-num is-bumping' : 'roll-num'}>
                  <span className="roll-num-inner">{collected.length}</span>
                </span>{' '}
                词
              </span>
            </p>
          )}
        </div>
        <div className="reading-bar-actions">
          {view && settings ? (
            <>
              <button
                type="button"
                className="reading-tool reading-words-preview"
                aria-label="查看本篇已拾词"
                onClick={() => openArticleWords()}
              >
                <Icon name="book" size={14} />
                <span className="reading-tool-label">查看本篇已拾词</span>
              </button>
              {questionsAvailable ? (
                <button
                  type="button"
                  className="reading-tool"
                  aria-label="本篇题目"
                  aria-pressed={drawer.panel === 'questions'}
                  onClick={() =>
                    drawer.panel === 'questions' ? drawer.close() : openQuestions()
                  }
                >
                  <Icon name="book" size={14} />
                  <span className="reading-tool-label">本篇题目</span>
                </button>
              ) : null}
              <button
                type="button"
                className="reading-tool"
                aria-label="问模型"
                disabled={drawer.openingAsk}
                aria-pressed={drawer.panel === 'ask'}
                onClick={() => (drawer.panel === 'ask' ? drawer.close() : openAsk())}
              >
                <Icon name="chat" size={14} />
                <span className="reading-tool-label">问模型</span>
              </button>
              {sourceAvailable ? (
                <button
                  type="button"
                  className="reading-tool"
                  aria-label="原卷对照"
                  aria-pressed={drawer.panel === 'source'}
                  onClick={() =>
                    drawer.panel === 'source' ? drawer.close() : openSource()
                  }
                >
                  <Icon name="eye" size={14} />
                  <span className="reading-tool-label">原卷对照</span>
                </button>
              ) : null}
              <button
                type="button"
                className="reading-tool"
                aria-pressed={settings.annotationsVisible}
                aria-label={settings.annotationsVisible ? '隐藏原文注释' : '显示原文注释'}
                onClick={() =>
                  updatePreferences({ annotationsVisible: !settings.annotationsVisible })
                }
              >
                <Icon name="eye" size={14} />
                <span className="reading-tool-label">原卷注释</span>
              </button>
              <button
                type="button"
                className="reading-tool"
                aria-label="轻遮重读"
                aria-pressed={globals.lightMask}
                onClick={() => updateGlobals({ lightMask: !globals.lightMask })}
              >
                <Icon name="eye" size={14} />
                <span className="reading-tool-label">轻遮重读</span>
              </button>
              <div className="reading-settings-anchor" ref={settingsButtonRef}>
                <button
                  type="button"
                  className="reading-tool"
                  aria-label="排版"
                  aria-expanded={settingsOpen}
                  aria-haspopup="true"
                  onClick={() => setSettingsOpen((open) => !open)}
                >
                  <Icon name="type" size={14} />
                  <span className="reading-tool-label">排版</span>
                </button>
                <ReadingSettingsPanel
                  open={settingsOpen}
                  settings={settings}
                  globals={globals}
                  error={settingsError}
                  onChange={updatePreferences}
                  onGlobalsChange={updateGlobals}
                  onRetry={retryPreferences}
                  panelRef={settingsPanelRef}
                />
              </div>
              <button
                type="button"
                className="reading-tool reading-focus-toggle"
                aria-label={focusMode ? '退出专注' : '专注'}
                aria-pressed={focusMode}
                title={focusMode ? '退出专注模式 (Esc)' : '隐藏侧栏、专注读这一篇'}
                onClick={onToggleFocusMode}
              >
                <Icon name="focus" size={14} />
                <span className="reading-tool-label">{focusMode ? '退出专注' : '专注'}</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      {focus !== null ? (
        <div className="reading-context" role="status">
          <p className="reading-context-text">
            {focus.mode === 'reselect'
              ? `重新圈定「${focus.entryMainForm}」· 在这一句里圈出正确范围`
              : `来自词条 ${focus.entryMainForm}`}
          </p>
          <div className="reading-context-actions">
            {focus.mode === 'reselect' ? (
              <button
                type="button"
                className="reading-tool"
                onClick={() => setFocus({ ...focus, mode: 'highlight' })}
              >
                取消重新圈定
              </button>
            ) : null}
            <button
              type="button"
              className="reading-tool"
              onClick={() =>
                navigate('entries', {
                  entryId: focus.entryId,
                  entrySentenceId: focus.sentence.id
                })
              }
            >
              回词条
            </button>
          </div>
        </div>
      ) : readingFrom === 'paper' && fromPaperId !== null ? (
        <div className="reading-context" role="status">
          <p className="reading-context-text">来自整卷连读</p>
          <div className="reading-context-actions">
            <button
              type="button"
              className="reading-tool"
              onClick={() => navigate('reading', { paperId: fromPaperId })}
            >
              返回整卷
            </button>
          </div>
        </div>
      ) : searchParagraphId === null && readingFrom !== 'search' ? null : (
        <div className="reading-context" role="status">
          <p className="reading-context-text">
            {searchParagraphId === null
              ? '来自全局搜索'
              : searchQuery === null
                ? '来自全局搜索 · 命中正文这一段'
                : `来自搜索「${searchQuery}」· 命中正文这一段`}
          </p>
          <div className="reading-context-actions">
            <button type="button" className="reading-tool" onClick={backToSearchResults}>
              回搜索结果
            </button>
          </div>
        </div>
      )}

      {articleId === null ? (
        <div className="reading-empty stage-enter">
          <p className="eyebrow">还没有打开文章</p>
          <h2 className="reading-empty-title">先挑一篇</h2>
          <p className="reading-empty-line">文章按场次收在文章库里，打开就能接着上次读。</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => navigate('library')}
          >
            从文章库挑一篇
          </button>
        </div>
      ) : loadError !== null ? (
        <div className="reading-empty stage-enter" role="alert">
          <p className="eyebrow">打不开这篇</p>
          <h2 className="reading-empty-title">{loadError}</h2>
          <button
            type="button"
            className="button button-primary"
            onClick={() => navigate('library')}
          >
            从文章库挑一篇
          </button>
        </div>
      ) : view === null ? (
        <div className="reading-empty" aria-busy="true">
          <p className="reading-empty-line">正在打开文章…</p>
        </div>
      ) : (
        <div
          className="reading-stage"
          data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
        >
          <div className="reading-scroll" ref={scrollRef} onScroll={clearGlance}>
            <div className="reading-sheet stage-enter">
              {writeError === null ? null : (
                <ErrorBlock
                  className="reading-write-error"
                  message={writeError}
                  actionLabel="重试保存"
                  onAction={retryWrite}
                />
              )}
              {completeError === null ? null : (
                <ErrorBlock
                  className="reading-write-error"
                  message={completeError}
                  actionLabel="再试一次"
                  onAction={finishAndOpenArticleWords}
                />
              )}
              <div
                className={bodyClassName}
                onMouseUp={(event) => {
                  // 双击的第二下由 onDoubleClick 统一处理，避免 duplicate 选词卡盖住词条卡。
                  if (event.detail < 2) collectCurrentSelection()
                }}
                onDoubleClick={handleBodyDoubleClick}
                onMouseOver={handleBodyMouseOver}
                onMouseOut={handleBodyMouseOut}
                onKeyUp={(event) => {
                  if (event.shiftKey || event.key === 'Shift') collectCurrentSelection()
                }}
                onClick={handleBodyClick}
                onKeyDown={handleBodyKeyDown}
              >
                {blocks.map(({ paragraph, blocks: paragraphBlocks }) => (
                  <ReadingParagraphView
                    key={paragraph.id}
                    paragraph={paragraph}
                    blocks={paragraphBlocks}
                    focusedSentenceOrdinal={
                      focus !== null && focus.sentence.paragraphId === paragraph.id
                        ? focus.sentence.sentenceOrdinal
                        : searchParagraphId === paragraph.id
                          ? searchSentenceOrdinal
                          : null
                    }
                    focusedParagraph={
                      searchParagraphId === paragraph.id && searchSentenceOrdinal === null
                    }
                    showAnnotationRows={showAnnotationRows}
                    marginNotes={
                      globals.marginNoteMode === 'hidden'
                        ? []
                        : (marginPinnedByParagraph.get(paragraph.id) ?? [])
                    }
                  />
                ))}
                <footer className="reading-foot">
                  <span>{position ? `读到 ${readingPointText(position)}` : '还没开始读'}</span>
                  <button
                    type="button"
                    className="reading-foot-words"
                    disabled={completing}
                    onClick={finishAndOpenArticleWords}
                  >
                    {completing ? '正在标记已读完…' : '读完并整理本篇选词'}
                  </button>
                  <span>位置自动记住</span>
                </footer>
              </div>
            </div>
          </div>

          {/* 阅读抽屉是纯合成层滑入：只动 transform / opacity，随时可打断。 */}
          <SlideDrawer
            open={drawer.panel !== null}
            className="reading-drawer-shell"
            exitDurationMs={320}
            onExitComplete={drawer.clearRendered}
          >
            {drawer.renderedPanel === null ? null : (
              <ReadingDrawer
                title={unitPanel?.paper.title ?? view.article.title}
                tabs={drawerTabs}
                active={drawer.panel ?? drawer.renderedPanel}
                onSelect={(next) => {
                  if (next === 'source' && sourceFocus === null) {
                    setSourceFocus(activeQuestion ?? currentSentenceFocus)
                  }
                  drawer.select(next)
                }}
                onClose={drawer.close}
                allowCloseOnEscape={excerpt === null && !settingsOpen && panel === null}
                panels={{
                  ...(questionsAvailable && unitPanel !== null
                    ? {
                        questions: (
                          <QuestionsPanel
                            partLabel={unitPanel.unit.partLabel}
                            status={unitPanel.unit.status}
                            content={unitPanel.content}
                            activePick={activeQuestion}
                            onPick={setActiveQuestion}
                            binding={{
                              marks: paperMarks,
                              active: activePaperSelection,
                              onSelect: (target, range) => collectPaperTarget(target, range),
                              onReject: (message) => showToast({ message, tone: 'error' })
                            }}
                            onOpenSource={(next) => {
                              setSourceFocus(next)
                              drawer.select('source')
                            }}
                          />
                        )
                      }
                    : {}),
                  ...(drawer.askThreadId !== null ||
                  drawer.panel === 'ask' ||
                  drawer.renderedPanel === 'ask'
                    ? {
                        ask: (
                          <AskPanel
                            active={drawer.panel === 'ask'}
                            opening={drawer.openingAsk}
                            threadId={drawer.askThreadId}
                            onExpand={(threadId) => {
                              drawer.close()
                              navigate('chat', { threadId })
                            }}
                            onRequestClose={drawer.close}
                            allowCloseOnEscape={
                              excerpt === null && !settingsOpen && panel === null
                            }
                          />
                        )
                      }
                    : {}),
                  ...(sourceAvailable && unitPanel !== null && sourceVisited
                    ? {
                        source: (
                          <SourcePanel
                            paper={unitPanel.paper}
                            bounds={{
                              pageStart: unitPanel.unit.pageStart,
                              pageEnd: unitPanel.unit.pageEnd,
                              region: unitPanel.unit.region
                            }}
                            focus={sourceFocus}
                            alternatives={[currentSentenceFocus, activeQuestion].filter(
                              (candidate): candidate is SourceFocus => candidate !== null
                            )}
                            onSelectFocus={setSourceFocus}
                          />
                        )
                      }
                    : {})
                }}
              />
            )}
          </SlideDrawer>
        </div>
      )}

      <SymmetricOverlay
        open={excerpt !== null && view !== null}
        className="reading-excerpt-shell"
        exitDurationMs={200}
        onExitComplete={() => setRenderedExcerpt(null)}
        style={
          activeExcerpt === null
            ? undefined
            : {
                left: Math.max(
                  110,
                  Math.min(window.innerWidth - 110, activeExcerpt.rect.left + activeExcerpt.rect.width / 2)
                ),
                top: Math.max(8, activeExcerpt.rect.top - 48)
              }
        }
      >
        {activeExcerpt !== null && view !== null ? (
          <div className="reading-excerpt-toolbar" role="toolbar" aria-label="摘录操作">
            <button type="button" disabled={drawer.openingAsk} onClick={() => {
              openAsk({
                main: { kind: 'article', articleId: view.article.id },
                contextItem: {
                  id: `excerpt:${crypto.randomUUID()}`,
                  kind: 'excerpt',
                  label: '摘录',
                  text: activeExcerpt.text,
                  source: `${view.article.title} · ${activeExcerpt.source}`
                }
              })
            }}>问模型</button>
            <button type="button" onClick={() => { void navigator.clipboard.writeText(activeExcerpt.text).then(() => { setHint('已复制'); setExcerpt(null); window.getSelection()?.removeAllRanges() }, () => setCollectError('复制失败，请再试一次。')) }}>复制</button>
          </div>
        ) : null}
      </SymmetricOverlay>

      <SymmetricOverlay
        open={glance !== null}
        className="reading-glance-shell"
        exitDurationMs={180}
        onExitComplete={() => setRenderedGlance(null)}
        style={
          activeGlance === null
            ? undefined
            : {
                left: Math.max(
                  12,
                  Math.min(activeGlance.rect.left, Math.max(12, window.innerWidth - 300))
                ),
                top: Math.min(activeGlance.rect.bottom + 8, window.innerHeight - 120)
              }
        }
      >
        {activeGlance === null ? null : (
          <div className="reading-glance" role="tooltip">
            <p className="reading-glance-head">
              <span className="reading-glance-word">{activeGlance.mark.entryMainForm}</span>
              {glancePhonetic === '' ? null : (
                <span className="reading-glance-phonetic">{glancePhonetic}</span>
              )}
            </p>
            <p className="reading-glance-body">{glanceBody}</p>
          </div>
        )}
      </SymmetricOverlay>

      <SymmetricOverlay
        open={panel !== null}
        className="reading-panel-shell"
        exitDurationMs={220}
        onExitComplete={() => setRenderedPanel(null)}
      >
        {activePanel === null ? null : activePanel.kind === 'collected' ? (
          <CollectedPanelView
            panel={activePanel}
            panelRef={panelRef}
            onOpenEntry={() => navigate('entries', { entryId: activePanel.entryId })}
            onClose={closePanel}
          />
        ) : (
          <EntryPanelView
            panel={activePanel}
            panelRef={panelRef}
            onClose={closePanel}
            onOpenEntry={() => navigate('entries', { entryId: activePanel.entryId })}
            onOpenPaperSource={(occurrence) =>
              navigate('reading', {
                paperId: occurrence.paperId,
                paperUnitId: occurrence.unitId,
                paperUnitStandalone: true,
                entryPaperSourceId: occurrence.id,
                readingFrom: 'entries'
              })
            }
            onAsk={() => {
              if (activePanel.entrySentenceId !== null) {
                openAsk({
                  main: { kind: 'sentence', entrySentenceId: activePanel.entrySentenceId },
                  ensureSentenceContext: true
                })
              }
            }}
            openingThread={drawer.openingAsk}
            laterBusy={activePanel.kind === 'entry' && later.busyEntryId === activePanel.entryId}
            onToggleLater={togglePanelLater}
            onDelete={requestDeleteSentence}
            onConfirmDeleteLast={confirmDeleteLast}
            onCancelConfirm={() =>
              updateEntryPanel((current) => ({ ...current, confirmingDelete: false }))
            }
          />
        )}
      </SymmetricOverlay>
    </div>
  )
}
