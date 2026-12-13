import { useState } from 'react'
import type { EntryRelinkPending } from '../../../shared/entries'

/**
 * 词条页里的一处「待重新关联」：
 * 旧文、词形、范围、旧版出处与学习关系都还在；选一个候选位置接回原处，或取消这条旧出处。
 * 接回沿用原来的记录 id 与收集时间，所以不会多算一处。
 */
export function RelinkRow({
  pending,
  busy,
  onRelink,
  onDismiss
}: {
  pending: EntryRelinkPending
  busy: boolean
  onRelink: (candidateId: string, start: number, end: number) => void
  onDismiss: () => void
}) {
  const [confirmDismiss, setConfirmDismiss] = useState(false)
  const start = pending.surfaceOffset
  const end = start + pending.surface.length
  const canHighlight = start >= 0 && end <= pending.text.length

  return (
    <li
      className="entry-sentence entry-relink"
      data-entry-relink-id={pending.id}
      aria-label="待重新关联的旧出处"
    >
      <blockquote className="entry-sentence-text">
        {canHighlight ? (
          <>
            {pending.text.slice(0, start)}
            <mark className="entry-surface">{pending.surface}</mark>
            {pending.text.slice(end)}
          </>
        ) : (
          pending.text
        )}
      </blockquote>

      <p className="entry-sentence-source">
        {pending.sourceLabel}
        {pending.page === null ? '' : ` · 第 ${pending.page} 页`}
        {' · '}旧版出处：{pending.sourcePdf}
        {pending.sourceVersion === null ? '' : `（第 ${pending.sourceVersion} 版）`}
        {pending.reason === 'ambiguous'
          ? ' · 有多处能对上'
          : pending.reason === 'changed'
            ? ' · 所选词已改变'
            : ' · 新版里找不到这一句'}
      </p>
      <p className="entry-relink-message">{pending.message}</p>

      {pending.candidates.length > 0 ? (
        <ul className="entry-relink-candidates" aria-label="可以接回的位置">
          {pending.candidates.map((candidate) => (
            <li key={candidate.id} className="entry-relink-candidate">
              <div className="entry-relink-candidate-main">
                <span className="entry-relink-candidate-label">{candidate.label}</span>
                <span className="entry-relink-candidate-note">{candidate.note}</span>
                <p className="entry-relink-candidate-text">
                  {candidate.text.slice(0, candidate.start)}
                  <mark className="entry-surface">
                    {candidate.text.slice(candidate.start, candidate.end)}
                  </mark>
                  {candidate.text.slice(candidate.end)}
                </p>
              </div>
              <button
                type="button"
                className="button button-small button-primary"
                disabled={busy}
                aria-label={`接回此处：${candidate.label}`}
                onClick={() => onRelink(candidate.id, candidate.start, candidate.end)}
              >
                接回此处
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="entry-relink-empty">新版里没有可以接回的位置，可先查看旧文，或取消这条旧出处。</p>
      )}

      {confirmDismiss ? (
        <div className="entry-sentence-actions">
          <span className="entry-reselect-hint">
            取消后这条旧出处不再保留；词条与学习内容不受影响。
          </span>
          <button
            type="button"
            className="button button-small"
            disabled={busy}
            onClick={() => setConfirmDismiss(false)}
          >
            保留
          </button>
          <button
            type="button"
            className="button button-small entry-action-danger"
            disabled={busy}
            onClick={onDismiss}
          >
            确认取消这条旧出处
          </button>
        </div>
      ) : (
        <div className="entry-sentence-actions">
          <button
            type="button"
            className="button button-small"
            disabled={busy}
            onClick={() => setConfirmDismiss(true)}
          >
            取消这条旧出处
          </button>
        </div>
      )}
    </li>
  )
}
