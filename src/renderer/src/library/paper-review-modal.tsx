import { useCallback, useEffect, useState } from 'react'
import type { PaperDetail } from '../../../shared/library'
import type { PaperReviewItem } from '../../../shared/paper'
import type {
  PaperReviewProofreadContext,
  ProofreadCandidate,
  ProofreadImpactReport
} from '../../../shared/pdf-proofread'
import type { PdfSourceIdentity } from '../../../shared/pdf-preview'
import {
  applyPaperReviewProofread,
  loadPaperReviewContext,
  previewPaperReviewProofread,
  relocatePaperReviewSource
} from '../api'
import { showToast } from '../components/toast-store'
import { PdfPageViewer } from './pdf-page-viewer'
import { ProofreadEditor } from './proofread-editor'

/**
 * 随卷持久化的待核对项原页核对与校对弹层：
 * - 重启后可直接定位原页、进入校对、预览差异与影响并原位补回；
 * - 原 PDF 缺失或不匹配时明确说明，支持重新指定并校验指纹，保留待核对进度，禁止修改原 PDF。
 */
export function PaperReviewModal({
  paper,
  initialItemId,
  onClose,
  onJumpToUnit,
  onResolved
}: {
  paper: PaperDetail
  initialItemId?: string | null
  onClose: () => void
  onJumpToUnit?: (unitId: string) => void
  onResolved?: (paperId: string) => void
}) {
  const [items, setItems] = useState<PaperReviewItem[]>(() => [...paper.reviewItems])
  const [selectedId, setSelectedId] = useState<string>(
    () =>
      (initialItemId && paper.reviewItems.some((item) => item.id === initialItemId)
        ? initialItemId
        : paper.reviewItems[0]?.id) ?? ''
  )
  const [editingContext, setEditingContext] = useState<PaperReviewProofreadContext | null>(null)
  const [loadingEdit, setLoadingEdit] = useState(false)
  const [revisionHash, setRevisionHash] = useState<string | null>(null)
  const [sourceOverride, setSourceOverride] = useState<{
    filePath: string
    fileName: string
  } | null>(null)
  const [sourceNotice, setSourceNotice] = useState<string | null>(null)

  useEffect(() => {
    setItems([...paper.reviewItems])
  }, [paper.reviewItems])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (editingContext) {
          setEditingContext(null)
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editingContext, onClose])

  const selected: PaperReviewItem | null =
    items.find((item) => item.id === selectedId) ?? items[0] ?? null

  const effectiveFilePath =
    sourceOverride?.filePath || selected?.sourcePath || paper.sourcePath || ''
  const effectiveFileName =
    sourceOverride?.fileName || selected?.sourcePdf || paper.sourcePdf || `${paper.id}.pdf`

  const source: PdfSourceIdentity | null =
    selected && effectiveFilePath
      ? {
          sha256: selected.sourceSha256 || paper.sourceSha256 || '',
          fileName: effectiveFileName,
          filePath: effectiveFilePath,
          fileSize: 0,
          mtimeMs: 0,
          pageCount: paper.pageCount ?? selected.region.page,
          compatibility: 'compatible',
          verifiedSampleKey: null
        }
      : null

  const handleStartProofread = useCallback(
    async (item: PaperReviewItem) => {
      setSelectedId(item.id)
      setLoadingEdit(true)
      setRevisionHash(null)
      setSourceNotice(null)
      try {
        const ctx = await loadPaperReviewContext({
          paperId: paper.id,
          reviewItemId: item.id
        })
        if (!ctx) {
          showToast({ message: '未找到该待核对项，可能已处理。', tone: 'error' })
          return
        }
        setEditingContext(ctx)
      } finally {
        setLoadingEdit(false)
      }
    },
    [paper.id]
  )

  const handleRelocateSource = useCallback(async () => {
    setSourceNotice(null)
    const res = await relocatePaperReviewSource({ paperId: paper.id })
    if (res.status === 'cancelled') return
    if (res.status === 'relocated') {
      setSourceOverride({ filePath: res.filePath, fileName: res.fileName })
      showToast({ message: `已核验并重新关联原 PDF：${res.fileName}` })
      return
    }
    setSourceNotice(res.message)
  }, [paper.id])

  const handlePreviewProofread = useCallback(
    async (candidate: ProofreadCandidate): Promise<ProofreadImpactReport | null> => {
      if (!editingContext) return null
      const res = await previewPaperReviewProofread({
        paperId: paper.id,
        reviewItemId: editingContext.reviewItem.id,
        candidate
      })
      if (res.status !== 'ready') {
        showToast({ message: res.message, tone: 'error' })
        return null
      }
      setRevisionHash(res.impact.revisionHash)
      return res.impact
    },
    [editingContext, paper.id]
  )

  const handleApplyProofread = useCallback(
    async (candidate: ProofreadCandidate): Promise<{ ok: boolean; message?: string }> => {
      if (!editingContext) return { ok: false, message: '当前不在校对状态。' }
      const res = await applyPaperReviewProofread({
        paperId: paper.id,
        reviewItemId: editingContext.reviewItem.id,
        candidate,
        ...(revisionHash === null ? {} : { expectedRevisionHash: revisionHash })
      })
      if (res.status !== 'applied') {
        return { ok: false, message: res.message }
      }
      const resolvedId = editingContext.reviewItem.id
      const remaining = items.filter((i) => i.id !== resolvedId)
      setItems(remaining)
      setEditingContext(null)
      setSelectedId(remaining[0]?.id ?? '')
      showToast({ message: `已原位补回：${res.resolvedSummary}` })
      onResolved?.(paper.id)
      if (remaining.length === 0) {
        onClose()
      }
      return { ok: true }
    },
    [editingContext, items, onClose, onResolved, paper.id, revisionHash]
  )

  return (
    <div className="pdf-preview-backdrop" role="presentation">
      <div
        className="pdf-preview-dialog paper-review-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本卷待核对项原页对照"
      >
        <header className="pdf-preview-header">
          <div className="pdf-preview-header-main">
            <p className="eyebrow">本卷待核对项 · 对照原页校对后原位补回（不修改原 PDF）</p>
            <h2 className="pdf-preview-title">{paper.title}</h2>
          </div>
          <div className="pdf-preview-header-actions">
            <button
              type="button"
              className="button button-small"
              onClick={() => void handleRelocateSource()}
            >
              重新指定原 PDF
            </button>
            {selected?.unitId && onJumpToUnit ? (
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  onJumpToUnit(selected.unitId!)
                  onClose()
                }}
              >
                定位到单元
              </button>
            ) : null}
            <button type="button" className="button button-small" onClick={onClose}>
              关闭核对
            </button>
          </div>
        </header>

        {sourceNotice ? (
          <div className="pdf-import-alert" role="alert">
            {sourceNotice}
          </div>
        ) : null}

        <div className="pdf-preview-body">
          <div className="pdf-preview-left">
            <div className="pdf-preview-scroll">
              {editingContext ? (
                <ProofreadEditor
                  title={`校对：${editingContext.reviewItem.unitLabel}${
                    editingContext.reviewItem.itemRef &&
                    editingContext.reviewItem.itemRef !== editingContext.reviewItem.unitLabel
                      ? ` · ${editingContext.reviewItem.itemRef}`
                      : ''
                  }`}
                  subtitle={editingContext.reviewItem.reason}
                  initialCandidate={editingContext.candidate}
                  units={editingContext.units}
                  onPreview={handlePreviewProofread}
                  onApply={handleApplyProofread}
                  onCancel={() => setEditingContext(null)}
                />
              ) : items.length === 0 ? (
                <p className="empty-line">本卷待核对项已全部处理完成。</p>
              ) : (
                <ul className="pdf-anomaly-list">
                  {items.map((item) => {
                    const active = selected?.id === item.id
                    return (
                      <li key={item.id}>
                        <div
                          className={`pdf-anomaly-card is-${item.severity}${active ? ' is-selected' : ''}`}
                        >
                          <button
                            type="button"
                            className="pdf-anomaly-card-main"
                            aria-current={active ? 'true' : undefined}
                            onClick={() => setSelectedId(item.id)}
                          >
                            <div className="pdf-anomaly-top">
                              <span className="pdf-anomaly-section">
                                {item.unitLabel}
                                {item.itemRef && item.itemRef !== item.unitLabel
                                  ? ` · ${item.itemRef}`
                                  : ''}
                              </span>
                              <span className="pdf-anomaly-page">第 {item.region.page} 页</span>
                            </div>
                            <p className="pdf-anomaly-msg">{item.reason}</p>
                            {item.excerpt ? (
                              <p className="pdf-anomaly-excerpt">{item.excerpt}</p>
                            ) : null}
                          </button>
                          {item.kind !== 'excluded' ? (
                            <div className="pdf-anomaly-actions">
                              <button
                                type="button"
                                className="button button-small button-primary"
                                disabled={loadingEdit}
                                onClick={() => void handleStartProofread(item)}
                              >
                                {loadingEdit && active ? '正在加载…' : '开始校对'}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>

          <div className="pdf-preview-right">
            {source && selected ? (
              <PdfPageViewer source={source} focusRegion={selected.region} />
            ) : (
              <div className="pdf-viewer-state">
                <p>
                  该卷未记录或找不到本机原 PDF，待核对进度已完整保留。您可点击上方「重新指定原 PDF」按指纹核验，或直接对照纸卷校对。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
