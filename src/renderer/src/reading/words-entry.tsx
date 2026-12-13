import { useLayoutEffect, useRef } from 'react'
import type { EntrySummary } from '../../../shared/entries'
import type { DictionarySense } from '../../../shared/dictionary'
import type { WordsOccurrence } from '../../../shared/words'
import { DictionaryView } from '../dictionary/dictionary-view'
import { useDictionaryLookup } from '../dictionary/lookup'
import { phoneticText, posLabel } from '../dictionary/presentation'
import { splitOccurrenceSurface } from './article-words-format'

/** 把一处真实文字渲染出来，只给当时圈下的词形加底色；其他一字不改。 */
function OccurrenceText({ occurrence }: { occurrence: WordsOccurrence }) {
  const parts = splitOccurrenceSurface(occurrence)
  return (
    <>
      {parts.before}
      {parts.surface === '' ? null : (
        <mark className="article-words-surface">{parts.surface}</mark>
      )}
      {parts.after}
    </>
  )
}

/**
 * 集中整理里的一张词条卡：首屏先给离线词典的音标与首义，以及这个词条在本组
 * 收下的每一处真实出处。点词条原地展开完整词典；点「写学习内容」或任一条释义
 * 「用这条起草」才出现草稿框，只有显式保存才写库。
 *
 * 每处都可以「问模型」：打开的轻问只带这一处与词条本身，复选框式的材料在发送前
 * 可看、可移除。卡片上的「其他语境」只展开显示，不写库。
 */
export function WordsEntryCard({
  cardKey,
  instanceKey,
  entry,
  occurrences,
  others,
  othersScopeLabel,
  othersOpen,
  expanded,
  draft,
  draftOpen,
  draftSelection,
  draftError,
  saving,
  laterBusy,
  onToggle,
  onToggleOthers,
  onToggleDraft,
  onDraftChange,
  onDraftFocus,
  onDraftSelection,
  onSave,
  onAsk,
  onToggleLater,
  onOpenEntry
}: {
  /** 稳定的卡片身份：单元（或文章）+ 词条。 */
  cardKey: string
  /** 当前这一组里的这张卡的唯一身份；同一词条跨组时不互相串展开状态。 */
  instanceKey: string
  entry: EntrySummary
  occurrences: readonly WordsOccurrence[]
  /** 同一个词条在本范围其他组的已收处；只用于就地对照。 */
  others: readonly WordsOccurrence[]
  /** 「本卷」或「本篇」：单独文章没有卷时仍说清对照的是哪一边。 */
  othersScopeLabel: '本卷' | '本篇'
  othersOpen: boolean
  expanded: boolean
  draft: string
  /** 用户显式点了「写学习内容」：还没有草稿时也显示编辑框。 */
  draftOpen: boolean
  /** 编辑框重新挂载时要把光标放回哪里；切换范围后选区因此不会跳到末尾。 */
  draftSelection: { start: number; end: number }
  draftError: string | null
  saving: boolean
  laterBusy: boolean
  onToggle: () => void
  onToggleOthers: () => void
  onToggleDraft: () => void
  onDraftChange: (value: string, selection?: { start: number; end: number }) => void
  onDraftFocus: (selection: { start: number; end: number } | null) => void
  onDraftSelection: (selection: { start: number; end: number }) => void
  onSave: () => void
  onAsk: (occurrence: WordsOccurrence) => void
  onToggleLater: () => void
  onOpenEntry: () => void
}) {
  const { lookup, loading } = useDictionaryLookup(entry.mainForm)
  const found = lookup?.status === 'found' ? lookup.entry : null
  const phonetic = found === null ? '' : phoneticText(found.phonetic)
  const firstSense = found?.senses[0]
  const firstSenseText =
    firstSense === undefined ? '' : `${posLabel(firstSense.pos)} ${firstSense.text}`.trim()
  const hasPaper = occurrences.some((occurrence) => occurrence.kind === 'paper')
  const totalOccurrences = occurrences.length + others.length
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 切范围会换一棵卡树，新挂载的 textarea 默认把光标放到末尾；
  // 这里在绘制前把已存的选区放回去，失焦的旧光标不会覆盖它。
  useLayoutEffect(() => {
    const node = textareaRef.current
    if (node === null) return
    const start = Math.min(draftSelection.start, node.value.length)
    const end = Math.min(draftSelection.end, node.value.length)
    node.setSelectionRange(start, end)
    // 只在这次挂载时恢复；之后的光标由用户和 select 事件决定。
  }, [])

  function draftFromDictionary(sense: DictionarySense): void {
    if (lookup === null || lookup.status !== 'found') return
    onDraftChange(
      [
        lookup.entry.phonetic === ''
          ? entry.mainForm
          : `${entry.mainForm} /${lookup.entry.phonetic}/`,
        `${posLabel(sense.pos)} ${sense.text}`.trim()
      ].join('\n')
    )
    if (!draftOpen) onToggleDraft()
  }

  function recordSelection(event: { currentTarget: HTMLTextAreaElement }): void {
    onDraftSelection({
      start: event.currentTarget.selectionStart,
      end: event.currentTarget.selectionEnd
    })
  }

  return (
    <li className="article-words-entry" data-entry-id={entry.id} data-card-key={instanceKey}>
      <button
        type="button"
        className="article-words-entry-link"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="article-words-entry-form">{entry.mainForm}</span>
        {phonetic === '' ? null : (
          <span className="article-words-entry-phonetic">{phonetic}</span>
        )}
        {firstSenseText === '' ? null : (
          <span className="article-words-entry-sense">{firstSenseText}</span>
        )}
        <span
          className="article-words-entry-status"
          data-has-notes={entry.noteCount > 0 ? 'true' : 'false'}
        >
          {entry.noteCount > 0 ? '有学习内容' : '没有学习内容'}
        </span>
        <span className="article-words-total">
          {othersScopeLabel}共 {totalOccurrences} 处
        </span>
      </button>

      <ul className="article-words-sentences">
        {occurrences.map((occurrence) => (
          <li
            key={occurrence.key}
            className="article-words-occurrence"
            data-occurrence-key={occurrence.key}
            data-occurrence-kind={occurrence.kind}
          >
            <p className="article-words-sentence">
              <OccurrenceText occurrence={occurrence} />
            </p>
            <div className="article-words-occurrence-meta">
              <span className="article-words-source">
                {occurrence.sourceLabel}
                {occurrence.missing ? ' · 这一版卷面对不上' : ''}
              </span>
              <span
                className="article-words-organized"
                data-organized={occurrence.organized ? 'true' : 'false'}
              >
                {occurrence.organized ? '这一处已整理' : '这一处未整理'}
              </span>
              <button
                type="button"
                className="article-words-ask"
                data-ask-occurrence={occurrence.key}
                onClick={() => onAsk(occurrence)}
              >
                问模型
              </button>
            </div>
          </li>
        ))}
      </ul>

      {others.length === 0 ? null : (
        <div className="article-words-others-box">
          <button
            type="button"
            className="article-words-others-toggle"
            aria-expanded={othersOpen}
            onClick={onToggleOthers}
          >
            {othersOpen ? '收起其他语境' : `${othersScopeLabel}另有 ${others.length} 处`}
          </button>
          {othersOpen ? (
            <ul className="article-words-others">
              {others.map((occurrence) => {
                return (
                  <li
                    key={occurrence.key}
                    className="article-words-other"
                    data-other-occurrence-key={occurrence.key}
                    data-occurrence-kind={occurrence.kind}
                  >
                    <span className="article-words-other-source">
                      {occurrence.sourceContext}
                      {occurrence.missing ? ' · 这一版卷面对不上' : ''}
                    </span>
                    <span className="article-words-other-text">
                      <OccurrenceText occurrence={occurrence} />
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </div>
      )}

      <div className="article-words-entry-actions">
        <button type="button" className="article-words-open-entry" onClick={onOpenEntry}>
          打开词条
        </button>
        <button
          type="button"
          className="article-words-later"
          aria-pressed={entry.laterMarkedAt !== null}
          disabled={laterBusy}
          onClick={onToggleLater}
        >
          {entry.laterMarkedAt !== null ? '取消稍后看' : '稍后看'}
        </button>
        <span className="article-words-entry-meta">
          {entry.sentenceCount} 条原句
          {entry.paperCount > 0 ? ` · 卷面 ${entry.paperCount} 处` : ''} · {entry.articleCount} 篇
        </span>
      </div>

      {expanded ? (
        <div className="article-words-dictionary">
          <DictionaryView lookup={lookup} loading={loading} onDraft={draftFromDictionary} />
        </div>
      ) : null}

      {draft === '' && !draftOpen && draftError === null ? (
        <div className="article-words-draft-actions">
          <button type="button" className="article-words-write" onClick={onToggleDraft}>
            写学习内容
          </button>
          <span className="article-words-draft-hint">
            {hasPaper ? '手写不调用模型；显式保存才进学习内容。' : '草稿不会自动保存'}
          </span>
        </div>
      ) : (
        <div className="article-words-draft-box">
          {draftError === null ? null : (
            <p className="article-words-draft-error" role="alert">
              {draftError}
            </p>
          )}
          <textarea
            ref={textareaRef}
            className="article-words-draft"
            aria-label={`为 ${entry.mainForm} 写学习内容`}
            data-draft-key={cardKey}
            rows={4}
            value={draft}
            disabled={saving}
            // 只在 focus 时记住「当前编辑对象」；光标位置交给 select 事件，
            // 恢复焦点时浏览器给的旧光标就不会盖掉已经存下的选区。
            onFocus={() => onDraftFocus(null)}
            onSelect={recordSelection}
            onKeyUp={recordSelection}
            onMouseUp={recordSelection}
            onClick={recordSelection}
            onChange={(event) =>
              onDraftChange(event.target.value, {
                start: event.target.selectionStart,
                end: event.target.selectionEnd
              })
            }
          />
          <div className="article-words-draft-actions">
            <button
              type="button"
              className="button button-primary article-words-save"
              disabled={saving || draft.trim() === ''}
              onClick={onSave}
            >
              {saving ? '正在保存…' : '保存学习内容'}
            </button>
            <button
              type="button"
              className="button article-words-draft-clear"
              disabled={saving}
              onClick={() => {
                onDraftChange('')
                if (draftOpen) onToggleDraft()
              }}
            >
              清掉草稿
            </button>
            <span className="article-words-draft-hint">草稿不会自动保存</span>
          </div>
        </div>
      )}
    </li>
  )
}
