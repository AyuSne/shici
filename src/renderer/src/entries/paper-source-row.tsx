import { useState } from 'react'
import type { EntryPaperOccurrence } from '../../../shared/entries'
import { PaperTextSpan } from '../reading/paper-text'
import { paperTargetOf } from '../reading/paper-text'

/**
 * 词条页里的一条卷面出处：把当时圈下的词形标在选项全文、词库项或题干里，
 * 下面写清它属于哪套卷的哪个单元、哪一题哪一项。
 *
 * 「回到原文」跳到卷面里的那一处；「重新圈定」就在这一段原文里换范围，
 * 不回到别处乱找；删除与正文原句一样先删除再给 5 秒撤销。
 */
export function PaperSourceRow({
  occurrence,
  focused = false,
  busy,
  reselecting,
  onBack,
  onStartReselect,
  onCancelReselect,
  onReselect,
  onRequestDelete
}: {
  occurrence: EntryPaperOccurrence
  focused?: boolean
  busy: boolean
  reselecting: boolean
  onBack: () => void
  onStartReselect: () => void
  onCancelReselect: () => void
  onReselect: (start: number, end: number) => void
  onRequestDelete: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const start = occurrence.surfaceOffset
  const end = start + occurrence.surface.length
  const canHighlight = start >= 0 && end <= occurrence.text.length

  return (
    <li
      className="entry-sentence entry-paper-source"
      data-entry-paper-source-id={occurrence.id}
      data-focused={focused ? 'true' : undefined}
    >
      <blockquote className="entry-sentence-text">
        {reselecting ? (
          <PaperTextSpan
            text={occurrence.text}
            target={paperTargetOf(occurrence.targetKind, occurrence.targetId)}
            from={0}
            to={occurrence.text.length}
            binding={{
              marks: [],
              active: {
                targetKey: `${occurrence.targetKind}:${occurrence.targetId}`,
                entryId: null,
                label: occurrence.surface,
                start: canHighlight ? start : 0,
                end: canHighlight ? end : occurrence.text.length
              },
              onSelect: (_target, range) => onReselect(range.start, range.end),
              onReject: () => undefined
            }}
          />
        ) : canHighlight ? (
          <>
            {occurrence.text.slice(0, start)}
            <mark className="entry-surface">{occurrence.surface}</mark>
            {occurrence.text.slice(end)}
          </>
        ) : (
          occurrence.text
        )}
      </blockquote>
      <p className="entry-sentence-source">
        {occurrence.paperTitle} · {occurrence.unitLabel} · {occurrence.targetLabel}
        {occurrence.page === null ? '' : ` · 第 ${occurrence.page} 页`}
        {occurrence.missing ? ' · 这一版卷面已对不上，保留了当时的文字' : ''}
      </p>

      {reselecting ? (
        <div className="entry-sentence-actions">
          <span className="entry-reselect-hint">在这一段原文里重新圈一圈。</span>
          <button type="button" className="entry-action" onClick={onCancelReselect}>
            <span className="entry-action-label">取消重新圈定</span>
          </button>
        </div>
      ) : (
        <div className="entry-sentence-actions">
          <button type="button" className="entry-action" aria-label="回到原文" onClick={onBack}>
            <span className="entry-action-icon" aria-hidden="true">
              ↗
            </span>
            <span className="entry-action-label">回到原文</span>
          </button>
          <div className="entry-sentence-more">
            <button
              type="button"
              className="entry-action entry-action-more"
              aria-label="更多出处操作"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              ···
            </button>
            {menuOpen ? (
              <div className="entry-menu" role="menu" aria-label="卷面出处操作">
                <button
                  type="button"
                  role="menuitem"
                  className="entry-menu-item"
                  disabled={occurrence.missing}
                  onClick={() => {
                    setMenuOpen(false)
                    onStartReselect()
                  }}
                >
                  重新圈定
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="entry-menu-item entry-action-danger"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false)
                    onRequestDelete()
                  }}
                >
                  删除
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </li>
  )
}
