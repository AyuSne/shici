import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {
  ArticleDetail,
  ImportReport,
  LibraryArticle,
  LibraryListing,
  LibrarySearchResults,
  PaperDetail
} from '../../../shared/library'
import {
  loadArticleDetail,
  loadLibrary,
  loadPaperDetail,
  pickLocalPdf,
  reimportCorpus,
  searchLibrary
} from '../api'
import { failureText } from '../errors'
import { ErrorBlock } from '../components/error-block'
import { SmoothCurtain } from '../components/motion/SmoothCurtain'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { showToast } from '../components/toast-store'
import { getChatStore, openThreadForMain } from '../chat/store'
import { LibraryArticleActions } from '../library/article-actions'
import { ArticleCollectedSection } from '../library/article-collected'
import { PaperReviewModal } from '../library/paper-review-modal'
import { PaperProofreadModal } from '../library/paper-proofread-modal'
import { PdfPreviewModal, type PdfImportSuccessPayload } from '../library/pdf-preview-modal'
import { libraryArticleMetaParts, librarySetRowTitle } from '../library/display'
import { formatDay, progressText } from '../library/format'
import { forgetLibraryArticle, navigate, replaceRoute } from '../navigate'
import { parseView } from '../routes'
import { libraryViewState, updateLibraryViewState } from '../view-state'

/**
 * 文章库：左边按场次分组的列表（搜索时换成命中结果），右边是选中一篇的详情。
 * 「继续阅读」把文章 id 交给阅读页，由阅读页记下最近打开并恢复上次位置。
 */
export function LibraryPage({
  articleId,
  paperId = null,
  corpusImport,
  onReimport
}: {
  articleId: string | null
  paperId?: string | null
  corpusImport: ImportReport
  onReimport: (report: ImportReport) => void
}) {
  const [listing, setListing] = useState<LibraryListing | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState(() => libraryViewState().query)
  const [expansion, setExpansion] = useState(() => libraryViewState())
  const [found, setFound] = useState<LibrarySearchResults | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(articleId)
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(paperId)
  const [detail, setDetail] = useState<ArticleDetail | null>(null)
  const [paperDetail, setPaperDetail] = useState<PaperDetail | null>(null)
  const [reimporting, setReimporting] = useState(false)
  const [importMessage, setImportMessage] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<{ filePath: string; fileName: string } | null>(null)
  const [reviewModalItemId, setReviewModalItemId] = useState<string | null>(null)
  const [proofreadOpen, setProofreadOpen] = useState(false)
  const [entered, setEntered] = useState(false)
  const [detailSwitchCount, setDetailSwitchCount] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const restoredScroll = useRef(false)

  const initialReady =
    loadError !== null ||
    (listing !== null &&
      ((selectedId === null && selectedPaperId === null) ||
        detail !== null ||
        paperDetail !== null))
  useEffect(() => {
    if (initialReady && !entered) setEntered(true)
  }, [initialReady, entered])
  const ready = entered || initialReady
  const showLoading = useDelayedLoading(!ready)

  useLayoutEffect(() => {
    const node = rootRef.current?.closest('main')
    if (!node) return
    const remember = (): void => {
      if (restoredScroll.current) updateLibraryViewState({ scrollTop: node.scrollTop })
    }
    node.addEventListener('scroll', remember)
    return () => {
      remember()
      node.removeEventListener('scroll', remember)
    }
  }, [ready])

  useLayoutEffect(() => {
    if (!ready || restoredScroll.current || listing === null) return
    if (query.trim() !== '' && found?.query !== query.trim()) return
    const node = rootRef.current?.closest('main')
    if (!node) return
    node.scrollTop = libraryViewState().scrollTop
    restoredScroll.current = true
  }, [found, listing, query, ready])

  useEffect(() => {
    let active = true
    setLoadError(null)
    loadLibrary().then(
      (value) => {
        if (!active) return
        setListing(value)
        // 只有 AI 文章时也要有默认选中：先取真题第一行，没有就取生成文章第一篇。
        const firstId = value.sessions[0]?.sets[0]?.articles[0]?.id ?? value.aiArticles[0]?.id ?? null
        const current = parseView(window.location.hash)
        const routePaperId = current.route === 'library' ? current.paperId : null
        const routePaperExists =
          routePaperId !== null &&
          value.sessions.some((session) =>
            session.sets.some((set) => set.paperId === routePaperId)
          )
        if (routePaperExists && routePaperId !== null) {
          if (libraryViewState().expandedSessions === null) {
            const selectedSession = value.sessions.find((session) =>
              session.sets.some((set) => set.paperId === routePaperId)
            )
            const selectedSet = selectedSession?.sets.find((set) => set.paperId === routePaperId)
            updateLibraryViewState({
              expandedSessions: selectedSession ? [selectedSession.id] : [],
              expandedSets:
                selectedSession && selectedSet ? [`${selectedSession.id}:${selectedSet.paperId}`] : [],
              aiExpanded: false
            })
            setExpansion(libraryViewState())
          }
          setSelectedPaperId(routePaperId)
          setSelectedId(null)
          return
        }
        const routeId = current.route === 'library' ? current.articleId : null
        const routeStillExists =
          routeId !== null &&
          (value.sessions.some((session) =>
            session.sets.some((set) => set.articles.some((article) => article.id === routeId))
          ) ||
            value.aiArticles.some((article) => article.id === routeId))
        const resolved = routeStillExists ? routeId : firstId
        if (libraryViewState().expandedSessions === null) {
          const selectedSession = value.sessions.find((session) =>
            session.sets.some((set) => set.articles.some((article) => article.id === resolved))
          )
          const selectedSet = selectedSession?.sets.find((set) => set.articles.some((article) => article.id === resolved))
          const patch = {
            expandedSessions: selectedSession ? [selectedSession.id] : [],
            expandedSets: selectedSession && selectedSet ? [`${selectedSession.id}:${selectedSet.paperId}`] : [],
            aiExpanded: selectedSession === undefined && value.aiArticles.length > 0
          }
          updateLibraryViewState(patch)
          setExpansion(libraryViewState())
        }
        setSelectedPaperId(null)
        setSelectedId(resolved)
        if (resolved !== routeId) {
          replaceRoute('library', resolved === null ? {} : { articleId: resolved })
        }
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '文章库没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [reloadToken])

  useEffect(() => {
    if (paperId !== null) {
      setSelectedPaperId(paperId)
      setSelectedId(null)
    } else if (articleId !== null) {
      setSelectedPaperId(null)
      setSelectedId(articleId)
    }
  }, [articleId, paperId])

  useEffect(() => {
    if (selectedPaperId === null) {
      setPaperDetail(null)
      return
    }
    let active = true
    loadPaperDetail(selectedPaperId).then(
      (value) => {
        if (active) setPaperDetail(value)
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '试卷详情没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [selectedPaperId, reloadToken])

  useEffect(() => {
    if (selectedId === null) {
      setDetail(null)
      return
    }
    let active = true
    loadArticleDetail(selectedId).then(
      (value) => {
        if (active) setDetail(value)
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '文章库没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [selectedId, reloadToken])

  const trimmedQuery = query.trim()

  useEffect(() => {
    if (trimmedQuery === '') {
      setFound(null)
      return
    }
    let active = true
    searchLibrary(trimmedQuery).then(
      (value) => {
        if (active) setFound(value)
      },
      (error: unknown) => {
        if (active) setLoadError(failureText(error, '文章库没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [trimmedQuery, reloadToken])

  // 导入结果与文章动作提示统一交给全局顶部 Toast，页面不再自己计时。
  useEffect(() => {
    if (importMessage === null) return
    showToast({ message: importMessage })
    setImportMessage(null)
  }, [importMessage])

  useEffect(() => {
    if (hint === null) return
    showToast({ message: hint })
    setHint(null)
  }, [hint])

  function updateExpansion(patch: Partial<ReturnType<typeof libraryViewState>>): void {
    updateLibraryViewState(patch)
    setExpansion(libraryViewState())
  }

  function toggleSession(id: string): void {
    const open = expansion.expandedSessions ?? []
    updateExpansion({ expandedSessions: open.includes(id) ? open.filter((item) => item !== id) : [...open, id] })
  }

  function toggleSet(id: string): void {
    const open = expansion.expandedSets
    updateExpansion({ expandedSets: open.includes(id) ? open.filter((item) => item !== id) : [...open, id] })
  }

  function select(articleId: string): void {
    if (articleId !== selectedId || selectedPaperId !== null) {
      setDetailSwitchCount((count) => count + 1)
    }
    setSelectedPaperId(null)
    setSelectedId(articleId)
    replaceRoute('library', { articleId })
  }

  function selectPaper(nextPaperId: string): void {
    if (nextPaperId !== selectedPaperId) setDetailSwitchCount((count) => count + 1)
    setSelectedId(null)
    setSelectedPaperId(nextPaperId)
    replaceRoute('library', { paperId: nextPaperId })
  }

  function open(articleId: string): void {
    navigate('reading', { articleId, readingFrom: 'library' })
  }

  function openPaper(nextPaperId: string, unitId?: string, standalone = false): void {
    navigate('reading', {
      paperId: nextPaperId,
      paperUnitId: unitId ?? null,
      paperUnitStandalone: standalone && Boolean(unitId),
      readingFrom: 'library'
    })
  }

  function handlePdfImported(result: PdfImportSuccessPayload): void {
    const sessionMatch = result.paperId.match(/^[a-z0-9]+-(\d{4}-\d{2})-s\d+$/)
    if (sessionMatch) {
      const sessionId = sessionMatch[1]!
      const setKey = `${sessionId}:${result.paperId}`
      const openSessions = expansion.expandedSessions ?? []
      const openSets = expansion.expandedSets
      updateExpansion({
        expandedSessions: openSessions.includes(sessionId)
          ? openSessions
          : [...openSessions, sessionId],
        expandedSets: openSets.includes(setKey) ? openSets : [...openSets, setKey]
      })
    }
    selectPaper(result.paperId)
    setReloadToken((token) => token + 1)
    setHint(
      result.alreadyUpToDate
        ? `「${result.paperTitle}」已在文章库中，未产生副本。`
        : result.reviewItemCount > 0
          ? `已导入「${result.paperTitle}」，${result.reviewItemCount} 项留待本卷核对。`
          : `已导入「${result.paperTitle}」。`
    )
  }

  async function askAboutArticle(): Promise<void> {
    if (detail === null) return
    setLoadError(null)
    const opened = await openThreadForMain({ kind: 'article', articleId: detail.id })
    if (opened === null && getChatStore().error !== null) {
      setLoadError(getChatStore().error ?? '没能打开对话，请刷新文章库后再试。')
    }
  }

  function retryLoad(): void {
    setLoadError(null)
    setReloadToken((token) => token + 1)
  }

  /** 删掉当前这篇后，优先接上列表里的下一篇；没有就退回上一篇。 */
  function nextArticleId(articleId: string): string | null {
    if (listing === null) return null
    const ids = [
      ...listing.sessions.flatMap((session) => session.sets.flatMap((set) => set.articles.map((article) => article.id))),
      ...listing.aiArticles.map((article) => article.id)
    ]
    const index = ids.indexOf(articleId)
    if (index < 0) return ids[0] ?? null
    return ids[index + 1] ?? ids[index - 1] ?? null
  }

  function articleRenamed(title: string): void {
    setHint(`篇名已改为「${title}」。`)
    setReloadToken((token) => token + 1)
  }

  function articleDeleted(articleId: string): void {
    forgetLibraryArticle(articleId)
    setDetail(null)
    const next = nextArticleId(articleId)
    setSelectedId(next)
    replaceRoute('library', next === null ? {} : { articleId: next })
    setHint('文章已删除。')
    setReloadToken((token) => token + 1)
  }

  /** 修好随包语料后原地再导一遍，不必重启应用。 */
  async function retryImport(): Promise<void> {
    if (reimporting) return
    setReimporting(true)
    setImportMessage(null)
    setLoadError(null)
    try {
      const report = await reimportCorpus()
      onReimport(report)
      setReloadToken((token) => token + 1)
      setImportMessage(
        report.failed.length === 0
          ? `重新导入完成：${report.total} 篇都在库里了。`
          : `重新导入完成：还有 ${report.failed.length} 篇没导进来。`
      )
    } catch (error) {
      setLoadError(failureText(error, '重新导入没有完成，再试一次。'))
    } finally {
      setReimporting(false)
    }
  }

  const failureCount = corpusImport.failed.length
  // 以库里实际篇数为准：这一轮失败的那篇可能上一轮就已经导进来了。
  const storedCount =
    listing?.articleCount ??
    corpusImport.imported + corpusImport.updated + corpusImport.skipped

  if (!ready) {
    return showLoading ? (
      <div className="page page-wide library">
        <p className="empty-line" aria-busy="true">
          正在读取本机资料库…
        </p>
      </div>
    ) : null
  }

  return (
    <div ref={rootRef} className="page page-wide library stage-enter">
      <header className="library-head">
        <div>
          <h1 className="page-title">文章库</h1>
          <p className="library-count">
            {listing === null
              ? '正在读取本机资料库…'
              : listing.paperCount === 0
                ? `${listing.articleCount} 篇`
                : `${listing.sessionCount} 个场次 · ${listing.paperCount} 套卷 · ${listing.unitCount} 个单元 · ${listing.articleCount} 篇`}
          </p>
        </div>
        <div className="library-head-tools">
          <button
            type="button"
            className="button button-small"
            onClick={() => {
              void pickLocalPdf().then((picked) => {
                if (picked.status === 'picked') {
                  setPreviewFile({ filePath: picked.filePath, fileName: picked.fileName })
                }
              })
            }}
          >
            预览本地 PDF
          </button>
          <label className="library-search">
            <input
              type="search"
              aria-label="搜篇名或正文"
              placeholder="搜篇名或正文"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                updateLibraryViewState({ query: event.target.value })
              }}
            />
          </label>
        </div>
      </header>

      {failureCount > 0 ? (
        <section className="library-warning" role="alert">
          <p className="library-warning-title">
            有 {failureCount} 篇没导进来，其余 {storedCount} 篇已在库里。
          </p>
          <ul className="library-warning-list">
            {corpusImport.failed.map((failure) => (
              <li key={failure.id}>
                <span className="library-warning-id">{failure.id}</span>
                {failure.reason}
              </li>
            ))}
          </ul>
          <div className="library-warning-actions">
            <button
              type="button"
              className="button button-small"
              disabled={reimporting}
              onClick={() => void retryImport()}
            >
              {reimporting ? '正在重新导入…' : '重新导入'}
            </button>
            <span className="library-warning-hint">
              再试一次；一直失败说明随包语料损坏，需要重新安装。
            </span>
          </div>
        </section>
      ) : null}

      {loadError !== null ? (
        <ErrorBlock message={loadError} onAction={retryLoad} />
      ) : null}

      <div className="library-columns">
        <div className="library-list">
          {found !== null ? (
            <SearchResults
              query={found.query}
              results={found.results}
              selectedId={selectedId}
              onSelect={select}
            />
          ) : listing !== null ? (
            <>
              {listing.sessions.map((session) => {
                const expanded = expansion.expandedSessions?.includes(session.id) ?? false
                return (
                  <section key={session.id} className="library-session" aria-label={session.label}>
                    <h2 className="library-session-head">
                      <button type="button" className="library-group-toggle" aria-expanded={expanded}
                        onClick={() => toggleSession(session.id)}>
                        <svg className="library-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg> {session.label}
                        <span className="library-session-count">{session.sets.reduce((n, set) => n + set.articles.length, 0)} 篇</span>
                      </button>
                    </h2>
                    <SmoothCurtain open={expanded} unmountClosed className="library-session-curtain">
                      {session.sets.map((set) => {
                        const key = `${session.id}:${set.paperId}`
                        const setExpanded = expansion.expandedSets.includes(key)
                        return (
                          <section key={key} className="library-set">
                            <h3 className="library-set-head library-set-row">
                              <button
                                type="button"
                                className="library-group-toggle"
                                aria-expanded={setExpanded}
                                onClick={() => toggleSet(key)}
                              >
                                <svg className="library-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                                <span>{set.examLabel} · {set.label}</span>
                                <span className="library-session-count">{set.unitCount} 单元</span>
                                {set.reviewItemCount > 0 ? (
                                  <span className="library-review-pill">
                                    待核对 {set.reviewItemCount}
                                  </span>
                                ) : null}
                              </button>
                              <div className="library-set-actions">
                                <button
                                  type="button"
                                  className="library-paper-action"
                                  aria-current={selectedPaperId === set.paperId ? 'true' : undefined}
                                  onClick={() => selectPaper(set.paperId)}
                                >
                                  整卷
                                </button>
                                <button
                                  type="button"
                                  className="library-paper-action library-paper-action-primary"
                                  data-paper-open={set.paperId}
                                  title={`整卷连读 ${set.title}`}
                                  onClick={() => openPaper(set.paperId)}
                                >
                                  连读
                                </button>
                              </div>
                            </h3>
                            <SmoothCurtain open={setExpanded} unmountClosed className="library-rows-curtain">
                              <ArticleRowList articles={set.articles} selectedId={selectedId} onSelect={select} inSet />
                            </SmoothCurtain>
                          </section>
                        )
                      })}
                    </SmoothCurtain>
                  </section>
                )
              })}
              <section className="library-ai-section" aria-label="AI 生成">
                <h2 className="library-ai-head">
                  <button type="button" className="library-group-toggle" aria-expanded={expansion.aiExpanded}
                    onClick={() => updateExpansion({ aiExpanded: !expansion.aiExpanded })}>
                    <svg className="library-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg> AI 生成
                    <span className="library-session-count">{listing.aiArticles.length} 篇</span>
                  </button>
                </h2>
                <SmoothCurtain open={expansion.aiExpanded} unmountClosed className="library-rows-curtain">
                  {listing.aiArticles.length === 0 ? (
                    <div className="library-ai-empty">
                      <p className="empty-line">用一组词生成第一篇</p>
                      <button type="button" className="button button-small" onClick={() => navigate('entries')}>去词条页选词</button>
                    </div>
                  ) : <ArticleRowList articles={listing.aiArticles} selectedId={selectedId} onSelect={select} />}
                </SmoothCurtain>
              </section>
            </>
          ) : null}
        </div>

        <aside className="library-detail" aria-label="文章详情">
          {paperDetail !== null ? (
            <div key={paperDetail.id} className={detailSwitchCount > 0 ? 'stage-enter' : undefined}>
              <p className="eyebrow">{paperDetail.examLabel}整卷</p>
              <h2 className="library-detail-title">{paperDetail.title}</h2>
              <dl className="library-meta">
                <div>
                  <dt>考试</dt>
                  <dd>{paperDetail.examLabel}</dd>
                </div>
                <div>
                  <dt>场次</dt>
                  <dd>{paperDetail.sessionLabel} · {paperDetail.setLabel}</dd>
                </div>
                <div>
                  <dt>规模</dt>
                  <dd>{paperDetail.unitCount} 个单元 · {paperDetail.articleCount} 篇 · {paperDetail.wordCount} 词</dd>
                </div>
                <div>
                  <dt>最近连读</dt>
                  <dd>
                    {paperDetail.lastOpenedAt === null
                      ? '还没连读过'
                      : formatDay(paperDetail.lastOpenedAt)}
                  </dd>
                </div>
                {paperDetail.readingPoint === null ? null : (
                  <div>
                    <dt>上次停在</dt>
                    <dd>
                      {paperDetail.readingPoint.unitLabel} · 第 {paperDetail.readingPoint.paragraphOrdinal} 段第 {paperDetail.readingPoint.sentenceOrdinal} 句
                    </dd>
                  </div>
                )}
              </dl>
              <div className="library-detail-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => openPaper(paperDetail.id)}
                >
                  {paperDetail.lastOpenedAt === null ? '整卷连读' : '继续整卷连读'}
                </button>
                {paperDetail.reviewItemCount > 0 ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      setReviewModalItemId(paperDetail.reviewItems[0]?.id ?? null)
                    }
                  >
                    核对异常 ({paperDetail.reviewItemCount})
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button"
                  onClick={() => setProofreadOpen(true)}
                >
                  主动校对
                </button>
              </div>
              {paperDetail.reviewItems.length > 0 ? (
                <section className="library-paper-reviews" aria-label="本卷待核对项">
                  <h3 className="library-collected-title">
                    待核对项（{paperDetail.reviewItems.length}）
                  </h3>
                  <p className="library-review-hint">
                    以下异常与隔离项仅在本卷保留，不进入正式选词、计数、搜索或学习上下文。
                  </p>
                  <ul className="library-review-list">
                    {paperDetail.reviewItems.map((item) => (
                      <li key={item.id} className="library-review-item">
                        <div className="library-review-item-main">
                          <p className="library-review-item-head">
                            <strong>{item.unitLabel}</strong>
                            <span>第 {item.region.page} 页</span>
                          </p>
                          <p className="library-review-item-reason">{item.reason}</p>
                        </div>
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => setReviewModalItemId(item.id)}
                        >
                          核对原页
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <section className="library-paper-units" aria-label="卷内单元">
                <h3 className="library-collected-title">卷内单元</h3>
                <ul className="library-paper-unit-list">
                  {paperDetail.units.map((unit) => {
                    const article =
                      unit.articleId === null
                        ? null
                        : (paperDetail.articles.find((a) => a.id === unit.articleId) ?? null)
                    const pageLabel =
                      unit.pageStart === null
                        ? ''
                        : unit.pageEnd !== null && unit.pageEnd !== unit.pageStart
                          ? `第 ${unit.pageStart}–${unit.pageEnd} 页`
                          : `第 ${unit.pageStart} 页`
                    const metaParts: string[] = []
                    if (pageLabel) metaParts.push(pageLabel)
                    if (unit.status === 'omitted') {
                      metaParts.push('原卷省略')
                    } else if (unit.unitKind === 'banked_cloze' && unit.wordBankCount > 0) {
                      metaParts.push(`${unit.wordBankCount} 词词库`)
                    } else if (unit.questionCount > 0) {
                      metaParts.push(`${unit.questionCount} 题`)
                    }
                    if (article !== null) {
                      metaParts.push(`${article.wordCount} 词`)
                      metaParts.push(progressText(article.progress))
                    }
                    return (
                      <li key={unit.unitId} className="library-paper-unit-item">
                        <div>
                          <p className="library-paper-unit-name">
                            {article !== null ? librarySetRowTitle(article) : unit.label}
                          </p>
                          <p className="library-paper-unit-meta">{metaParts.join(' · ')}</p>
                        </div>
                        <div className="library-paper-unit-actions">
                          <button
                            type="button"
                            className="button button-small"
                            onClick={() => openPaper(paperDetail.id, unit.unitId, true)}
                          >
                            打开单元
                          </button>
                          {article !== null ? (
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => open(article.id)}
                            >
                              单篇
                            </button>
                          ) : null}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            </div>
          ) : detail === null ? (
            <p className="empty-line">在左边选一篇。</p>
          ) : (
            <div key={detail.id} className={detailSwitchCount > 0 ? 'stage-enter' : undefined}>
              <p className="eyebrow">{detail.sourceType === 'ai' ? '生成文章' : '这篇'}</p>
              <h2 className="library-detail-title">{detail.title}</h2>
              <dl className="library-meta">
                {detail.sessionLabel === '' && detail.setLabel === '' ? null : (
                  <div>
                    <dt>场次</dt>
                    <dd>
                      {[detail.examLabel, detail.sessionLabel, detail.setLabel]
                        .filter((part) => part.trim() !== '')
                        .join(' · ')}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>题型</dt>
                  <dd>{detail.kindLabel}</dd>
                </div>
                <div>
                  <dt>篇幅</dt>
                  <dd>
                    {detail.wordCount} 词 · {detail.paragraphCount} 段 · {detail.sentenceCount} 句
                  </dd>
                </div>
                <div>
                  <dt>进度</dt>
                  <dd>{progressText(detail.progress)}</dd>
                </div>
                <div>
                  <dt>最近打开</dt>
                  <dd>
                    {detail.lastOpenedAt === null
                      ? '还没打开过'
                      : formatDay(detail.lastOpenedAt)}
                  </dd>
                </div>
                {detail.pages === '' ? null : (
                  <div>
                    <dt>原卷</dt>
                    <dd>{detail.pages}</dd>
                  </div>
                )}
              </dl>
              {detail.sourceWords.length === 0 ? null : (
                <section className="library-source-words" aria-label="来源词">
                  <h3 className="library-collected-title">来源词</h3>
                  <ul className="library-source-word-list">
                    {detail.sourceWords.map((word) => (
                      <li key={word.entryId}>
                        {word.mainForm === null ? (
                          // 词条后来被删掉了：保留「这是来源」的事实，但不做成可点的死链接。
                          <span className="library-source-missing">词条已删除</span>
                        ) : (
                          <button
                            type="button"
                            className="chat-main-link"
                            onClick={() => navigate('entries', { entryId: word.entryId })}
                          >
                            {word.mainForm}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <div className="library-detail-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => open(detail.id)}
                >
                  {detail.progress.state === 'completed' ? '重读' : '继续阅读'}
                </button>
                {detail.paperId === null ? null : (
                  <button
                    type="button"
                    className="button"
                    onClick={() => openPaper(detail.paperId!, detail.unitId ?? detail.id)}
                  >
                    整卷连读
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  onClick={() => void askAboutArticle()}
                >
                  问模型
                </button>
              </div>
              <ArticleCollectedSection article={detail} />
              <LibraryArticleActions
                detail={detail}
                onRenamed={articleRenamed}
                onDeleted={articleDeleted}
                onError={(message) => setLoadError(message)}
              />
            </div>
          )}
        </aside>
      </div>
      {previewFile !== null ? (
        <PdfPreviewModal
          initialFile={previewFile}
          onClose={() => setPreviewFile(null)}
          onImported={handlePdfImported}
          onOpenExistingPaper={(existingId) => selectPaper(existingId)}
        />
      ) : null}
      {paperDetail !== null && reviewModalItemId !== null ? (
        <PaperReviewModal
          paper={paperDetail}
          initialItemId={reviewModalItemId}
          onClose={() => setReviewModalItemId(null)}
          onJumpToUnit={(unitId) => openPaper(paperDetail.id, unitId)}
          onResolved={() => setReloadToken((token) => token + 1)}
        />
      ) : null}
      {paperDetail !== null && proofreadOpen ? (
        <PaperProofreadModal
          paper={paperDetail}
          onClose={() => setProofreadOpen(false)}
          onApplied={() => setReloadToken((token) => token + 1)}
        />
      ) : null}
    </div>
  )
}

/** 真题分组与 AI 段共用同一行：篇名、meta（含 AI 生成与词数）与进度。 */
function ArticleRowList({
  articles,
  selectedId,
  onSelect,
  inSet = false
}: {
  articles: readonly LibraryArticle[]
  inSet?: boolean
  selectedId: string | null
  onSelect: (articleId: string) => void
}) {
  return (
    <ul className="library-rows">
      {articles.map((article) => (
        <li key={article.id}>
          <button
            type="button"
            className="library-row"
            aria-current={article.id === selectedId ? 'true' : undefined}
            onClick={() => onSelect(article.id)}
          >
            <span className="library-row-name">{inSet ? librarySetRowTitle(article) : article.title}</span>
            <span className="library-row-meta">
              {libraryArticleMetaParts(article).join(' · ')}
            </span>
            <span className="library-row-progress">{progressText(article.progress)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function SearchResults({
  query,
  results,
  selectedId,
  onSelect
}: {
  query: string
  results: LibrarySearchResults['results']
  selectedId: string | null
  onSelect: (articleId: string) => void
}) {
  return (
    <section className="library-session" aria-label={`「${query}」的搜索结果`}>
      <h2 className="library-session-head">
        <span>「{query}」的结果</span>
        <span className="library-session-count">{results.length} 篇</span>
      </h2>
      {results.length === 0 ? (
        <p className="empty-line">没有找到。换个词试试，篇名和正文都会搜。</p>
      ) : (
        <ul className="library-rows">
          {results.map((result) => (
            <li key={result.article.id}>
              <button
                type="button"
                className="library-row library-row-search"
                aria-current={result.article.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(result.article.id)}
              >
                <span className="library-row-name">{result.article.title}</span>
                <span className="library-row-meta">
                  {libraryArticleMetaParts(result.article, { includeSession: true }).join(' · ')}
                </span>
                <span className="library-row-progress">
                  {progressText(result.article.progress)}
                </span>
                <span className="library-snippet">
                  <span className="library-hit">
                    {result.matched === 'title' ? '篇名命中' : '正文命中'}
                  </span>
                  {highlight(result.snippet, query)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** 把 <mark> 左右按原文字面切出来，不拼 HTML。 */
function highlight(text: string, query: string): ReactNode[] {
  const needle = query.toLowerCase()
  if (needle === '') {
    return [text]
  }
  const haystack = text.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  while (cursor < text.length) {
    const hit = haystack.indexOf(needle, cursor)
    if (hit < 0) {
      parts.push(text.slice(cursor))
      break
    }
    if (hit > cursor) {
      parts.push(text.slice(cursor, hit))
    }
    parts.push(<mark key={hit}>{text.slice(hit, hit + needle.length)}</mark>)
    cursor = hit + needle.length
  }
  return parts
}
