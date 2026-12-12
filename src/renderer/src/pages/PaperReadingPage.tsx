import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent
} from 'react'
import type { ReadingCollectionMark } from '../../../shared/entries'
import type { PaperReadingUnit, PaperReadingView } from '../../../shared/reading'
import {
  collectSelection,
  deleteEntrySentence,
  loadWordEntryCard,
  openPaperReadingView,
  savePaperReadingProgress,
  saveReadingPreferences
} from '../api'
import { lookupDictionaryOrUnavailable } from '../dictionary/lookup'
import { Icon } from '../components/icons'
import { SlideDrawer } from '../components/motion/SlideDrawer'
import { SymmetricOverlay } from '../components/motion/SymmetricOverlay'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { showToast } from '../components/toast-store'
import { failureText } from '../errors'
import { useLaterMark } from '../later/use-later-mark'
import { progressText } from '../library/format'
import { PaperReviewModal } from '../library/paper-review-modal'
import { navigate } from '../navigate'
import { buildReadingBlocks, type ReadingHighlight } from '../reading/content'
import {
  CollectedPanelView,
  EntryPanelView,
  type PanelState
} from '../reading/entry-panel'
import { ReadingParagraphView } from '../reading/paragraph'
import { PaperUnitDirectionsBlock, PaperUnitQuestionsBlock } from '../reading/paper-unit-content'
import { AskPanel } from '../reading/ask-panel'
import { QuestionsPanel } from '../reading/questions-panel'
import { ReadingDrawer } from '../reading/reading-drawer'
import { SourcePanel } from '../reading/source-panel'
import { sentenceFocusOf, type SourceFocus } from '../reading/source-focus'
import { readingProgress } from '../reading/progress'
import { scrollTargetIntoReading } from '../reading/scroll'
import { readParagraphSelection, type ReadingSelection } from '../reading/selection'
import { useReadingDrawer } from '../reading/use-reading-drawer'
import type { ReadingSource } from '../routes'

type PaperReadingPageProps = {
  paperId: string
  /** 显式指定要跳转的单元 id；存在时优先于整卷上次阅读位置。 */
  paperUnitId: string | null
  /** 仅展示单个独立单元（写作/听力/选词填空/长篇匹配/仔细阅读/翻译均可独立打开）。 */
  paperUnitStandalone?: boolean
  readingFrom: ReadingSource | null
  focusRevision: number
  focusMode: boolean
  onToggleFocusMode: () => void
  /** 阅读抽屉开关：外壳据此决定要不要临时把侧栏收成图标轨。 */
  onDrawerOpenChange: (open: boolean) => void
  onOpenSearch: (query?: string) => void
}

type ActivePaperSelection = ReadingSelection & {
  articleId: string
  entryId: string | null
  entryMainForm: string
  ink?: boolean
}

function entryIdOf(target: EventTarget | null): string | null {
  const mark = (target as Element | null)?.closest<HTMLElement>('[data-entry-id]')
  return mark?.dataset.entryId ?? null
}

/**
 * 整卷连读页：按卷内单元顺序连续展示既有文章正文，共享真实句锚点、原文注释、高亮与选词记录；
 * 整卷阅读位置独立记在 exam_paper 上，浏览目录、查看选词与翻到卷末均不替代显式读完或收回。
 */
export function PaperReadingPage({
  paperId,
  paperUnitId,
  paperUnitStandalone = false,
  focusRevision,
  focusMode,
  onToggleFocusMode,
  onDrawerOpenChange,
  onOpenSearch
}: PaperReadingPageProps) {
  const [view, setView] = useState<PaperReadingView | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [annotationsVisible, setAnnotationsVisible] = useState(true)
  const [collectedByArticle, setCollectedByArticle] = useState<
    Record<string, ReadingCollectionMark[]>
  >({})
  const [activeUnitId, setActiveUnitId] = useState<string | null>(null)
  const [activeSelection, setActiveSelection] = useState<ActivePaperSelection | null>(null)
  const [panel, setPanel] = useState<PanelState | null>(null)
  const [panelArticleId, setPanelArticleId] = useState<string | null>(null)
  const [reviewModalItemId, setReviewModalItemId] = useState<string | null>(null)
  const [scrollProgress, setScrollProgress] = useState(0)
  /** 当前读到的那一句：原卷对照按它定位到真实页。 */
  const [activePoint, setActivePoint] = useState<{
    paragraphId: string
    sentenceOrdinal: number
  } | null>(null)
  /** 题目面板里当前写的那一题 / 那一项。 */
  const [activeQuestion, setActiveQuestion] = useState<SourceFocus | null>(null)
  /** 原卷对照当前要落到的目标。 */
  const [sourceFocus, setSourceFocus] = useState<SourceFocus | null>(null)
  /** 原卷对照正在跟的单元：整卷往下读换单元时，跟着正在读的那一句走。 */
  const [sourceFollowUnitId, setSourceFollowUnitId] = useState<string | null>(null)
  /** 原卷对照第一次被打开后才挂载：不在别的面板后面预先解析整份 PDF。 */
  const [sourceVisited, setSourceVisited] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const paperToken = useRef(0)
  const collectRequest = useRef(0)
  const progressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSavedKey = useRef<string | null>(null)
  const suppressScrollSave = useRef(false)
  const activePointKey = useRef<string | null>(null)
  const later = useLaterMark()

  const showLoading = useDelayedLoading(view === null && !missing && loadError === null)

  const standaloneUnit =
    paperUnitStandalone && paperUnitId !== null
      ? (view?.units.find((unit) => unit.unitId === paperUnitId) ?? null)
      : null
  const activeUnit =
    standaloneUnit ??
    view?.units.find((unit) => unit.unitId === activeUnitId) ??
    view?.units[0] ??
    null
  /** 换卷 / 换单元时抽屉整份重置；整卷连读内部换单元不重置（题目本来就是卷内同一处）。 */
  const readingIdentity =
    view === null
      ? null
      : paperUnitStandalone && paperUnitId !== null
        ? `${paperId}:${paperUnitId}`
        : paperId
  const drawer = useReadingDrawer({
    identity: readingIdentity,
    askMain:
      activeUnit?.article !== null && activeUnit?.article !== undefined
        ? { kind: 'article', articleId: activeUnit.article.id }
        : { kind: 'none' },
    onOpenChange: onDrawerOpenChange
  })

  // 退出动画期间继续呈现上一块面板，避免抽屉一边滑出一边变空。
  // 原卷对照第一次打开后才挂载面板，不在题目 / 轻问后面预先解析整份 PDF。
  useEffect(() => {
    if (drawer.panel === 'source') setSourceVisited(true)
  }, [drawer.panel])

  // 换卷 / 换单元：上一份的题目选中与原卷落点都不套用。
  useEffect(() => {
    setActiveQuestion(null)
    setSourceFocus(null)
    setSourceFollowUnitId(null)
    setSourceVisited(false)
  }, [readingIdentity])

  const currentSentenceFocus = useMemo(
    () =>
      sentenceFocusOf(
        activeUnit?.paragraphs ?? [],
        activePoint?.paragraphId ?? null,
        activePoint?.sentenceOrdinal ?? null
      ),
    [activeUnit, activePoint]
  )

  // 整卷里往下读到另一个单元：原卷对照跟着当前单元的那一句走，不留上一单元的落点。
  useEffect(() => {
    if (drawer.panel !== 'source') return
    const unitId = activeUnit?.unitId ?? null
    if (unitId === sourceFollowUnitId) return
    setSourceFollowUnitId(unitId)
    setSourceFocus(currentSentenceFocus)
  }, [drawer.panel, activeUnit?.unitId, sourceFollowUnitId, currentSentenceFocus])
  const questionsAvailable =
    standaloneUnit !== null &&
    standaloneUnit.article !== null &&
    (standaloneUnit.content?.questions.length ?? 0) > 0
  const drawerTabs = useMemo(
    () => [
      ...(questionsAvailable ? [{ id: 'questions' as const, label: '题目' }] : []),
      { id: 'ask' as const, label: '轻问' },
      { id: 'source' as const, label: '原卷对照' }
    ],
    [questionsAvailable]
  )

  // 加载整卷视图；快速切卷时递增 paperToken，丢弃旧请求返回值。
  useEffect(() => {
    const token = paperToken.current + 1
    paperToken.current = token
    setView(null)
    setMissing(false)
    setLoadError(null)
    setPanel(null)
    setPanelArticleId(null)
    setActiveSelection(null)
    lastSavedKey.current = null

    openPaperReadingView(paperId).then(
      (loaded) => {
        if (token !== paperToken.current) return
        if (loaded === null) {
          setMissing(true)
          return
        }
        setView(loaded)
        setAnnotationsVisible(loaded.settings.annotationsVisible)
        const map: Record<string, ReadingCollectionMark[]> = {}
        for (const unit of loaded.units) {
          if (unit.article !== null) {
            map[unit.article.id] = unit.collected
          }
        }
        setCollectedByArticle(map)
        setActiveUnitId(
          paperUnitId && loaded.units.some((u) => u.unitId === paperUnitId)
            ? paperUnitId
            : (loaded.paper.readingPoint?.unitId ?? loaded.units[0]?.unitId ?? null)
        )
      },
      (error: unknown) => {
        if (token !== paperToken.current) return
        setLoadError(failureText(error, '这套试卷没有读出来。'))
      }
    )

    return () => {
      if (progressTimer.current !== null) {
        clearTimeout(progressTimer.current)
        progressTimer.current = null
      }
    }
  }, [paperId, reloadToken])

  // 定位优先级：显式单元参数优先于整卷上次停驻位置。
  useEffect(() => {
    const container = scrollRef.current
    if (view === null || container === null) return

    suppressScrollSave.current = true
    const frame = window.requestAnimationFrame(() => {
      let target: HTMLElement | null = null
      if (paperUnitId !== null) {
        target = container.querySelector<HTMLElement>(
          `[data-paper-unit="${CSS.escape(paperUnitId)}"]`
        )
        if (target !== null) {
          setActiveUnitId(paperUnitId)
        }
      }
      if (target === null && view.paper.readingPoint !== null) {
        const rp = view.paper.readingPoint
        if (rp.paragraphId) {
          target = container.querySelector<HTMLElement>(
            `[data-paper-unit="${CSS.escape(rp.unitId)}"] [data-paragraph-id="${CSS.escape(rp.paragraphId)}"] [data-sentence-ordinal="${rp.sentenceOrdinal - 1}"]`
          )
        }
        if (target === null) {
          target = container.querySelector<HTMLElement>(
            `[data-paper-unit="${CSS.escape(rp.unitId)}"]`
          )
        }
        setActiveUnitId(rp.unitId)
      }
      if (target !== null) {
        scrollTargetIntoReading(container, target)
      }
      window.setTimeout(() => {
        suppressScrollSave.current = false
      }, 150)
    })

    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [view, paperUnitId, focusRevision])

  // 滚动进度丝线 + 整卷独立阅读位置保存（绝不触发任何单篇完成状态）。
  useEffect(() => {
    const container = scrollRef.current
    if (container === null || view === null) return

    let frame = 0
    const token = paperToken.current

    const measure = (): void => {
      frame = 0
      setScrollProgress(
        readingProgress({
          scrollTop: container.scrollTop,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight
        })
      )

      const containerTop = container.getBoundingClientRect().top
      const sentences = container.querySelectorAll<HTMLElement>('[data-sentence-ordinal]')
      let visibleSentence: HTMLElement | null = null
      for (const sentence of sentences) {
        const rect = sentence.getBoundingClientRect()
        if (rect.bottom > containerTop + 8) {
          visibleSentence = sentence
          break
        }
      }
      if (!visibleSentence) return

      const paragraphEl = visibleSentence.closest<HTMLElement>('[data-paragraph-id]')
      const unitEl = visibleSentence.closest<HTMLElement>('[data-paper-unit]')
      const unitId = unitEl?.dataset.paperUnit
      const paragraphId = paragraphEl?.dataset.paragraphId
      const sentenceOrdinal = Number(visibleSentence.dataset.sentenceOrdinal)
      if (!unitId || !paragraphId || !Number.isInteger(sentenceOrdinal)) return

      setActiveUnitId(unitId)
      // 抽屉里的原卷对照按这一句定位；同一句不重复写状态。
      const pointKey = `${unitId}:${paragraphId}:${sentenceOrdinal}`
      if (pointKey !== activePointKey.current) {
        activePointKey.current = pointKey
        setActivePoint({ paragraphId, sentenceOrdinal })
      }

      if (suppressScrollSave.current) return
      const key = `${unitId}:${paragraphId}:${sentenceOrdinal}`
      if (key === lastSavedKey.current) return

      if (progressTimer.current !== null) {
        clearTimeout(progressTimer.current)
      }
      progressTimer.current = setTimeout(() => {
        progressTimer.current = null
        if (token !== paperToken.current) return
        lastSavedKey.current = key
        void savePaperReadingProgress({
          paperId: view.paper.id,
          unitId,
          paragraphId,
          sentenceOrdinal
        })
      }, 280)
    }

    const onScroll = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(measure)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    measure()
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (frame !== 0) window.cancelAnimationFrame(frame)
      if (progressTimer.current !== null) {
        clearTimeout(progressTimer.current)
        progressTimer.current = null
      }
    }
  }, [view])

  // Esc 逐层关闭浮卡、让抽屉自己收，最后才退出专注模式。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 还在打开轻问的途中：这一次打开作废，晚到的结果不再把抽屉打开。
      if (drawer.openingAsk && drawer.panel === null) {
        event.preventDefault()
        drawer.close()
        return
      }
      if (panel !== null) {
        event.preventDefault()
        setPanel(null)
        setActiveSelection(null)
        return
      }
      // 抽屉打开时 Esc 归抽屉自己（它管钉住弹层与选中胶囊）。
      if (drawer.panel !== null) return
      if (focusMode) {
        event.preventDefault()
        onToggleFocusMode()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [panel, drawer.panel, drawer.openingAsk, drawer.close, focusMode, onToggleFocusMode])

  const totalCollectedCount = useMemo(
    () =>
      Object.values(collectedByArticle).reduce((sum, marks) => sum + marks.length, 0),
    [collectedByArticle]
  )

  function persistUnitPoint(unit: PaperReadingUnit): void {
    if (view === null) return
    if (unit.article === null) {
      const key = `${unit.unitId}:unit`
      if (key === lastSavedKey.current) return
      lastSavedKey.current = key
      void savePaperReadingProgress({
        paperId: view.paper.id,
        unitId: unit.unitId,
        paragraphId: null,
        sentenceOrdinal: null
      })
      return
    }
    const firstParagraph = unit.paragraphs[0]
    if (!firstParagraph) return
    const key = `${unit.unitId}:${firstParagraph.id}:0`
    if (key === lastSavedKey.current) return
    lastSavedKey.current = key
    void savePaperReadingProgress({
      paperId: view.paper.id,
      unitId: unit.unitId,
      paragraphId: firstParagraph.id,
      sentenceOrdinal: 0
    })
  }

  function jumpToUnit(unitId: string): void {
    if (paperUnitStandalone && view !== null) {
      navigate('reading', {
        paperId: view.paper.id,
        paperUnitId: unitId,
        paperUnitStandalone: true
      })
      return
    }
    const container = scrollRef.current
    if (!container) return
    const target = container.querySelector<HTMLElement>(
      `[data-paper-unit="${CSS.escape(unitId)}"]`
    )
    if (!target) return
    setActiveUnitId(unitId)
    const unit = view?.units.find((candidate) => candidate.unitId === unitId)
    if (unit) persistUnitPoint(unit)
    scrollTargetIntoReading(container, target)
  }

  function toggleAnnotations(): void {
    const nextVisible = !annotationsVisible
    setAnnotationsVisible(nextVisible)
    if (view === null) return
    void saveReadingPreferences({
      ...view.settings,
      annotationsVisible: nextVisible
    })
  }

  function handleUnitMouseUp(unit: PaperReadingUnit): void {
    if (unit.article === null) return
    const article = unit.article
    const picked = readParagraphSelection(unit.paragraphs)
    if (picked === null) return

    const selection = window.getSelection()
    const anchorNode = selection?.anchorNode
    const anchorEl =
      anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement ?? null
    const unitEl = anchorEl?.closest<HTMLElement>('[data-paper-unit]')
    if (unitEl?.dataset.paperUnit !== unit.unitId) return

    selection?.removeAllRanges()
    const token = paperToken.current
    const request = collectRequest.current + 1
    collectRequest.current = request
    const { selection: sel } = picked

    setActiveSelection({
      ...sel,
      articleId: article.id,
      entryId: null,
      entryMainForm: sel.surface
    })

    collectSelection({
      articleId: article.id,
      paragraphId: sel.paragraphId,
      sentenceOrdinal: sel.sentenceOrdinal,
      start: sel.start,
      end: sel.end
    }).then(
      (result) => {
        if (token !== paperToken.current || request !== collectRequest.current) return
        if (result.status === 'rejected') {
          setActiveSelection(null)
          showToast({ message: '这段选区没有收下来，请重试。', tone: 'error' })
          return
        }
        setCollectedByArticle((prev) => ({
          ...prev,
          [article.id]: result.marks
        }))
        setActiveSelection({
          ...sel,
          articleId: article.id,
          entryId: result.entry.id,
          entryMainForm: result.entry.mainForm,
          ink: result.status === 'collected'
        })
        setPanelArticleId(article.id)
        setPanel({
          kind: 'collected',
          entryId: result.entry.id,
          entryMainForm: result.entry.mainForm,
          surface: result.sentence.surface,
          sentenceText: result.sentence.sentenceText,
          sentenceCount: result.entry.sentenceCount,
          articleCount: result.entry.articleCount,
          duplicate: result.status === 'duplicate',
          glance: result.glance,
          dictionary: { lookup: null, loading: true }
        })
        lookupDictionaryOrUnavailable(result.sentence.surface).then((lookup) => {
          if (token !== paperToken.current || request !== collectRequest.current) return
          setPanel((current) =>
            current !== null &&
            current.kind === 'collected' &&
            current.entryId === result.entry.id
              ? { ...current, dictionary: { lookup, loading: false } }
              : current
          )
        })
      },
      (error: unknown) => {
        if (token !== paperToken.current || request !== collectRequest.current) return
        setActiveSelection(null)
        showToast({ message: failureText(error, '选词没有保存成功。'), tone: 'error' })
      }
    )
  }

  function handleUnitClick(unit: PaperReadingUnit, event: ReactMouseEvent<HTMLElement>): void {
    if (unit.article === null) return
    const entryId = entryIdOf(event.target)
    if (entryId === null) return
    const markEl = (event.target as Element | null)?.closest<HTMLElement>('[data-mark-id]')
    const entrySentenceId = markEl?.dataset.markId ?? null
    const token = paperToken.current
    setPanelArticleId(unit.article.id)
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
    loadWordEntryCard(entryId, unit.article.id).then(
      (card) => {
        if (token !== paperToken.current) return
        if (card === null) {
          setPanel(null)
          return
        }
        setPanel({
          kind: 'entry',
          entryId,
          entrySentenceId,
          card,
          error: null,
          confirmingDelete: false,
          deleting: false,
          laterNotice: null
        })
      },
      (error: unknown) => {
        if (token !== paperToken.current) return
        setPanel({
          kind: 'entry',
          entryId,
          entrySentenceId,
          card: null,
          error: failureText(error, '词条没有读出来。'),
          confirmingDelete: false,
          deleting: false,
          laterNotice: null
        })
      }
    )
  }

  function handleDeleteSentence(entrySentenceId: string): void {
    if (panelArticleId === null) return
    const articleId = panelArticleId
    const token = paperToken.current
    setPanel((current) =>
      current !== null && current.kind === 'entry'
        ? { ...current, deleting: true }
        : current
    )
    deleteEntrySentence(entrySentenceId).then(
      (result) => {
        if (token !== paperToken.current) return
        if (result.status !== 'deleted') {
          setPanel((current) =>
            current !== null && current.kind === 'entry' ? { ...current, deleting: false } : current
          )
          return
        }
        setCollectedByArticle((prev) => ({
          ...prev,
          [articleId]: (prev[articleId] ?? []).filter((mark) => mark.id !== entrySentenceId)
        }))
        setPanel(null)
        showToast({ message: '已移除这条原句。' })
      },
      (error: unknown) => {
        if (token !== paperToken.current) return
        setPanel((current) =>
          current !== null && current.kind === 'entry' ? { ...current, deleting: false } : current
        )
        showToast({ message: failureText(error, '移除原句失败。'), tone: 'error' })
      }
    )
  }

  const bodyStyle = useMemo((): CSSProperties => {
    const fontSize = view?.settings.fontSize ?? 20
    const lineHeight = view?.settings.lineHeight ?? 1.8
    return {
      '--reading-font-size': `${fontSize}px`,
      '--reading-line-height': String(lineHeight)
    } as CSSProperties
  }, [view])

  if (missing) {
    return (
      <div className="reading">
        <div className="reading-empty stage-enter" role="status">
          <p className="eyebrow">找不到整卷</p>
          <h2 className="reading-empty-title">这套试卷不存在</h2>
          <p className="reading-empty-line">可能已被删除，或对应的正文尚未导入。</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => navigate('library')}
          >
            回文章库
          </button>
        </div>
      </div>
    )
  }

  if (loadError !== null) {
    return (
      <div className="reading">
        <div className="reading-empty stage-enter" role="alert">
          <p className="eyebrow">打不开整卷</p>
          <h2 className="reading-empty-title">{loadError}</h2>
          <button
            type="button"
            className="button button-primary"
            onClick={() => setReloadToken((t) => t + 1)}
          >
            再试一次
          </button>
        </div>
      </div>
    )
  }

  if (view === null) {
    return showLoading ? (
      <div className="reading">
        <p className="empty-line" aria-busy="true">
          正在打开整卷…
        </p>
      </div>
    ) : null
  }

  const renderedUnits = standaloneUnit !== null ? [standaloneUnit] : view.units

  return (
    <div
      className="reading paper-reading"
      data-annotations={annotationsVisible ? 'visible' : 'hidden'}
      data-paper-mode={standaloneUnit !== null ? 'unit' : 'paper'}
      data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
    >
      <div className="reading-progress-track" aria-hidden="true">
        <div
          className="reading-progress-fill"
          style={{ transform: `scaleX(${scrollProgress})` }}
        />
      </div>

      <header className="reading-bar">
        <div className="reading-bar-title">
          <span className="reading-bar-label">
            {standaloneUnit !== null
              ? `${view.paper.title} · ${standaloneUnit.label}`
              : view.paper.title}
          </span>
          <span className="paper-bar-meta">
            {standaloneUnit !== null
              ? `独立单元 · 第 ${standaloneUnit.ordinal + 1} / ${view.units.length} 单元`
              : `${view.units.length} 个单元 · 已拾 ${totalCollectedCount} 处`}
          </span>
        </div>

        <div className="reading-bar-tools">
          {view.paper.reviewItemCount > 0 ? (
            <button
              type="button"
              className="reading-tool paper-review-tool"
              onClick={() =>
                setReviewModalItemId(view.paper.reviewItems[0]?.id ?? null)
              }
            >
              待核对 ({view.paper.reviewItemCount})
            </button>
          ) : null}
          {standaloneUnit !== null ? (
            <button
              type="button"
              className="reading-tool"
              onClick={() =>
                navigate('reading', {
                  paperId: view.paper.id,
                  paperUnitId: standaloneUnit.unitId,
                  paperUnitStandalone: false
                })
              }
            >
              查看整卷
            </button>
          ) : null}
          {questionsAvailable ? (
            <button
              type="button"
              className="reading-tool"
              aria-label="本篇题目"
              aria-pressed={drawer.panel === 'questions'}
              onClick={() => {
                if (drawer.panel === 'questions') {
                  drawer.close()
                  return
                }
                setPanel(null)
                drawer.select('questions')
              }}
            >
              本篇题目
            </button>
          ) : null}
          <button
            type="button"
            className="reading-tool"
            aria-label="问模型"
            disabled={drawer.openingAsk}
            aria-pressed={drawer.panel === 'ask'}
            onClick={() => {
              if (drawer.panel === 'ask') {
                drawer.close()
                return
              }
              setPanel(null)
              drawer.openAsk()
            }}
          >
            问模型
          </button>
          <button
            type="button"
            className="reading-tool"
            aria-label="原卷对照"
            aria-pressed={drawer.panel === 'source'}
            onClick={() => {
              if (drawer.panel === 'source') {
                drawer.close()
                return
              }
              setPanel(null)
              setSourceFollowUnitId(activeUnit?.unitId ?? null)
              setSourceFocus(currentSentenceFocus)
              drawer.select('source')
            }}
          >
            原卷对照
          </button>
          <button
            type="button"
            className="reading-tool"
            aria-label="全局搜索"
            onClick={() => onOpenSearch()}
          >
            <Icon name="search" size={16} />
          </button>
          <button
            type="button"
            className="reading-tool"
            aria-pressed={annotationsVisible}
            onClick={toggleAnnotations}
          >
            原卷注释
          </button>
          <button
            type="button"
            className="reading-tool"
            aria-pressed={focusMode}
            onClick={onToggleFocusMode}
          >
            专注
          </button>
        </div>
      </header>

      <nav className="paper-toc" aria-label="整卷目录">
        {view.units.map((unit, index) => {
          const unitCollected =
            unit.article !== null ? (collectedByArticle[unit.article.id]?.length ?? 0) : 0
          const active =
            standaloneUnit !== null
              ? standaloneUnit.unitId === unit.unitId
              : activeUnitId === unit.unitId
          return (
            <button
              key={unit.unitId}
              type="button"
              className={active ? 'paper-toc-item is-active' : 'paper-toc-item'}
              aria-current={active ? 'location' : undefined}
              onClick={() => jumpToUnit(unit.unitId)}
            >
              <span className="paper-toc-index">{index + 1}</span>
              <span className="paper-toc-label">{unit.label}</span>
              {unitCollected > 0 ? (
                <span className="paper-toc-count">{unitCollected}</span>
              ) : null}
            </button>
          )
        })}
      </nav>

      <div
        className="reading-stage"
        data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
      >
        <div ref={scrollRef} className="reading-scroll" style={bodyStyle}>
          <div className="reading-sheet stage-enter">
            <div className="reading-body paper-reading-body">
          <header className="reading-header paper-header">
            <p className="eyebrow">
              {view.paper.examLabel}整卷 · {view.paper.sessionLabel} · {view.paper.setLabel}
            </p>
            <h1 className="reading-title">
              {standaloneUnit !== null ? standaloneUnit.label : view.paper.title}
            </h1>
            <p className="reading-meta">
              {standaloneUnit !== null
                ? `${standaloneUnit.partLabel}${
                    standaloneUnit.pageStart !== null
                      ? ` · 第 ${standaloneUnit.pageStart}${
                          standaloneUnit.pageEnd !== null &&
                          standaloneUnit.pageEnd !== standaloneUnit.pageStart
                            ? `–${standaloneUnit.pageEnd}`
                            : ''
                        } 页`
                      : ''
                  }`
                : `${view.units.length} 个单元 · ${view.paper.articleCount} 篇 · ${view.paper.wordCount} 词`}
            </p>
            {view.paper.reviewItems.length > 0 ? (
              <div className="paper-review-strip" role="note" aria-label="本卷待核对提示">
                <span>
                  本卷有 {view.paper.reviewItems.length} 项待核对（不进正式选词与搜索）：
                </span>
                <div className="paper-review-strip-actions">
                  {view.paper.reviewItems.slice(0, 3).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="button button-small"
                      onClick={() => setReviewModalItemId(item.id)}
                    >
                      {item.unitLabel} · 第 {item.region.page} 页
                    </button>
                  ))}
                  {view.paper.reviewItems.length > 3 ? (
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() =>
                        setReviewModalItemId(view.paper.reviewItems[0]?.id ?? null)
                      }
                    >
                      查看全部
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </header>

          {renderedUnits.map((unit) => {
            const article = unit.article
            const marks = article !== null ? (collectedByArticle[article.id] ?? []) : []
            const showCustomTitle =
              article !== null &&
              article.title !==
                [article.sessionLabel, article.setLabel, article.kindLabel].join(' · ')
            const pageLabel =
              unit.pageStart === null
                ? ''
                : unit.pageEnd !== null && unit.pageEnd !== unit.pageStart
                  ? `第 ${unit.pageStart}–${unit.pageEnd} 页`
                  : `第 ${unit.pageStart} 页`
            const unitMetaParts: string[] = []
            if (pageLabel) unitMetaParts.push(pageLabel)
            if (unit.status === 'omitted') {
              unitMetaParts.push('原卷省略')
            } else if (unit.content && unit.content.questions.length > 0) {
              unitMetaParts.push(`${unit.content.questions.length} 题`)
            } else if (unit.content && unit.content.wordBank.length > 0) {
              unitMetaParts.push(`${unit.content.wordBank.length} 词词库`)
            }
            if (article !== null) {
              unitMetaParts.push(`${article.wordCount} 词`)
              unitMetaParts.push(progressText(article.progress))
              unitMetaParts.push(`已拾 ${marks.length} 处`)
            }

            return (
              <section
                key={unit.unitId}
                className="paper-unit"
                data-paper-unit={unit.unitId}
                data-unit-kind={unit.unitKind}
                data-article-id={article?.id ?? undefined}
                aria-label={unit.label}
                onMouseUp={() => handleUnitMouseUp(unit)}
                onClick={(event) => handleUnitClick(unit, event)}
              >
                <header className="paper-unit-head">
                  <div>
                    <p className="eyebrow">
                      第 {unit.ordinal + 1} 单元 · {unit.partLabel}
                    </p>
                    {showCustomTitle && article !== null ? (
                      <h2 className="paper-unit-title">{article.title}</h2>
                    ) : null}
                    <p className="paper-unit-meta">{unitMetaParts.join(' · ')}</p>
                  </div>
                  <div className="paper-unit-actions">
                    {standaloneUnit === null ? (
                      <button
                        type="button"
                        className="button button-small"
                        onClick={(event) => {
                          event.stopPropagation()
                          persistUnitPoint(unit)
                          navigate('reading', {
                            paperId: view.paper.id,
                            paperUnitId: unit.unitId,
                            paperUnitStandalone: true
                          })
                        }}
                      >
                        独立打开
                      </button>
                    ) : null}
                    {article !== null ? (
                      <>
                        <button
                          type="button"
                          className="button button-small"
                          onClick={(event) => {
                            event.stopPropagation()
                            persistUnitPoint(unit)
                            navigate('reading', {
                              articleId: article.id,
                              readingFrom: 'paper',
                              fromPaperId: view.paper.id
                            })
                          }}
                        >
                          单独阅读此篇
                        </button>
                        <button
                          type="button"
                          className="button button-small"
                          onClick={(event) => {
                            event.stopPropagation()
                            navigate('reading', {
                              articleId: article.id,
                              words: true,
                              wordsFrom: 'reader',
                              readingFrom: 'paper',
                              fromPaperId: view.paper.id
                            })
                          }}
                        >
                          查看本篇选词
                        </button>
                      </>
                    ) : null}
                  </div>
                </header>

                <PaperUnitDirectionsBlock
                  content={unit.content}
                  unitKind={unit.unitKind}
                  status={unit.status}
                />

                {article !== null && unit.paragraphs.length > 0 ? (
                  <div className="paper-unit-paragraphs">
                    {unit.paragraphs.map((paragraph) => {
                      const highlights: ReadingHighlight[] = []
                      if (view.settings.weakHighlight) {
                        for (const mark of marks) {
                          if (mark.paragraphId !== paragraph.id) continue
                          highlights.push({
                            entryId: mark.entryId,
                            markId: mark.id,
                            label: mark.entryMainForm,
                            start: mark.start,
                            end: mark.end
                          })
                        }
                      }
                      if (
                        activeSelection !== null &&
                        activeSelection.articleId === article.id &&
                        activeSelection.paragraphId === paragraph.id
                      ) {
                        highlights.push({
                          entryId: activeSelection.entryId,
                          label: activeSelection.entryMainForm,
                          start: activeSelection.start,
                          end: activeSelection.end,
                          selected: true,
                          ink: activeSelection.ink
                        })
                      }
                      const blocks = buildReadingBlocks(paragraph, highlights)
                      return (
                        <ReadingParagraphView
                          key={paragraph.id}
                          paragraph={paragraph}
                          blocks={blocks}
                          showAnnotationRows={
                            annotationsVisible && view.globalPreferences.marginNoteMode === 'all'
                          }
                        />
                      )
                    })}
                  </div>
                ) : null}

                {/* 独立阅读长篇匹配与仔细阅读时题目收进抽屉，正文下方不追加常驻题目；
                    其余题型（听力、选词填空、写作、翻译）的必需题面仍直接跟在正文后面。 */}
                {standaloneUnit !== null && standaloneUnit.article !== null ? null : (
                  <PaperUnitQuestionsBlock content={unit.content} />
                )}
              </section>
            )
          })}

            <footer className="paper-footer">
              <p className="paper-footer-note">
                {standaloneUnit !== null
                  ? '独立单元视图。题目收在顶栏「本篇题目」里，切换「查看整卷」可按原卷顺序连续阅读全部题面。'
                  : '已到卷末。翻到卷末不会自动标记任何一篇为「已读完」，如需整理并标记完成请进入单篇操作。'}
              </p>
            </footer>
            </div>
          </div>
        </div>

        {/* 阅读抽屉：题目 / 轻问 / 原卷对照共用一处，纯合成层滑入。 */}
        <SlideDrawer
          open={drawer.panel !== null}
          className="reading-drawer-shell"
          exitDurationMs={320}
          onExitComplete={drawer.clearRendered}
        >
          {drawer.renderedPanel === null ? null : (
            <ReadingDrawer
              title={view.paper.title}
              tabs={drawerTabs}
              active={drawer.panel ?? drawer.renderedPanel}
              onSelect={(next) => {
                if (next === 'source' && sourceFocus === null) {
                  setSourceFollowUnitId(activeUnit?.unitId ?? null)
                  setSourceFocus(activeQuestion ?? currentSentenceFocus)
                }
                drawer.select(next)
              }}
              onClose={drawer.close}
              allowCloseOnEscape={panel === null && reviewModalItemId === null}
              panels={{
                ...(questionsAvailable && standaloneUnit !== null
                  ? {
                      questions: (
                        <QuestionsPanel
                          partLabel={standaloneUnit.partLabel}
                          status={standaloneUnit.status}
                          content={standaloneUnit.content}
                          activePick={activeQuestion}
                          onPick={setActiveQuestion}
                          onOpenSource={(next) => {
                            setSourceFollowUnitId(activeUnit?.unitId ?? null)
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
                          allowCloseOnEscape={panel === null && reviewModalItemId === null}
                        />
                      )
                    }
                  : {}),
                ...(activeUnit !== null && sourceVisited
                  ? {
                      source: (
                        <SourcePanel
                          paper={view.paper}
                          bounds={{
                            pageStart: activeUnit.pageStart,
                            pageEnd: activeUnit.pageEnd,
                            region: activeUnit.region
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

      <SymmetricOverlay open={panel !== null} className="reading-panel-layer">
        {panel === null ? null : panel.kind === 'collected' ? (
          <CollectedPanelView
            panel={panel}
            panelRef={panelRef}
            onClose={() => {
              setPanel(null)
              setActiveSelection(null)
            }}
            onOpenEntry={() => navigate('entries', { entryId: panel.entryId })}
          />
        ) : (
          <EntryPanelView
            panel={panel}
            panelRef={panelRef}
            openingThread={false}
            laterBusy={later.busyEntryId === panel.entryId}
            onClose={() => setPanel(null)}
            onToggleLater={() => {
              if (!panel.card) return
              const nextMarked = panel.card.entry.laterMarkedAt === null
              void later.setLater(
                {
                  entryId: panel.card.entry.id,
                  mainForm: panel.card.entry.mainForm,
                  later: nextMarked
                },
                {
                  onSettled: (change) => {
                    setPanel((current) =>
                      current !== null && current.kind === 'entry' && current.card !== null
                        ? {
                            ...current,
                            card: {
                              ...current.card,
                              entry: {
                                ...current.card.entry,
                                laterMarkedAt: change.markedAt
                              }
                            },
                            laterNotice: change.notice
                          }
                        : current
                    )
                  }
                }
              )
            }}
            onOpenEntry={() => navigate('entries', { entryId: panel.entryId })}
            onAsk={() => navigate('chat')}
            onDelete={(sentenceId) => {
              if (panel.card && panel.card.sentences.length <= 1) {
                setPanel((current) =>
                  current !== null && current.kind === 'entry'
                    ? { ...current, confirmingDelete: true }
                    : current
                )
              } else {
                handleDeleteSentence(sentenceId)
              }
            }}
            onConfirmDeleteLast={() => {
              const targetId = panel.entrySentenceId ?? panel.card?.sentences[0]?.id
              if (targetId) handleDeleteSentence(targetId)
            }}
            onCancelConfirm={() =>
              setPanel((current) =>
                current !== null && current.kind === 'entry'
                  ? { ...current, confirmingDelete: false }
                  : current
              )
            }
          />
        )}
      </SymmetricOverlay>
      {reviewModalItemId !== null ? (
        <PaperReviewModal
          paper={view.paper}
          initialItemId={reviewModalItemId}
          onClose={() => setReviewModalItemId(null)}
          onJumpToUnit={(unitId) => jumpToUnit(unitId)}
          onResolved={() => setReloadToken((t) => t + 1)}
        />
      ) : null}
    </div>
  )
}
