import { useEffect, useMemo, useState } from 'react'
import type { DictionaryLookup } from '../../../shared/dictionary'
import type { HomeLaterEntry, HomeSummary } from '../../../shared/library'
import { loadHomeSummary } from '../api'
import { ErrorBlock } from '../components/error-block'
import { SmoothCurtain } from '../components/motion/SmoothCurtain'
import { useDelayedLoading } from '../components/motion/use-delayed-loading'
import { showToast } from '../components/toast-store'
import { dictionaryGlanceOf, type DictionaryGlance } from '../dictionary/presentation'
import { lookupDictionaryOrUnavailable } from '../dictionary/lookup'
import { failureText } from '../errors'
import {
  continueReadingDisplay,
  finishedReadingDisplay,
  homeEntryMeta,
  homeReadingState
} from '../home/format'
import {
  HOME_LATER_EMPTY,
  laterRemoveLabel,
  laterUnmarkedNotice
} from '../later/format'
import { useLaterMark } from '../later/use-later-mark'
import { formatDay, progressText, readingPointText } from '../library/format'
import { homeSentenceSegments } from '../home/highlight'
import {
  beginLaterRemoval,
  laterRowOpen,
  settleLaterRemoval,
  undoLaterRemoval,
  type LaterRemovalState
} from '../home/later-row-state'
import { navigate } from '../navigate'

const NO_REMOVALS: LaterRemovalState = { collapsing: [], settled: [] }

/**
 * 首页：宽屏是非对称双栏——左边「继续阅读」书页主卡（琥珀书签线、停驻原句与
 * 本篇已拾词），右边「最近收集」（音标 + 首义一瞥 + 原句条数）与「稍后看」。
 * 窄屏折回单栏；空态与「都读完了」仍是完整可用的两块。
 *
 * 移除「稍后看」时行高平滑收拢，落库成功就给一条 5 秒可撤销的 Toast；
 * 行真正收掉（拉帘卸载）才记成已移除，最后一行也是先收拢、再换成空态。
 */
export function HomePage() {
  const [summary, setSummary] = useState<HomeSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [removal, setRemoval] = useState<LaterRemovalState>(NO_REMOVALS)
  const [glances, setGlances] = useState<Record<string, DictionaryGlance | null>>({})
  const later = useLaterMark()
  const showLoading = useDelayedLoading(summary === null && error === null)

  useEffect(() => {
    let active = true
    setError(null)
    loadHomeSummary().then(
      (value) => {
        if (active) setSummary(value)
      },
      (reason: unknown) => {
        if (active) setError(failureText(reason, '首页没有读出来。'))
      }
    )
    return () => {
      active = false
    }
  }, [reloadToken])

  /** 最近收集那一列的音标与首义：按主词形查内置词典，查不到就只显示词条本身。 */
  const recentEntries = summary?.recentEntries ?? null
  const recentMainForms = useMemo(
    () => [...new Set((summary?.recentEntries ?? []).map((entry) => entry.mainForm))],
    [summary?.recentEntries]
  )

  useEffect(() => {
    if (recentMainForms.length === 0) return
    let active = true
    for (const word of recentMainForms) {
      void lookupDictionaryOrUnavailable(word).then(
        (lookup: DictionaryLookup) => {
          if (!active) return
          setGlances((current) =>
            current[word] === undefined ? { ...current, [word]: dictionaryGlanceOf(lookup) } : current
          )
        },
        () => undefined
      )
    }
    return () => {
      active = false
    }
  }, [recentMainForms])

  const current = summary?.continueReading ?? null
  const readingState = homeReadingState(summary)
  const display = current === null ? null : continueReadingDisplay(current.article)
  const finished =
    readingState === 'finished' && summary !== null
      ? finishedReadingDisplay(summary.completedArticleCount)
      : null
  const laterEntries = summary?.laterEntries ?? null
  // 收拢中的行还算「有内容」：等拉帘卸载后 settled 才落，最后一行也能平滑收合。
  const laterCount =
    laterEntries === null
      ? null
      : laterEntries.filter((entry) => !removal.settled.includes(entry.entryId)).length

  function continueReading(articleId: string): void {
    navigate('reading', { articleId, readingFrom: 'home' })
  }

  function openEntry(entryId: string): void {
    navigate('entries', { entryId })
  }

  /** 撤销后把标记时间换成库里真实的那一个，并保持按标记时间倒序。 */
  function restoreLaterMark(entryId: string, markedAt: string): void {
    setSummary((snapshot) =>
      snapshot === null
        ? snapshot
        : {
            ...snapshot,
            laterEntries: snapshot.laterEntries
              .map((item) => (item.entryId === entryId ? { ...item, markedAt } : item))
              .sort((left, right) => right.markedAt.localeCompare(left.markedAt))
          }
    )
  }

  /**
   * 从首页移除：先收拢行高；落库成功立刻给一条 5 秒可撤销的 Toast。
   * 行是在拉帘卸载那一刻才记成「已移除」（由行的 onCollapsed 回调），
   * 所以最后一行也先把行高收完，再换成空态。撤销就是把词条按真实标记时间放回去。
   */
  function removeLater(entry: HomeLaterEntry): void {
    setRemoval((state) => beginLaterRemoval(state, entry.entryId))
    void later.setLater(
      { entryId: entry.entryId, mainForm: entry.mainForm, later: false },
      {
        failureMessage: '这条稍后看没有移除。',
        // 词条已经不在了也按移除处理：首页不该继续留着一条打不开的稍后看。
        missingAsSettled: true,
        onSettled: ({ entryId, mainForm }) => {
          showToast({
            message: laterUnmarkedNotice(mainForm),
            action: {
              label: '撤销',
              failureMessage: '撤销没有完成，再试一次。',
              run: async () => {
                await later.setLater(
                  { entryId, mainForm, later: true },
                  {
                    failureMessage: '没有把这条放回稍后看，再试一次。',
                    onSettled: ({ markedAt }) => {
                      if (markedAt !== null) restoreLaterMark(entryId, markedAt)
                      setRemoval((state) => undoLaterRemoval(state, entryId))
                    }
                  }
                )
              }
            }
          })
        },
        onError: ({ message }) => {
          setRemoval((state) => undoLaterRemoval(state, entry.entryId))
          showToast({ message, tone: 'error' })
        }
      }
    )
  }

  if (summary === null && error === null) {
    return showLoading ? (
      <div className="page home">
        <p className="empty-line" aria-busy="true">
          正在读取首页…
        </p>
      </div>
    ) : null
  }

  return (
    <div className="page home stage-enter">
      <header className="home-header">
        <div>
          <p className="eyebrow">首页</p>
          <h1 className="home-title">继续上次的阅读</h1>
        </div>
      </header>

      <div className={current === null ? 'home-grid home-grid-single' : 'home-grid'}>
        {current === null ? (
          finished !== null ? (
            // 读过并完成了，但没有读到一半的篇目：明确说「没有读到一半的文章了」，
            // 不把已读完的那篇再当成「继续阅读」端出来，也不暗示整个文章库都读过了。
            <section className="home-intro home-finished" aria-label="已读完">
              <p className="eyebrow">{finished.eyebrow}</p>
              <h1 className="home-title">{finished.title}</h1>
              <p className="home-lede">{finished.lede}</p>
              <div className="home-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => navigate('library')}
                >
                  从文章库挑一篇
                </button>
                <button type="button" className="button" onClick={() => navigate('chat')}>
                  用一组词生成
                </button>
              </div>
            </section>
          ) : (
            <section className="home-intro" aria-label="开始阅读">
              <p className="eyebrow">还没有开始读</p>
              <h1 className="home-title">先读一篇</h1>
              <p className="home-lede">挑一篇真题开始读，圈下的词会出现在这里。</p>
              <div className="home-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => navigate('library')}
                >
                  从文章库挑一篇
                </button>
                <button type="button" className="button" onClick={() => navigate('chat')}>
                  用一组词生成
                </button>
              </div>
            </section>
          )
        ) : (
          <section className="home-continue" aria-label="继续阅读">
            <div className="home-continue-meta">
              {current.lastReadPoint === null ? (
                <span className="meta-pill">还没开始读</span>
              ) : (
                <span className="meta-pill">
                  停在第 {current.lastReadPoint.paragraphOrdinal} 段 ·{' '}
                  {progressText(current.article.progress)}
                </span>
              )}
              <span className="home-continue-source eyebrow">{display?.eyebrow}</span>
            </div>
            <h1 className="home-title">{display?.title}</h1>
            <p className="home-meta">{display?.meta}</p>
            {current.lastReadPoint === null ? (
              <p className="home-position">刚打开，还没开始读。</p>
            ) : (
              <>
                <p className="home-position">上次停在 {readingPointText(current.lastReadPoint)}</p>
                <p className="home-sentence">
                  {homeSentenceSegments(
                    current.lastReadPoint.sentenceText,
                    current.lastReadPointHighlights
                  ).map((segment, index) =>
                    segment.entryId === null ? (
                      <span key={index}>{segment.text}</span>
                    ) : (
                      <mark
                        key={index}
                        className="home-sentence-collected"
                        data-entry-id={segment.entryId}
                      >
                        {segment.text}
                      </mark>
                    )
                  )}
                </p>
              </>
            )}
            {current.articleEntries.length === 0 ? null : (
              <div className="home-picked" aria-label="本篇已拾词">
                <span className="home-picked-label">本篇已拾</span>
                {current.articleEntries.map((entry) => (
                  <button
                    key={entry.entryId}
                    type="button"
                    className="home-picked-chip"
                    onClick={() => openEntry(entry.entryId)}
                  >
                    {entry.mainForm}
                  </button>
                ))}
              </div>
            )}
            <div className="home-actions">
              <button
                type="button"
                className="button button-primary"
                onClick={() => continueReading(current.article.id)}
              >
                继续阅读
              </button>
            </div>
          </section>
        )}

        <div className="home-aside">
          <section className="home-section" aria-label="最近收集">
            <div className="section-head">
              <h2 className="section-label">最近收集</h2>
              {recentEntries === null ? null : (
                <button
                  type="button"
                  className="section-link"
                  onClick={() => navigate('entries')}
                >
                  全部词条 →
                </button>
              )}
            </div>
            {recentEntries === null ? null : recentEntries.length === 0 ? (
              <p className="empty-line">还没有词条。读的时候圈一个词，它就会出现在这里。</p>
            ) : (
              <div className="home-entries" aria-label="最近收集的词条">
                {recentEntries.map((entry) => {
                  const glance = glances[entry.mainForm] ?? null
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className="home-entry"
                      onClick={() => openEntry(entry.id)}
                    >
                      <span className="home-entry-main">
                        <span className="home-entry-form">{entry.mainForm}</span>
                        {glance?.phonetic ? (
                          <span className="home-entry-phonetic">{glance.phonetic}</span>
                        ) : null}
                        {glance?.firstSense ? (
                          <span className="home-entry-sense">{glance.firstSense}</span>
                        ) : null}
                      </span>
                      <span className="home-entry-meta">{homeEntryMeta(entry)}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className="home-section" aria-label="稍后看">
            <div className="section-head">
              <h2 className="section-label">稍后看</h2>
              <button
                type="button"
                className="section-link"
                onClick={() => navigate('library')}
              >
                文章库 →
              </button>
            </div>
            {laterCount === null ? null : laterCount === 0 ? (
              <p className="empty-line">{HOME_LATER_EMPTY}</p>
            ) : (
              <ul className="home-later" aria-label="稍后看的词条">
                {(laterEntries ?? []).map((entry) => (
                  <li key={entry.entryId}>
                    <SmoothCurtain
                      open={laterRowOpen(removal, entry.entryId)}
                      unmountClosed
                      onCollapsed={() =>
                        setRemoval((state) => settleLaterRemoval(state, entry.entryId))
                      }
                      className="home-later-curtain"
                    >
                      <div className="home-later-row">
                        <button
                          type="button"
                          className="home-later-open"
                          onClick={() => openEntry(entry.entryId)}
                        >
                          <span className="home-later-form">{entry.mainForm}</span>
                          <span className="home-later-meta">
                            标记于 {formatDay(entry.markedAt)}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="home-later-remove"
                          aria-label={laterRemoveLabel(entry.mainForm)}
                          disabled={later.busyEntryId === entry.entryId}
                          onClick={() => removeLater(entry)}
                        >
                          移出
                        </button>
                      </div>
                    </SmoothCurtain>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="home-section" aria-label="全部篇目">
            <h2 className="section-label">文章库</h2>
            <button type="button" className="home-library" onClick={() => navigate('library')}>
              {summary === null
                ? '文章库'
                : `${summary.library.articleCount} 篇 · ${summary.library.sessionCount} 个场次`}
            </button>
          </section>
        </div>
      </div>

      {error === null ? null : (
        <ErrorBlock
          message={error}
          onAction={() => setReloadToken((token) => token + 1)}
        />
      )}
    </div>
  )
}
