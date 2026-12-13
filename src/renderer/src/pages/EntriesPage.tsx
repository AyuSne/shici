import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  EntryListResult,
  EntryPage,
  EntryPaperOccurrence,
  EntryRelinkPending,
  EntrySentence
} from '../../../shared/entries'
import {
  dismissEntryRelink,
  deleteEntryPaperSource,
  deleteEntrySentence,
  loadEntryList,
  loadEntryPage,
  relinkEntryRequest,
  reselectEntryPaperSource,
  restoreEntryPaperSource,
  restoreEntrySentence
} from '../api'
import { getChatStore, openGroupThread, openThreadForMain } from '../chat/store'
import { ErrorBlock } from '../components/error-block'
import { Icon } from '../components/icons'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { showToast } from '../components/toast-store'
import { isDictionarySettled, useDictionaryLookup } from '../dictionary/lookup'
import { dictionaryGlanceOf } from '../dictionary/presentation'
import { EntryList, type EntryFilter, type EntrySort } from '../entries/entry-list'
import {
  deleteLastPaperSourceText,
  deleteLastSentenceText,
  entryHeadlineText
} from '../entries/format'
import { nextEntryId } from '../entries/keyboard'
import {
  entryLayoutForWidth,
  nextRailOpenOnEntrySelect,
  type EntryLayout
} from '../entries/layout'
import { NoteRail } from '../entries/note-rail'
import {
  selectionBlockedText,
  toggleEntrySelection
} from '../entries/selection'
import { SentenceRow } from '../entries/sentence-row'
import { PaperSourceRow } from '../entries/paper-source-row'
import { RelinkRow } from '../entries/relink-row'
import { failureText } from '../errors'
import { laterToggleLabel } from '../later/format'
import { useLaterMark } from '../later/use-later-mark'
import { navigate, replaceRoute } from '../navigate'
import {
  entriesViewState,
  entryScrollTop,
  updateEntriesViewState,
  updateEntryScrollTop
} from '../view-state'

const LEARNING_RAIL_ID = 'entries-learning-rail'

/**
 * 词条页：左列表、中原句、右学习内容。打开词条先看到原句，右栏默认收窄。
 * 原句按文章分组，组内按句序；每条能回到原文、重新圈定、拆到别的词条或删除。
 */
export function EntriesPage({
  entryId,
  entrySentenceId,
  entryPaperSourceId = null,
  noteId = null,
  focusRevision = 0
}: {
  entryId: string | null
  entrySentenceId: string | null
  /** 从全局搜索或词条页跳回来时要定位的卷面出处。 */
  entryPaperSourceId?: string | null
  /** 从全局搜索点进来的学习内容：打开右栏并定位到那一条。 */
  noteId?: string | null
  /** 显式点搜索结果时递增；同 hash 时也用它重新打开右栏、滚回目标。 */
  focusRevision?: number
}) {
  const [listing, setListing] = useState<EntryListResult | null>(null)
  const [allEntries, setAllEntries] = useState<EntryListResult | null>(null)
  // 选中的词条只有路由这一个真源：左栏点击与全局搜索跳转都先改地址，
  // 再由 entryId 决定打开哪一条，避免页面内再维护一份会互相写回的 selectedId。
  const selectedId = entryId
  const [page, setPage] = useState<EntryPage | null>(null)
  const [query, setQuery] = useState(() => entriesViewState().query)
  const [sort, setSort] = useState<EntrySort>(() => entriesViewState().sort)
  const [filter, setFilter] = useState<EntryFilter>(() => entriesViewState().filter)
  const [railOpen, setRailOpen] = useState(false)
  // 先按抽屉渲染；首帧布局后按真实容器宽度决定是否内联，避免宽窗口闪一下覆盖层。
  const [layout, setLayout] = useState<EntryLayout>('drawer')
  const [listError, setListError] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<EntrySentence | null>(null)
  const [confirmDeletePaper, setConfirmDeletePaper] = useState<EntryPaperOccurrence | null>(null)
  const [reselectPaperId, setReselectPaperId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [relinkingId, setRelinkingId] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  // 多选只是这一页的临时动作，不写进浏览状态仓：取消或离开页面就没了。
  const [selectedEntryIds, setSelectedEntryIds] = useState<readonly string[]>([])
  const [selectionHint, setSelectionHint] = useState<string | null>(null)
  const [startingGroup, setStartingGroup] = useState(false)
  const [entered, setEntered] = useState(false)
  const [entrySwitchCount, setEntrySwitchCount] = useState(0)
  const later = useLaterMark()

  const initialReady =
    listError !== null ||
    (listing !== null && (selectedId === null || page !== null || pageError !== null))
  useEffect(() => {
    if (initialReady && !entered) setEntered(true)
  }, [initialReady, entered])
  const ready = entered || initialReady
  const showLoading = useDelayedLoading(!ready)

  const listRequest = useRef(0)
  const pageRequest = useRef(0)
  /** 这一页发起的组词请求；取消选择或离开页面时中止它的界面生命周期。 */
  const groupRequest = useRef<AbortController | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const restoredScroll = useRef(false)
  /**
   * 这次搜索定位已经执行过；用户自己收起后，普通刷新不重新弹开。
   * 点同一条结果会带新的 focusRevision，才允许再执行一次。
   */
  const lastNoteFocus = useRef<{ noteId: string; revision: number } | null>(null)
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const previousEntryIdRef = useRef(entryId)
  const mountedRef = useRef(true)
  const dictionaryState = useDictionaryLookup(page?.entry.mainForm ?? null)
  const dictionaryGlance = dictionaryGlanceOf(dictionaryState.lookup)
  const dictionarySettled = isDictionarySettled(
    dictionaryState,
    page?.entry.mainForm ?? null
  )

  /** 迟到的异步回复只有在页面还挂着、且用户仍停在发起操作的词条上才改界面。 */
  function isCurrentEntry(id: string): boolean {
    return mountedRef.current && selectedIdRef.current === id
  }

  // 只看这一页真实拿到的容器宽度：全局栏、页面留白与滚动条都已经扣掉。
  // 容器变宽到三栏预算才内联，否则右栏是覆盖抽屉，绝不再把中栏挤窄。
  useLayoutEffect(() => {
    const node = rootRef.current
    if (node === null) return
    const apply = (availableWidth: number): void => {
      setLayout(entryLayoutForWidth(availableWidth))
    }
    apply(node.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry !== undefined) apply(entry.contentRect.width)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [ready])

  const toggleRail = useCallback((): void => {
    setRailOpen((open) => !open)
  }, [])
  const closeRail = useCallback((): void => {
    setRailOpen(false)
  }, [])

  useLayoutEffect(() => {
    const node = rootRef.current?.closest('main')
    if (!node) return
    restoredScroll.current = false
    const remember = (): void => {
      if (restoredScroll.current) updateEntryScrollTop(selectedId, node.scrollTop)
    }
    node.addEventListener('scroll', remember)
    return () => {
      remember()
      node.removeEventListener('scroll', remember)
    }
  }, [selectedId, ready])

  useLayoutEffect(() => {
    if (!ready || restoredScroll.current) return
    if (selectedId !== null && (page?.entry.id !== selectedId || !dictionarySettled)) return
    // 带原句的跳转应定位该句，不能让稍后返回的列表再覆盖这个位置。
    if (selectedId === entryId && entrySentenceId !== null) {
      restoredScroll.current = true
      return
    }
    if (listing === null) return
    const node = rootRef.current?.closest('main')
    if (!node) return
    node.scrollTop = entryScrollTop(selectedId)
    restoredScroll.current = true
  }, [dictionarySettled, entryId, entrySentenceId, listing, page, selectedId, ready])

  // 从全局搜索点学习内容命中：右栏（窄屏是覆盖抽屉）自动打开并定位到那一条。
  // 同一条结果再点一次也带新的 focusRevision：收起后要重新打开，不能因为 hash 没变就失效。
  useEffect(() => {
    if (noteId === null) {
      lastNoteFocus.current = null
      return
    }
    if (page === null || page.entry.id !== entryId) return
    if (!page.notes.some((note) => note.id === noteId)) return
    const previous = lastNoteFocus.current
    if (previous?.noteId === noteId && previous.revision === focusRevision) return
    lastNoteFocus.current = { noteId, revision: focusRevision }
    setRailOpen(true)
  }, [noteId, entryId, page, focusRevision])

  useEffect(() => {
    const sequence = listRequest.current + 1
    listRequest.current = sequence
    setListError(null)
    loadEntryList({ query, sort, filter }).then(
      (value) => {
        if (sequence !== listRequest.current) return
        setListing(value)
        setListError(null)
      },
      (error: unknown) => {
        if (sequence === listRequest.current) {
          setListError(failureText(error, '词条列表没有读出来。'))
        }
      }
    )
  }, [query, sort, filter, reloadToken])

  useEffect(() => {
    let active = true
    loadEntryList({}).then(
      (value) => {
        if (active) setAllEntries(value)
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [reloadToken])

  // 打开当前路由指向的词条。地址是唯一真源，这里不再回写路由：
  // 左栏点击先 replace 到新词条，页面级搜索跳转保留自己的历史，两边都不会互相改写。
  useEffect(() => {
    if (selectedId === null) {
      pageRequest.current += 1
      setPage(null)
      setPageError(null)
      return
    }
    const sequence = pageRequest.current + 1
    pageRequest.current = sequence
    setPageError(null)
    loadEntryPage(selectedId).then(
      (value) => {
        if (sequence !== pageRequest.current) return
        if (value === null) {
          setPage(null)
          setPageError('这个词条已经不在了。')
          return
        }
        setPage(value)
      },
      (error: unknown) => {
        if (sequence === pageRequest.current) {
          setPage(null)
          setPageError(failureText(error, '这个词条没有读出来。'))
        }
      }
    )
  }, [selectedId, reloadToken])

  useEffect(() => {
    if (previousEntryIdRef.current === entryId) return
    previousEntryIdRef.current = entryId
    setEntrySwitchCount((count) => count + 1)
    if (noteId === null) {
      setRailOpen((open) => nextRailOpenOnEntrySelect(open, layoutRef.current))
    }
  }, [entryId, noteId])

  useEffect(() => {
    if (
      page === null ||
      page.entry.id !== entryId ||
      entrySentenceId === null ||
      !dictionarySettled
    ) {
      return
    }
    const frame = window.requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('.entry-sentence'))
        .find((item) => item.dataset.entrySentenceId === entrySentenceId)
      row?.scrollIntoView({ block: 'center' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [dictionarySettled, entryId, entrySentenceId, focusRevision, page])

  // 卷面出处跳转：滚到那一条，并清掉别的词条留下的重新圈定状态。
  useEffect(() => {
    setReselectPaperId(null)
    if (page === null || page.entry.id !== entryId || entryPaperSourceId === null) return
    const frame = window.requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('.entry-paper-source'))
        .find((item) => item.dataset.entryPaperSourceId === entryPaperSourceId)
      row?.scrollIntoView({ block: 'center' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [entryId, entryPaperSourceId, focusRevision, page])

  useEffect(() => {
    if (hint === null) return
    showToast({ message: hint })
    setHint(null)
  }, [hint])

  // 左栏 ↑/↓ 翻阅：最后一条/第一条停住；焦点在输入框、下拉或弹层里时不拦截。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return
      }
      const target = event.target instanceof Element ? event.target : null
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
        )
      ) {
        return
      }
      const ids = (listing?.entries ?? []).map((entry) => entry.id)
      const next = nextEntryId(ids, selectedId, event.key === 'ArrowDown' ? 'down' : 'up')
      if (next === null) return
      event.preventDefault()
      if (next !== selectedId) selectEntry(next)
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(`[data-entry-row-id="${next}"]`)
          ?.scrollIntoView({ block: 'nearest' })
      })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [listing, selectedId])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      groupRequest.current?.abort()
      groupRequest.current = null
    }
  }, [])

  function refresh(message?: string): void {
    setActionError(null)
    setReloadToken((token) => token + 1)
    if (message !== undefined) {
      setHint(message)
    }
  }

  function selectEntry(id: string): void {
    // 左栏选择是页面内换对象：替换地址，不新增历史；
    // 宽屏三栏保持右栏展开态方便连续看词典，窄屏抽屉则顺手收起。
    replaceRoute('entries', { entryId: id })
    setRailOpen((open) => nextRailOpenOnEntrySelect(open, layoutRef.current))
    setActionError(null)
    setConfirmDelete(null)
  }

  /** 多选按词条 id 记；第 21 个被拦下时留一句明确提示，已选内容不动。 */
  function toggleSelected(id: string): void {
    const next = toggleEntrySelection(selectedEntryIds, id)
    if (next.blocked) {
      setSelectionHint(selectionBlockedText())
      return
    }
    setSelectedEntryIds(next.ids)
    setSelectionHint(null)
  }

  function clearSelection(): void {
    // 取消选择同时作废还在等主进程回复的组词请求；用户可以立刻重新选词开始。
    groupRequest.current?.abort()
    groupRequest.current = null
    setStartingGroup(false)
    setSelectedEntryIds([])
    setSelectionHint(null)
  }

  /** 「用这些词学习」：一次新开一条对话，不复用已有的空白或组词对话。 */
  async function startGroup(): Promise<void> {
    if (selectedEntryIds.length === 0 || startingGroup) return
    const controller = new AbortController()
    groupRequest.current?.abort()
    groupRequest.current = controller
    setStartingGroup(true)
    setActionError(null)
    setSelectionHint(null)
    const opened = await openGroupThread(selectedEntryIds, { signal: controller.signal })
    // 取消、离开或后来的尝试已经接管了这次动作：旧回复连页面状态都不碰。
    if (groupRequest.current !== controller) return
    groupRequest.current = null
    if (!controller.signal.aborted && opened === null && getChatStore().error !== null) {
      setSelectionHint(getChatStore().error ?? '没能用这些词开对话，再试一次。')
    }
    if (!controller.signal.aborted) setStartingGroup(false)
  }

  function openReading(sentence: EntrySentence, reselect: boolean): void {
    navigate('reading', {
      articleId: sentence.articleId,
      entrySentenceId: sentence.id,
      readingFrom: 'entries',
      reselect
    })
  }

  /** 卷面出处的「回到原文」：打开所属单元的独立视图，并把目标高亮在题干、选项或词库项上。 */
  function openPaperSource(occurrence: EntryPaperOccurrence): void {
    navigate('reading', {
      paperId: occurrence.paperId,
      paperUnitId: occurrence.unitId,
      paperUnitStandalone: true,
      entryPaperSourceId: occurrence.id,
      readingFrom: 'entries'
    })
  }

  async function removePaperSource(occurrence: EntryPaperOccurrence): Promise<void> {
    if (deleting) return
    const entryId = page?.entry.id ?? null
    const mainForm = page?.entry.mainForm ?? '这个词条'
    setDeleting(true)
    setActionError(null)
    try {
      const result = await deleteEntryPaperSource(occurrence.id)
      const stillHere = entryId !== null && isCurrentEntry(entryId)
      if (result.status === 'missing') {
        if (stillHere) {
          setActionError('这条卷面出处已经不在了。')
          setConfirmDeletePaper(null)
          refresh()
        }
        return
      }
      if (result.entryDeleted || result.entry === null) {
        if (stillHere) {
          setHint(`出处与「${mainForm}」已删除。`)
          setConfirmDeletePaper(null)
          setPage(null)
          setRailOpen(false)
          replaceRoute('entries')
          refresh()
        } else if (mountedRef.current) {
          refresh()
        }
        return
      }
      if (stillHere) {
        setConfirmDeletePaper(null)
        if (result.snapshot === undefined) {
          refresh('出处已删除。')
          return
        }
        const snapshot = result.snapshot
        showToast({
          message: '出处已删除。',
          action: {
            label: '撤销',
            run: async () => {
              const restored = await restoreEntryPaperSource(snapshot)
              if (restored.status !== 'restored') {
                throw new Error('restore rejected')
              }
              refresh()
            },
            failureMessage: '撤销没有完成，出处或卷面可能已被改动，再试一次。'
          }
        })
        refresh()
      } else if (mountedRef.current) {
        refresh()
      }
    } catch (error) {
      if (entryId === null || isCurrentEntry(entryId)) setActionError(failureText(error))
    } finally {
      setDeleting(false)
    }
  }

  /** 把一处待重新关联的旧出处接回用户确认的位置；接回后仍是原来那一处，不多计。 */
  async function relinkPending(
    pending: EntryRelinkPending,
    candidateId: string,
    start: number,
    end: number
  ): Promise<void> {
    if (relinkingId !== null) return
    const entryId = page?.entry.id ?? null
    setRelinkingId(pending.id)
    setActionError(null)
    try {
      const result = await relinkEntryRequest({
        pendingId: pending.id,
        candidateId,
        start,
        end
      })
      const stillHere = entryId !== null && isCurrentEntry(entryId)
      if (result.status === 'relinked') {
        if (stillHere) refresh('已接回原处，原来的词形与收集时间都保留。')
        else if (mountedRef.current) refresh()
        return
      }
      if (result.status === 'missing') {
        if (stillHere) {
          setActionError('这条待重新关联的记录已经不在了。')
          refresh()
        }
        return
      }
      if (stillHere) {
        setActionError(
          result.reason === 'candidate'
            ? '这一版卷面又变过了，候选位置已对不上；请刷新后重新确认。'
            : result.reason === 'entry'
              ? '词条已经不在了，无法接回。'
              : '这个位置不能接回，请换一个候选位置。'
        )
      }
    } catch (error) {
      if (entryId === null || isCurrentEntry(entryId)) setActionError(failureText(error))
    } finally {
      setRelinkingId(null)
    }
  }

  /** 取消一处待重新关联：只丢旧出处快照，词条与学习内容保留。 */
  async function dismissRelink(pending: EntryRelinkPending): Promise<void> {
    if (relinkingId !== null) return
    const entryId = page?.entry.id ?? null
    setRelinkingId(pending.id)
    setActionError(null)
    try {
      const result = await dismissEntryRelink(pending.id)
      const stillHere = entryId !== null && isCurrentEntry(entryId)
      if (result.status === 'dismissed') {
        if (stillHere) refresh('已取消这条旧出处；词条与学习内容都还在。')
        else if (mountedRef.current) refresh()
      } else if (stillHere) {
        refresh()
      }
    } catch (error) {
      if (entryId === null || isCurrentEntry(entryId)) setActionError(failureText(error))
    } finally {
      setRelinkingId(null)
    }
  }

  function requestDeletePaperSource(occurrence: EntryPaperOccurrence): void {
    if (page === null) return
    if (
      page.entry.sentenceCount + page.entry.paperCount <= 1 &&
      page.entry.pendingCount === 0
    ) {
      setConfirmDeletePaper(occurrence)
      return
    }
    void removePaperSource(occurrence)
  }

  async function reselectPaperSource(
    occurrence: EntryPaperOccurrence,
    start: number,
    end: number
  ): Promise<void> {
    try {
      const result = await reselectEntryPaperSource({
        entryPaperSourceId: occurrence.id,
        start,
        end
      })
      if (result.status === 'missing') {
        setActionError('这一版卷面里找不到这段文字了，旧出处仍保留。')
        return
      }
      if (result.status === 'rejected') {
        setActionError(
          result.reason === 'empty'
            ? '圈中的内容不算一个词，再圈一次试试。'
            : '圈中的范围不在这一段卷面里，再圈一次试试。'
        )
        return
      }
      setReselectPaperId(null)
      refresh(`已重新圈定为「${result.paper.surface}」。`)
    } catch (error) {
      setActionError(failureText(error))
    }
  }

  async function removeSentence(sentence: EntrySentence): Promise<void> {
    if (deleting) return
    // 删除已发出后用户可能切页或切词条；迟到的成功回复只更新仍相关的那一页。
    const entryId = page?.entry.id ?? null
    const mainForm = page?.entry.mainForm ?? '这个词条'
    setDeleting(true)
    setActionError(null)
    try {
      const result = await deleteEntrySentence(sentence.id)
      const stillHere = entryId !== null && isCurrentEntry(entryId)
      if (result.status === 'missing') {
        if (stillHere) {
          setActionError('这条原句已经不在了。')
          setConfirmDelete(null)
          refresh()
        }
        return
      }
      if (result.entryDeleted || result.entry === null) {
        if (stillHere) {
          setHint(`原句与「${mainForm}」已删除。`)
          setConfirmDelete(null)
          setPage(null)
          setRailOpen(false)
          replaceRoute('entries')
          refresh()
        } else if (mountedRef.current) {
          // 用户已经选了另一条词条：只刷新列表，不把地址或选中拉回空页。
          refresh()
        }
        return
      }
      if (stillHere) {
        setConfirmDelete(null)
        if (result.snapshot === undefined) {
          refresh('原句已删除。')
          return
        }
        const snapshot = result.snapshot
        // 顶部 Toast 是唯一的 5 秒计时器：撤销成功才重读当前页，切走也不拉回。
        showToast({
          message: '原句已删除。',
          action: {
            label: '撤销',
            run: async () => {
              const restored = await restoreEntrySentence(snapshot)
              if (restored.status !== 'restored') {
                throw new Error('restore rejected')
              }
              // 只重读列表与当前选中的词条；用户已切走时不改地址、不拉回原词条。
              refresh()
            },
            failureMessage: '撤销没有完成，原句可能已被改动，再试一次。'
          }
        })
        refresh()
      } else if (mountedRef.current) {
        refresh()
      }
    } catch (error) {
      if (entryId === null || isCurrentEntry(entryId)) setActionError(failureText(error))
    } finally {
      setDeleting(false)
    }
  }

  function requestDelete(sentence: EntrySentence): void {
    if (page === null) return
    if (
      page.entry.sentenceCount + page.entry.paperCount <= 1 &&
      page.entry.pendingCount === 0
    ) {
      setConfirmDelete(sentence)
      return
    }
    void removeSentence(sentence)
  }

  /** 当前词条已不存在：还停在它上面才退回空词条页；已经切走就只刷新列表。 */
  function entryGone(entryId: string): void {
    if (!mountedRef.current) return
    if (selectedIdRef.current !== entryId) {
      refresh()
      return
    }
    setPage(null)
    setRailOpen(false)
    replaceRoute('entries')
    refresh()
  }

  /** 词条页上的「稍后看」：状态只改独立标记，原句、学习内容与收集时间都不动。 */
  function toggleLater(): void {
    if (page === null) return
    const { id, mainForm, laterMarkedAt } = page.entry
    const next = laterMarkedAt === null
    void later.setLater(
      { entryId: id, mainForm, later: next },
      {
        failureMessage: '稍后看没有改成功，再试一次。',
        onSettled: ({ entryId, markedAt, notice }) => {
          setPage((current) =>
            current !== null && current.entry.id === entryId
              ? { ...current, entry: { ...current.entry, laterMarkedAt: markedAt } }
              : current
          )
          // 只在用户还停在这条词条上时给反馈；切走后晚到的结果不打扰当前页。
          if (selectedIdRef.current === entryId) setHint(notice)
        },
        onMissing: (entryId) => {
          if (selectedIdRef.current !== entryId) return
          refresh()
          setActionError('这个词条已经不在了。')
        },
        onError: ({ entryId, message }) => {
          if (selectedIdRef.current === entryId) setActionError(message)
        }
      }
    )
  }

  async function askAboutEntry(): Promise<void> {
    if (page === null) return
    setActionError(null)
    const opened = await openThreadForMain({ kind: 'entry', entryId: page.entry.id })
    // 被更新的对话意图接管时返回 null 但没有错误：安静让位，不弹假失败。
    if (opened === null && getChatStore().error !== null) {
      setActionError(getChatStore().error ?? '没能打开对话，请刷新词条后再试。')
    }
  }

  async function askAboutSentence(sentence: EntrySentence): Promise<void> {
    setActionError(null)
    const opened = await openThreadForMain({
      kind: 'sentence',
      entrySentenceId: sentence.id
    }, { ensureSentenceContext: true })
    if (opened === null && getChatStore().error !== null) {
      setActionError(getChatStore().error ?? '没能打开对话，请刷新词条后再试。')
    }
  }

  const overlay = layout === 'drawer' && railOpen && page !== null

  if (!ready) {
    return showLoading ? (
      <div className="entries-page">
        <p className="empty-line" aria-busy="true">
          正在读取词条…
        </p>
      </div>
    ) : null
  }

  return (
    <div
      ref={rootRef}
      className="entries-page"
      data-rail={railOpen ? 'open' : 'closed'}
      data-layout={layout}
    >
      <EntryList
        listing={listing}
        selectedId={selectedId}
        query={query}
        sort={sort}
        filter={filter}
        selectedEntryIds={selectedEntryIds}
        selectionHint={selectionHint}
        startingGroup={startingGroup}
        onQuery={(value) => {
          setQuery(value)
          updateEntriesViewState({ query: value })
        }}
        onSort={(value) => {
          setSort(value)
          updateEntriesViewState({ sort: value })
        }}
        onFilter={(value) => {
          setFilter(value)
          updateEntriesViewState({ filter: value })
        }}
        onSelect={selectEntry}
        onToggleSelect={toggleSelected}
        onStartGroup={() => void startGroup()}
        onClearSelection={clearSelection}
      />

      <section className="entries-main stage-enter" aria-label="词条内容">
        {listError === null ? null : (
          <ErrorBlock message={listError} onAction={() => refresh()} />
        )}

        {page !== null ? (
          <div key={page.entry.id} className={entrySwitchCount > 0 ? 'stage-enter' : undefined}>
            <header className="entries-main-head">
              <div className="entries-main-title">
                <p className="eyebrow">词条</p>
                <h2 className="entries-title">{page.entry.mainForm}</h2>
                <p className="entries-meta">{entryHeadlineText(page.entry)}</p>
                {dictionaryGlance === null ? null : (
                  <p className="entries-dict-glance" aria-label="词典速览">
                    {dictionaryGlance.phonetic === '' ? null : (
                      <span className="entries-dict-phonetic">{dictionaryGlance.phonetic}</span>
                    )}
                    {dictionaryGlance.firstSense === '' ? null : (
                      <span className="entries-dict-sense">{dictionaryGlance.firstSense}</span>
                    )}
                  </p>
                )}
              </div>
              <div className="entries-main-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => void askAboutEntry()}
                >
                  <Icon name="chat" size={14} />
                  问模型
                </button>
                <button
                  type="button"
                  className="button"
                  aria-pressed={page.entry.laterMarkedAt !== null}
                  disabled={later.busyEntryId !== null}
                  onClick={toggleLater}
                >
                  <Icon name="eye" size={14} />
                  {laterToggleLabel(page.entry.laterMarkedAt !== null)}
                </button>
                <button
                  type="button"
                  className="button entries-rail-toggle"
                  aria-expanded={railOpen}
                  aria-controls={LEARNING_RAIL_ID}
                  onClick={toggleRail}
                >
                  <Icon name="book" size={14} />
                  <span>词典与学习内容</span>
                  {page.entry.noteCount > 0 ? (
                    <span
                      className="entries-rail-badge"
                      aria-label={`${page.entry.noteCount} 条学习内容`}
                    >
                      {page.entry.noteCount}
                    </span>
                  ) : null}
                </button>
              </div>
            </header>

            {actionError === null ? null : (
              <ErrorBlock
                message={actionError}
                actionLabel="刷新列表"
                onAction={() => refresh()}
              />
            )}

            {page.groups.length === 0 &&
            page.paperGroups.length === 0 &&
            page.pending.length === 0 ? (
              <p className="empty-line">这个词条还没有收下任何一处。</p>
            ) : (
              page.groups.map((group) => (
                <section
                  className="entry-group"
                  key={group.articleId}
                  aria-label={`${group.articleTitle} 的原句`}
                >
                  <h3 className="entry-group-head">
                    <span>{group.articleTitle}</span>
                    <span className="entry-group-count">{group.sentences.length} 句</span>
                  </h3>
                  <ul className="entry-sentences">
                    {group.sentences.map((sentence) => (
                      <SentenceRow
                        key={sentence.id}
                        sentence={sentence}
                        focused={page.entry.id === entryId && sentence.id === entrySentenceId}
                        busy={deleting}
                        onBack={() => openReading(sentence, false)}
                        onReselect={() => openReading(sentence, true)}
                        onAsk={() => void askAboutSentence(sentence)}
                        onRequestDelete={() => requestDelete(sentence)}
                      />
                    ))}
                  </ul>
                </section>
              ))
            )}

            {page.paperGroups.map((group) => (
              <section
                className="entry-group entry-paper-group"
                key={`${group.paperId}:${group.unitId}`}
                aria-label={`${group.paperTitle} ${group.unitLabel} 的卷面出处`}
              >
                <h3 className="entry-group-head">
                  <span>
                    {group.paperTitle} · {group.unitLabel}
                  </span>
                  <span className="entry-group-count">
                    {group.occurrences.length} 处
                  </span>
                </h3>
                <ul className="entry-sentences">
                  {group.occurrences.map((occurrence) => (
                    <PaperSourceRow
                      key={occurrence.id}
                      occurrence={occurrence}
                      focused={page.entry.id === entryId && occurrence.id === entryPaperSourceId}
                      busy={deleting}
                      reselecting={reselectPaperId === occurrence.id}
                      onBack={() => openPaperSource(occurrence)}
                      onStartReselect={() => setReselectPaperId(occurrence.id)}
                      onCancelReselect={() => setReselectPaperId(null)}
                      onReselect={(start, end) => void reselectPaperSource(occurrence, start, end)}
                      onRequestDelete={() => requestDeletePaperSource(occurrence)}
                    />
                  ))}
                </ul>
              </section>
            ))}

            {page.pending.length > 0 ? (
              <section
                className="entry-group entry-relink-group"
                aria-label="待重新关联的旧出处"
              >
                <h3 className="entry-group-head">
                  <span>待重新关联</span>
                  <span className="entry-group-count">{page.pending.length} 处</span>
                </h3>
                <p className="entry-relink-note">
                  换版或校对接不上的旧出处没有丢：旧文、词形、范围与学习内容都还在。
                  确认下面对得上的位置后接回原处，仍然只算一处收集。
                </p>
                <ul className="entry-sentences">
                  {page.pending.map((item) => (
                    <RelinkRow
                      key={item.id}
                      pending={item}
                      busy={relinkingId === item.id}
                      onRelink={(candidateId, start, end) =>
                        void relinkPending(item, candidateId, start, end)
                      }
                      onDismiss={() => void dismissRelink(item)}
                    />
                  ))}
                </ul>
              </section>
            ) : null}

            {confirmDelete === null ? null : (
              <div className="entry-confirm" role="alertdialog" aria-label="删除最后一条原句">
                <p>{deleteLastSentenceText(page.entry.mainForm, page.entry.noteCount)}</p>
                <div className="entries-main-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="button entry-action-danger"
                    disabled={deleting}
                    onClick={() => void removeSentence(confirmDelete)}
                  >
                    删除词条与原句
                  </button>
                </div>
              </div>
            )}

            {confirmDeletePaper === null ? null : (
              <div className="entry-confirm" role="alertdialog" aria-label="删除最后一处出处">
                <p>{deleteLastPaperSourceText(page.entry.mainForm, page.entry.noteCount)}</p>
                <div className="entries-main-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={deleting}
                    onClick={() => setConfirmDeletePaper(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="button entry-action-danger"
                    disabled={deleting}
                    onClick={() => void removePaperSource(confirmDeletePaper)}
                  >
                    删除词条与出处
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : pageError !== null ? (
          <ErrorBlock message={pageError} onAction={() => refresh()} />
        ) : listing !== null && listing.total === 0 ? (
          <div className="entries-main-empty">
            <p className="eyebrow">还没有词条</p>
            <h2 className="entries-title">先读一篇</h2>
            <p className="empty-line">读的时候圈一个词，它就会出现在这里。</p>
            <button
              type="button"
              className="button button-primary"
              onClick={() => navigate('library')}
            >
              去文章库
            </button>
          </div>
        ) : (
          <p className="empty-line">在左边选一个词条。</p>
        )}
      </section>

      {overlay ? (
        <div
          className="entries-rail-backdrop"
          aria-hidden="true"
          onClick={closeRail}
        />
      ) : null}

      {page === null ? null : (
        <NoteRail
          id={LEARNING_RAIL_ID}
          page={page}
          entries={allEntries?.entries ?? []}
          open={railOpen}
          overlay={overlay}
          dictionaryState={dictionaryState}
          focusedNoteId={page.entry.id === entryId ? noteId : null}
          focusRevision={focusRevision}
          onClose={closeRail}
          onChanged={(message) => refresh(message)}
          onEntryGone={entryGone}
        />
      )}
    </div>
  )
}
