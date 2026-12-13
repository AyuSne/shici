import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { EntrySummary } from '../../../shared/entries'
import type { ThreadContextItem } from '../../../shared/threads'
import type {
  WordsCounts,
  WordsOccurrence,
  WordsScope,
  WordsView
} from '../../../shared/words'
import {
  createLearningNote,
  loadWordsView,
  uncompleteArticleReading
} from '../api'
import { getChatStore, openArticlePackThread } from '../chat/store'
import { ErrorBlock } from '../components/error-block'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { SlideDrawer } from '../components/motion/SlideDrawer'
import { showToast } from '../components/toast-store'
import { failureText } from '../errors'
import { useLaterMark } from '../later/use-later-mark'
import { forgetLibraryArticle, navigate, replaceRoute } from '../navigate'
import type { ReadingSource } from '../routes'
import { AskPanel } from './ask-panel'
import { wordsSummaryText } from './article-words-format'
import { ReadingDrawer } from './reading-drawer'
import { useReadingDrawer } from './use-reading-drawer'
import { draftAfterSave, nextDraft, type DraftRecord } from './words-drafts'
import { WordsEntryCard } from './words-entry'
import { allOccurrences, buildGroups, type CardGroup } from './words-groups'

/**
 * 集中整理：从整卷或单篇进入同一页，按卷面顺序看实际收下的词，离线查词、手写、
 * 对本卷其他语境，按需发起轻问。
 *
 * 范围只改筛选，不改身份：
 * - 整卷默认「本卷」；单篇默认「本篇」，并把所属单元里的题目一并算进来。
 * - 两个范围读同一份收集；切范围不重读、不重新打开词典、不丢草稿。
 * - 查看、切换、展开其他语境都不写库；只有显式的「保存学习内容」会写。
 *
 * 草稿按「单元 + 词条」保存（单独文章按文章），所以同一个词跨单元各写各的，
 * 切范围回来还能接着写。保存失败或旧响应迟到都不会清掉更新的草稿。
 */

const draftStore = new Map<string, DraftRecord>()
const draftOpenKeys = new Set<string>()
const scrolledTo = new Map<string, number>()
let focusedDraftKey: string | null = null

function readDraft(key: string): DraftRecord | null {
  return draftStore.get(key) ?? null
}

function writeDraft(key: string, record: DraftRecord): void {
  draftStore.set(key, record)
}

/** 每次挂载都从模块状态恢复草稿与展开；范围切换因此不靠组件重挂载。 */
function snapshotDrafts(): Record<string, DraftRecord> {
  return Object.fromEntries(draftStore)
}

function snapshotOpenDrafts(): Set<string> {
  return new Set(draftOpenKeys)
}

function markEntrySaved(view: WordsView, occurrenceEntryId: string): WordsView {
  const entry = view.entries[occurrenceEntryId]
  if (entry === undefined) return view
  const entries = {
    ...view.entries,
    [occurrenceEntryId]: { ...entry, noteCount: entry.noteCount + 1 }
  }
  const organized = (occurrence: WordsOccurrence): WordsOccurrence =>
    occurrence.entryId === occurrenceEntryId ? { ...occurrence, organized: true } : occurrence
  return {
    ...view,
    entries,
    units: view.units.map((unit) => ({
      ...unit,
      occurrences: unit.occurrences.map(organized)
    })),
    articleGroups: view.articleGroups.map((group) => ({
      ...group,
      occurrences: group.occurrences.map(organized)
    }))
  }
}

function scopeCounts(view: WordsView, scope: WordsScope): WordsCounts | null {
  return scope === 'paper' ? view.counts.paper : view.counts.article
}

export function WordsPage({
  paperId,
  articleId,
  scope,
  entrySentenceId,
  readingFrom,
  fromPaperId,
  searchParagraphId,
  searchSentenceOrdinal,
  searchQuery,
  onDrawerOpenChange
}: {
  paperId: string | null
  articleId: string | null
  /** 地址里写的范围；从整卷进入默认本卷，从单篇进入默认本篇。 */
  scope: WordsScope
  /** 阅读页当初定位到的那条原句；「回到阅读」把它带回去，回跳条才接得上。 */
  entrySentenceId: string | null
  readingFrom: ReadingSource | null
  fromPaperId: string | null
  searchParagraphId: string | null
  searchSentenceOrdinal: number | null
  searchQuery: string | null
  onDrawerOpenChange: (open: boolean) => void
}) {
  const [view, setView] = useState<WordsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, DraftRecord>>(snapshotDrafts)
  const [openDrafts, setOpenDrafts] = useState<Set<string>>(snapshotOpenDrafts)
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({})
  /** 正在保存的草稿键；不同卡可以各存各的，同一份草稿不会并发写两次。 */
  const [savingKeys, setSavingKeys] = useState<ReadonlySet<string>>(new Set())
  const savingKeysRef = useRef(new Set<string>())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [othersOpen, setOthersOpen] = useState<ReadonlySet<string>>(new Set())
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [packing, setPacking] = useState(false)
  const later = useLaterMark()

  const scrollRef = useRef<HTMLDivElement>(null)
  const pageToken = useRef(0)
  const loadToken = useRef(0)
  const packAbort = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const loadedFor = useRef<{
    paperId: string | null
    articleId: string | null
    reloadToken: number
  } | null>(null)
  const focusRestore = useRef(false)
  /** 正在恢复焦点：此时浏览器的 focus 事件里还是旧光标，不能拿它覆盖已存选区。 */
  const restoringFocus = useRef(false)
  /** 展开 / 收起其他语境时把被点的那张卡钉在原地，不让正文跳走。 */
  const pendingAnchor = useRef<{ key: string; top: number } | null>(null)

  const identity =
    view?.paper?.id ?? view?.article?.id ?? paperId ?? articleId ?? 'words'
  const drawer = useReadingDrawer({
    identity,
    askMain: null,
    onOpenChange: onDrawerOpenChange
  })

  const showLoading = useDelayedLoading(view === null && error === null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      pageToken.current += 1
      loadToken.current += 1
      packAbort.current?.abort()
    }
  }, [])

  // 读这一次的集中整理视图。切范围只改筛选，不重读；换卷 / 换文章才整份重来。
  useEffect(() => {
    const previous = loadedFor.current
    const currentView = view
    const covered =
      currentView !== null &&
      previous !== null &&
      previous.reloadToken === reloadToken &&
      (paperId === null || currentView.paper?.id === paperId) &&
      (articleId === null || currentView.article?.id === articleId)
    if (covered) {
      loadedFor.current = { paperId, articleId, reloadToken }
      return
    }

    const token = ++loadToken.current
    pageToken.current += 1
    setView(null)
    setError(null)
    setCancelError(null)
    setCancelling(false)
    setPacking(false)
    savingKeysRef.current.clear()
    setSavingKeys(new Set())
    fitScopeScroll()

    loadWordsView({ paperId, articleId }).then(
      (value) => {
        if (token !== loadToken.current) return
        loadedFor.current = { paperId, articleId, reloadToken }
        if (value === null) {
          if (articleId !== null) forgetLibraryArticle(articleId)
          replaceRoute('library')
          return
        }
        setView(value)
      },
      (failure: unknown) => {
        if (token !== loadToken.current) return
        setError(failureText(failure, '集中整理没有读出来。'))
      }
    )
  }, [paperId, articleId, reloadToken])

  // 恢复焦点与选区：范围切换后回到同一条草稿，键盘用户不掉到页面开头。
  useEffect(() => {
    if (!focusRestore.current || view === null) return
    const key = focusedDraftKey
    if (key === null) {
      focusRestore.current = false
      return
    }
    const frame = window.requestAnimationFrame(() => {
      const node = document.querySelector<HTMLTextAreaElement>(
        `textarea[data-draft-key="${CSS.escape(key)}"]`
      )
      // 这个范围里没有这条草稿的编辑器：保留待恢复标记，切回原来的范围时再试。
      if (node === null) return
      focusRestore.current = false
      const record = readDraft(key)
      // preventScroll：恢复焦点不该把刚恢复的列表位置又滚走。
      restoringFocus.current = true
      node.focus({ preventScroll: true })
      if (record !== null) {
        const start = Math.min(record.selectionStart, node.value.length)
        const end = Math.min(record.selectionEnd, node.value.length)
        node.setSelectionRange(start, end)
        writeDraft(key, { ...record, selectionStart: start, selectionEnd: end })
      }
      restoringFocus.current = false
    })
    return () => window.cancelAnimationFrame(frame)
  }, [scope, view])

  // 模块状态只作为离页后的恢复快照；真正的状态在 React 里，这份镜像跟着它同步。
  useEffect(() => {
    draftOpenKeys.clear()
    for (const key of openDrafts) draftOpenKeys.add(key)
  }, [openDrafts])

  // 切范围后回到这个范围上次的列表位置；正文没有被筛选掉的组时也停在原处。
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (container === null) return
    container.scrollTop = scrolledTo.get(
      `${view?.paper?.id ?? view?.article?.id ?? paperId ?? articleId ?? 'words'}:${scope}`
    ) ?? 0
  }, [scope])

  // 展开 / 收起其他语境后，让被点的那张卡停在原来的屏幕上。
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current
    if (anchor === null) return
    pendingAnchor.current = null
    const container = scrollRef.current
    if (container === null) return
    const element = container.querySelector<HTMLElement>(
      `[data-card-key="${CSS.escape(anchor.key)}"]`
    )
    if (element === null) return
    const top = element.getBoundingClientRect().top
    if (top !== anchor.top) container.scrollTop += top - anchor.top
  }, [othersOpen])

  // 切到本卷 / 本篇：只改地址里的范围，组件不重挂载，草稿与展开状态都还在。
  // 地址仍能刷新回到同一范围；不新增浏览历史。
  useEffect(() => {
    if (view === null) return
    if (scope === 'article' && view.article === null) {
      if (view.paper !== null) switchScope('paper')
      return
    }
    if (scope === 'paper' && view.paper === null) {
      switchScope('article')
    }
  }, [scope, view])

  function rememberScroll(): void {
    const container = scrollRef.current
    if (container !== null) scrolledTo.set(scrollKey(), container.scrollTop)
  }

  function fitScopeScroll(): void {
    const container = scrollRef.current
    if (container === null) return
    container.scrollTop = scrolledTo.get(scrollKey()) ?? 0
  }

  function scrollKey(): string {
    return `${view?.paper?.id ?? view?.article?.id ?? paperId ?? articleId ?? 'words'}:${scope}`
  }

  function switchScope(next: WordsScope): void {
    if (view === null) return
    if (next === 'paper' && view.paper === null) return
    if (next === 'article' && view.article === null) return
    rememberScroll()
    focusRestore.current = true
    if (next === 'paper' && view.paper !== null) {
      replaceRoute('reading', {
        paperId: view.paper.id,
        articleId: view.article?.id ?? null,
        words: true,
        wordsScope: 'paper',
        entrySentenceId,
        fromPaperId,
        searchParagraphId,
        searchSentenceOrdinal,
        searchQuery,
        readingFrom,
        wordsFrom: 'reader'
      })
      return
    }
    if (view.article === null) return
    if (view.paper !== null) {
      replaceRoute('reading', {
        paperId: view.paper.id,
        articleId: view.article.id,
        words: true,
        wordsScope: 'article',
        entrySentenceId,
        // 从「本卷」切到「本篇」说明这本书就是从卷进来的：回阅读页时给回卷入口。
        fromPaperId: view.paper.id,
        searchParagraphId,
        searchSentenceOrdinal,
        searchQuery,
        readingFrom,
        wordsFrom: 'reader'
      })
      return
    }
    replaceRoute('reading', {
      articleId: view.article.id,
      words: true,
      wordsScope: 'article',
      entrySentenceId,
      fromPaperId,
      searchParagraphId,
      searchSentenceOrdinal,
      searchQuery,
      readingFrom,
      wordsFrom: 'reader'
    })
  }

  function updateEntryEverywhere(entryId: string, update: (entry: EntrySummary) => EntrySummary): void {
    setView((current) =>
      current === null
        ? current
        : {
            ...current,
            entries: Object.fromEntries(
              Object.entries(current.entries).map(([id, entry]) =>
                id === entryId ? [id, update(entry)] : [id, entry]
              )
            )
          }
    )
  }

  function finishSaving(key: string): void {
    savingKeysRef.current.delete(key)
    setSavingKeys((current) => {
      if (!current.has(key)) return current
      const next = new Set(current)
      next.delete(key)
      return next
    })
  }

  /** 显式保存：只有这里会写学习内容；词典、起草、展开与切范围都不写。 */
  function saveDraft(key: string, entryId: string): void {
    const record = readDraft(key)
    const body = (record?.text ?? '').trim()
    if (record === null || body === '' || savingKeysRef.current.has(key)) return
    const revision = record.revision
    const token = pageToken.current
    savingKeysRef.current.add(key)
    setSavingKeys(new Set(savingKeysRef.current))
    setDraftErrors((current) => {
      if (current[key] === undefined) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    createLearningNote({ entryId, body }).then(
      (result) => {
        if (result.status === 'saved') {
          // 保存期间没有新输入才清空；后来改过的稿子仍留在框里。
          const cleared = draftAfterSave(readDraft(key), revision)
          if (cleared !== null) {
            writeDraft(key, cleared)
          }
          // 数据已经写进库：即使页面已经切走，也把这份草稿从模块状态里收干净，
          // 回来时不会把已保存的内容再当成未保存草稿。
          if (token !== pageToken.current) {
            finishSaving(key)
            return
          }
          finishSaving(key)
          if (cleared !== null) {
            setDrafts((current) => ({ ...current, [key]: cleared }))
            setOpenDrafts((current) => {
              if (!current.has(key)) return current
              const next = new Set(current)
              next.delete(key)
              return next
            })
          }
          setView((current) => (current === null ? current : markEntrySaved(current, entryId)))
          showToast({ message: '学习内容已保存。' })
          return
        }
        if (token !== pageToken.current) {
          finishSaving(key)
          return
        }
        finishSaving(key)
        if (result.status === 'rejected') {
          setDraftErrors((current) => ({
            ...current,
            [key]: result.reason === 'entry' ? '这个词条已经不在了。' : '学习内容不能是空的。'
          }))
          return
        }
        setDraftErrors((current) => ({
          ...current,
          [key]: '学习内容没有保存成功，再试一次。'
        }))
      },
      (failure: unknown) => {
        if (token !== pageToken.current) {
          finishSaving(key)
          return
        }
        finishSaving(key)
        setDraftErrors((current) => ({
          ...current,
          [key]: failureText(failure, '学习内容没有保存成功，再点一次保存。')
        }))
      }
    )
  }

  function setDraft(
    key: string,
    value: string,
    selection?: { start: number; end: number }
  ): void {
    const record = nextDraft(readDraft(key), value, selection)
    writeDraft(key, record)
    setDrafts((current) => ({ ...current, [key]: record }))
    setDraftErrors((current) => {
      if (current[key] === undefined) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function focusDraft(key: string, selection: { start: number; end: number } | null): void {
    focusedDraftKey = key
    if (restoringFocus.current) return
    if (selection === null) return
    const record = readDraft(key)
    if (record === null) return
    writeDraft(key, { ...record, selectionStart: selection.start, selectionEnd: selection.end })
  }

  function selectDraft(key: string, selection: { start: number; end: number }): void {
    const record = readDraft(key)
    if (record === null) return
    writeDraft(key, { ...record, selectionStart: selection.start, selectionEnd: selection.end })
  }

  function toggleDraftOpen(key: string): void {
    setOpenDrafts((current) => {
      const next = new Set(current)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  function toggleExpanded(key: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleOthers(key: string): void {
    const element = scrollRef.current?.querySelector<HTMLElement>(
      `[data-card-key="${CSS.escape(key)}"]`
    )
    if (element !== null && element !== undefined) {
      pendingAnchor.current = { key, top: element.getBoundingClientRect().top }
    }
    setOthersOpen((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /** 就地切换稍后看：同一个词条的所有出现一起更新，失败只提示不假成功。 */
  function toggleLater(entryId: string, mainForm: string, marked: boolean): void {
    void later.setLater(
      { entryId, mainForm, later: !marked },
      {
        failureMessage: '稍后看没有改成功，再试一次。',
        onSettled: ({ entryId: changedId, markedAt, notice }) => {
          if (!mounted.current) return
          updateEntryEverywhere(changedId, (entry) => ({ ...entry, laterMarkedAt: markedAt }))
          showToast({ message: notice })
        },
        onMissing: () => {
          if (mounted.current) showToast({ message: '这个词条已经不在了。', tone: 'error' })
        },
        onError: ({ message }) => {
          if (mounted.current) showToast({ message, tone: 'error' })
        }
      }
    )
  }

  /**
   * 从一处发起轻问：只把这一处与词条本身交给模型。
   * 选项 / 题干 / 词库项作为「摘录」带上，身分明写到出处行里；不默认带整卷。
   */
  function askFrom(occurrence: WordsOccurrence): void {
    if (view === null) return
    const entry = view.entries[occurrence.entryId]
    if (entry === undefined) return
    const wordItem: ThreadContextItem = {
      id: `word:${entry.id}`,
      kind: 'word',
      label: entry.mainForm,
      text: entry.mainForm,
      source: `已收 ${entry.sentenceCount} 条原句 · ${entry.articleCount} 篇`
    }
    if (occurrence.kind === 'sentence') {
      // 原句也整份替换材料：只带这个词与这一句，不沿用线程里以前加过的别的材料。
      drawer.openAsk({
        main: { kind: 'sentence', entrySentenceId: occurrence.id },
        contextItems: [
          wordItem,
          {
            id: `sentence:${occurrence.id}`,
            kind: 'sentence',
            label: occurrence.surface,
            text: occurrence.text,
            source: occurrence.sourceContext
          }
        ]
      })
      return
    }
    const unit = view.units.find((candidate) => candidate.unitId === occurrence.unitId)
    const source = [view.paper?.title ?? '', unit?.label ?? '', occurrence.sourceLabel]
      .filter((part) => part !== '')
      .join(' · ')
    const occurrenceItem: ThreadContextItem = {
      id: `paper-source:${occurrence.id}`,
      kind: 'excerpt',
      label: occurrence.sourceLabel,
      text: occurrence.text,
      source
    }
    drawer.openAsk({
      main: { kind: 'entry', entryId: entry.id },
      contextItems: [wordItem, occurrenceItem]
    })
  }

  /**
   * 打包问模型：筛选与组线程都由主进程按本文原句完成，界面只负责回执。
   * 这个入口只在本篇范围出现；本卷范围逐处轻问，不把整卷塞给模型。
   */
  function packUnorganized(): void {
    if (view?.article === null || view?.article === undefined || packing) return
    const articleIdValue = view.article.id
    const controller = new AbortController()
    packAbort.current?.abort()
    packAbort.current = controller
    setPacking(true)
    void openArticlePackThread(articleIdValue, {
      signal: controller.signal,
      onCreated: (created) => {
        const message =
          created.omittedCount > 0
            ? `已带上前 ${created.packedCount} 个词，还有 ${created.omittedCount} 个没带上。`
            : `已带上 ${created.packedCount} 个词，去对话页接着问。`
        window.setTimeout(() => showToast({ message }), 0)
      }
    }).then((result) => {
      if (controller.signal.aborted) return
      if (mounted.current) setPacking(false)
      if (result === null) {
        if (getChatStore().error !== null) {
          showToast({
            message: getChatStore().error ?? '没能把本篇的词打包问模型，再试一次。',
            tone: 'error'
          })
        }
        return
      }
      if (result.status === 'created') return
      if (result.status === 'empty') {
        showToast({
          message:
            result.reason === 'all-organized'
              ? '本篇的拾词都已整理好学习内容，不用再打包了。'
              : '本篇还没有拾词，先在正文里圈几个词。'
        })
        return
      }
      showToast({ message: '这篇文章已经不在库里了。', tone: 'error' })
    })
  }

  /** 收回已读完：清完成标记后按主进程返回的真实进度重画，不做乐观更新。 */
  function cancelCompletion(): void {
    const article = view?.article
    if (article === null || article === undefined || cancelling) return
    const token = pageToken.current
    setCancelling(true)
    setCancelError(null)
    uncompleteArticleReading(article.id).then(
      (result) => {
        if (token !== pageToken.current) return
        if (result.status === 'missing') {
          forgetLibraryArticle(article.id)
          replaceRoute('library')
          return
        }
        setCancelling(false)
        setView((current) =>
          current === null || current.article === null
            ? current
            : {
                ...current,
                article: { ...current.article, progress: result.progress }
              }
        )
        showToast({ message: '已收回「已读完」，阅读位置和已收词条都还在。' })
      },
      (failure: unknown) => {
        if (token !== pageToken.current) return
        setCancelling(false)
        setCancelError(failureText(failure, '没有收回「已读完」，再试一次。'))
      }
    )
  }

  /**
   * 留在统一外壳里的整理工作台：顶栏只保留显式的「回到阅读」，不再有返回箭头；
   * 换页走左侧全局栏。本卷回整卷，本篇回这一篇；读完 / 收回已读完只在本篇出现。
   */
  function backToReading(): void {
    if (view === null) {
      navigate('library')
      return
    }
    if (scope === 'paper' && view.paper !== null) {
      navigate('reading', { paperId: view.paper.id, readingFrom })
      return
    }
    if (view.article !== null) {
      navigate('reading', {
        articleId: view.article.id,
        entrySentenceId,
        readingFrom,
        fromPaperId,
        searchParagraphId,
        searchSentenceOrdinal,
        searchQuery
      })
      return
    }
    if (view.paper !== null) {
      navigate('reading', { paperId: view.paper.id, readingFrom })
      return
    }
    navigate('library')
  }

  const groups = useMemo<CardGroup[]>(() => {
    if (view === null) return []
    return buildGroups(view, scope)
  }, [view, scope])

  const counts = view === null ? null : scopeCounts(view, scope)
  const hasPaperText = useMemo(() => {
    if (view === null) return false
    const source = scope === 'paper' ? allOccurrences(view.units) : allOccurrences(view.articleGroups)
    return source.some((occurrence) => occurrence.kind === 'paper')
  }, [view, scope])
  const summary =
    counts === null
      ? ''
      : wordsSummaryText({
          entryCount: counts.entryCount,
          occurrenceCount: counts.occurrenceCount,
          hasPaperText
        })

  /**
   * 本篇还没整理学习内容的词条数（去重）；只用于提示，真正筛选在主进程。
   * 打包沿用「正文原句」口径：题目、选项里才收的词没有整句可带，不混进这个数字。
   */
  const unorganizedCount = useMemo(() => {
    if (view === null) return 0
    const ids = new Set<string>()
    for (const group of view.articleGroups) {
      for (const occurrence of group.occurrences) {
        if (occurrence.kind !== 'sentence') continue
        const entry = view.entries[occurrence.entryId]
        if (entry !== undefined && entry.noteCount === 0) ids.add(entry.id)
      }
    }
    return ids.size
  }, [view])

  const articleHasSentenceWords = useMemo(
    () =>
      view !== null &&
      view.articleGroups.some((group) =>
        group.occurrences.some((occurrence) => occurrence.kind === 'sentence')
      ),
    [view]
  )
  const articleHasPaperWords = useMemo(
    () =>
      view !== null &&
      view.articleGroups.some((group) =>
        group.occurrences.some((occurrence) => occurrence.kind === 'paper')
      ),
    [view]
  )

  /**
   * 有旧学习内容、但新收的正文语境还没整理过的词条数。打包按「词条有没有
   * 学习内容」筛，和卡片逐处显示的「这一处已整理」不是同一口径，需要说清。
   */
  const staleContextCount = useMemo(() => {
    if (view === null) return 0
    const ids = new Set<string>()
    for (const group of view.articleGroups) {
      for (const occurrence of group.occurrences) {
        if (occurrence.kind !== 'sentence' || occurrence.organized) continue
        const entry = view.entries[occurrence.entryId]
        if (entry !== undefined && entry.noteCount > 0) ids.add(entry.id)
      }
    }
    return ids.size
  }, [view])

  const articleCompleted = view?.article?.progress.state === 'completed'
  const articleVisible = view?.article !== null && view?.article !== undefined
  const paperVisible = view?.paper !== null && view?.paper !== undefined
  const title =
    scope === 'paper'
      ? (view?.paper?.title ?? '本卷选词')
      : (view?.article?.title ?? '本篇选词')
  const scopeLabel = scope === 'paper' ? '本卷选词' : '本篇选词'

  if (view === null && error === null) {
    return showLoading ? (
      <div
        className="reading reading-words"
        data-article-words="true"
        data-words-workbench="true"
        data-words-scope={scope}
      >
        <div className="reading-stage">
          <div className="reading-scroll">
            <div className="reading-sheet article-words-sheet">
              <p className="empty-line" aria-busy="true">
                正在读集中整理…
              </p>
            </div>
          </div>
        </div>
      </div>
    ) : null
  }

  // data-article-words 是 #82 起的老测试钩子；集中整理新用例认 data-words-workbench。
  return (
    <div
      className="reading reading-words stage-enter"
      data-article-words="true"
      data-words-workbench="true"
      data-words-scope={scope}
      data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
    >
      <header className="reading-bar">
        <div className="reading-bar-text">
          <h1 className="reading-bar-title">{title}</h1>
          <p className="reading-bar-line">
            <span className="reading-bar-meta">{scopeLabel}</span>
            {scope === 'paper' ? null : (
              <span className="reading-bar-meta">
                {view?.articleUnitId === null ? '独立文章' : '正文与所属题目'}
              </span>
            )}
          </p>
        </div>
        <div className="reading-bar-actions">
          {view === null ? null : (
            <>
              <div className="words-scope-switch" role="group" aria-label="整理范围">
                <button
                  type="button"
                  aria-pressed={scope === 'paper'}
                  disabled={!paperVisible}
                  onClick={() => switchScope('paper')}
                >
                  本卷选词
                </button>
                <button
                  type="button"
                  aria-pressed={scope === 'article'}
                  disabled={!articleVisible}
                  onClick={() => switchScope('article')}
                >
                  本篇选词
                </button>
              </div>
              <span className="article-words-summary">{summary}</span>
              {scope === 'article' && articleCompleted ? (
                <span className="article-words-completed">已读完</span>
              ) : null}
              {scope === 'article' && articleCompleted ? (
                <button
                  type="button"
                  className="reading-tool"
                  disabled={cancelling}
                  onClick={cancelCompletion}
                >
                  {cancelling ? '正在收回…' : '取消已读完'}
                </button>
              ) : null}
              <button type="button" className="reading-tool" onClick={backToReading}>
                回到阅读
              </button>
            </>
          )}
        </div>
      </header>

      {cancelError === null ? null : (
        <ErrorBlock
          className="article-words-cancel-error"
          message={cancelError}
          actionLabel="再收回一次"
          onAction={cancelCompletion}
        />
      )}

      <div
        className="reading-stage"
        data-drawer={drawer.panel !== null || drawer.openingAsk ? 'true' : 'false'}
      >
        <div
          ref={scrollRef}
          className="reading-scroll"
          onScroll={() => {
            const container = scrollRef.current
            if (container !== null) scrolledTo.set(scrollKey(), container.scrollTop)
          }}
        >
          <div className="reading-sheet article-words-sheet">
            {error !== null ? (
              <ErrorBlock
                message={error}
                actionLabel="再读一次"
                onAction={() => setReloadToken((token) => token + 1)}
              />
            ) : view === null ? null : groups.length === 0 ? (
              <div className="article-words-empty">
                <p className="eyebrow">{scope === 'paper' ? '本卷还没收词' : '本篇还没收词'}</p>
                <h2 className="article-words-empty-title">
                  {scope === 'paper' ? '先在卷面里圈下想学的词' : '先读一篇，圈下想学的词'}
                </h2>
                <p className="empty-line">
                  {scope === 'paper'
                    ? '在正文、题干、选项或词库里圈一个词或短语，它就会按章节收在这里。'
                    : '在正文或题目里圈一个词或短语，它就会按段落收在这里。'}
                </p>
                <button type="button" className="button button-primary" onClick={backToReading}>
                  回到阅读
                </button>
              </div>
            ) : (
              <div className="article-words-workbench">
                {scope === 'article' && view.article !== null && articleHasSentenceWords ? (
                  <section className="article-words-pack" aria-label="打包问模型">
                    <p className="article-words-pack-hint">
                      {unorganizedCount === 0
                        ? articleHasPaperWords
                          ? '本篇正文的拾词都已整理好学习内容。'
                          : '本篇的拾词都已整理好学习内容。'
                        : articleHasPaperWords
                          ? `正文还有 ${unorganizedCount} 个词没有学习内容。`
                          : `还有 ${unorganizedCount} 个词没有学习内容。`}
                    </p>
                    {staleContextCount === 0 ? null : (
                      <p className="article-words-pack-note">
                        按词条统计；另有 {staleContextCount} 个词的新语境还没整理，
                        可在卡片上逐处问模型。
                      </p>
                    )}
                    <button
                      type="button"
                      className="button button-primary article-words-pack-button"
                      disabled={packing}
                      onClick={packUnorganized}
                    >
                      {packing ? '正在打包…' : '把本篇未整理的词打包问模型'}
                    </button>
                  </section>
                ) : null}
                <ol className="article-words-paragraphs">
                  {groups.map((group) => (
                    <li
                      key={group.id}
                      className="article-words-paragraph"
                      data-group-id={group.id}
                      data-unit-id={group.unitId}
                      data-group-kind={group.kind}
                    >
                      <h2 className="article-words-paragraph-head">
                        <span className="article-words-paragraph-label">{group.label}</span>
                        <span className="article-words-paragraph-count">{group.meta}</span>
                      </h2>
                      <ul className="article-words-entries">
                        {group.cards.map((card) => {
                          const instanceKey = `${group.id}:${card.key}`
                          const storedDraft = readDraft(card.key)
                          return (
                            <WordsEntryCard
                              key={instanceKey}
                              cardKey={card.key}
                              instanceKey={instanceKey}
                              entry={card.entry}
                              occurrences={card.occurrences}
                              others={card.others}
                              othersScopeLabel={view.paper === null ? '本篇' : '本卷'}
                              othersOpen={othersOpen.has(instanceKey)}
                              // 同一个词条在同一单元里的几处共用词典与草稿展开状态。
                              expanded={expanded.has(card.key)}
                              draft={drafts[card.key]?.text ?? ''}
                              draftOpen={openDrafts.has(card.key)}
                              draftSelection={{
                                start: storedDraft?.selectionStart ?? 0,
                                end: storedDraft?.selectionEnd ?? 0
                              }}
                              draftError={draftErrors[card.key] ?? null}
                              saving={savingKeys.has(card.key)}
                              laterBusy={later.busyEntryId === card.entry.id}
                              onToggle={() => toggleExpanded(card.key)}
                              onToggleOthers={() => toggleOthers(instanceKey)}
                              onToggleDraft={() => toggleDraftOpen(card.key)}
                              onDraftChange={(value, selection) =>
                                setDraft(card.key, value, selection)
                              }
                              onDraftFocus={(selection) => focusDraft(card.key, selection)}
                              onDraftSelection={(selection) => selectDraft(card.key, selection)}
                              onSave={() => saveDraft(card.key, card.entryId)}
                              onAsk={askFrom}
                              onToggleLater={() =>
                                toggleLater(
                                  card.entry.id,
                                  card.entry.mainForm,
                                  card.entry.laterMarkedAt !== null
                                )
                              }
                              onOpenEntry={() =>
                                navigate('entries', { entryId: card.entry.id })
                              }
                            />
                          )
                        })}
                      </ul>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>

        <SlideDrawer
          open={drawer.panel !== null}
          className="reading-drawer-shell"
          exitDurationMs={320}
          onExitComplete={drawer.clearRendered}
        >
          {drawer.renderedPanel === null ? null : (
            <ReadingDrawer
              title={title}
              tabs={[{ id: 'ask', label: '轻问' }]}
              active={drawer.panel ?? drawer.renderedPanel ?? 'ask'}
              onSelect={drawer.select}
              onClose={drawer.close}
              allowCloseOnEscape
              panels={{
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
                    allowCloseOnEscape
                  />
                )
              }}
            />
          )}
        </SlideDrawer>
      </div>
    </div>
  )
}
