import { useCallback, useEffect, useState } from 'react'
import type { PaperDetail } from '../../../shared/library'
import type {
  PaperUnitProofreadContext,
  ProofreadCandidate,
  ProofreadImpactReport
} from '../../../shared/pdf-proofread'
import {
  applyPaperUnitProofread,
  loadPaperUnitProofread,
  previewPaperUnitProofread
} from '../api'
import { showToast } from '../components/toast-store'
import { PdfPageViewer } from './pdf-page-viewer'
import { ProofreadEditor } from './proofread-editor'

/**
 * 导入后的主动校对：不依赖待核对项，任选一个单元对照原页修正文字、断段与题目归属。
 * 提交前先看差异与影响；已有收集按唯一对应对接回，接不上的保留待重新关联。
 */
export function PaperProofreadModal({
  paper,
  onClose,
  onApplied
}: {
  paper: PaperDetail
  onClose: () => void
  onApplied?: (paperId: string) => void
}) {
  const [selectedUnitId, setSelectedUnitId] = useState<string>(
    () => paper.units[0]?.unitId ?? ''
  )
  const [context, setContext] = useState<PaperUnitProofreadContext | null>(null)
  const [loading, setLoading] = useState(false)
  const [revisionHash, setRevisionHash] = useState<string | null>(null)
  const [appliedSummary, setAppliedSummary] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (context) setContext(null)
      else onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [context, onClose])

  const handleStart = useCallback(
    async (unitId: string) => {
      setSelectedUnitId(unitId)
      setLoading(true)
      setAppliedSummary(null)
      try {
        const loaded = await loadPaperUnitProofread({ paperId: paper.id, unitId })
        if (!loaded) {
          showToast({ message: '未找到这个单元，可能已被删除。', tone: 'error' })
          return
        }
        setContext(loaded)
        setRevisionHash(loaded.revisionHash)
      } finally {
        setLoading(false)
      }
    },
    [paper.id]
  )

  const handlePreview = useCallback(
    async (candidate: ProofreadCandidate): Promise<ProofreadImpactReport | null> => {
      if (!context) return null
      const res = await previewPaperUnitProofread({
        paperId: paper.id,
        unitId: context.unit.unitId,
        candidate
      })
      if (res.status !== 'ready') {
        showToast({ message: res.message, tone: 'error' })
        return null
      }
      setRevisionHash(res.impact.revisionHash)
      return res.impact
    },
    [context, paper.id]
  )

  const handleApply = useCallback(
    async (candidate: ProofreadCandidate): Promise<{ ok: boolean; message?: string }> => {
      if (!context) return { ok: false, message: '当前不在校对状态。' }
      const res = await applyPaperUnitProofread({
        paperId: paper.id,
        unitId: context.unit.unitId,
        candidate,
        ...(revisionHash === null ? {} : { expectedRevisionHash: revisionHash })
      })
      if (res.status !== 'applied') {
        return { ok: false, message: res.message }
      }
      const summary = res.resolvedSummary
      setAppliedSummary(summary)
      setContext(null)
      showToast({ message: `已保存校对：${summary}` })
      onApplied?.(paper.id)
      return { ok: true }
    },
    [context, onApplied, paper.id, revisionHash]
  )

  const selectedUnit = paper.units.find((unit) => unit.unitId === selectedUnitId) ?? null
  const focusRegion =
    context === null
      ? null
      : context.candidate.kind === 'passage'
        ? context.candidate.paragraphs[0]?.region ?? null
        : context.candidate.kind === 'unit'
          ? (context.candidate.questions[0]?.region ??
            context.candidate.paragraphs[0]?.region ??
            context.candidate.wordBank[0]?.region ??
            {
              page: context.unit.pageStart ?? 1,
              x: 0.08,
              y: 0.1,
              width: 0.84,
              height: 0.3
            })
          : null

  return (
    <div className="pdf-preview-backdrop" role="presentation">
      <div
        className="pdf-preview-dialog paper-review-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="主动校对整卷单元"
      >
        <header className="pdf-preview-header">
          <div className="pdf-preview-header-main">
            <p className="eyebrow">主动校对 · 对照原页修正文字与结构（不修改原 PDF）</p>
            <h2 className="pdf-preview-title">{paper.title}</h2>
          </div>
          <div className="pdf-preview-header-actions">
            <button type="button" className="button button-small" onClick={onClose}>
              关闭校对
            </button>
          </div>
        </header>

        {appliedSummary === null ? null : (
          <div className="pdf-import-alert" role="status">
            {appliedSummary}
          </div>
        )}

        <div className="pdf-preview-body">
          <div className="pdf-preview-left">
            <div className="pdf-preview-scroll">
              {context ? (
                <>
                  <p className="paper-proofread-source">
                    {context.source
                      ? `来源文件：${context.source.fileName} · 指纹 ${context.source.sha256.slice(0, 12)}…`
                      : '这一卷没有记录本机原件，只校对已保存的文字。'}
                    {context.sourceVersion === null
                      ? ''
                      : ` · 目标版本：第 ${context.sourceVersion} 版`}
                  </p>
                  <ProofreadEditor
                    title={`校对：${context.unit.partLabel} · ${context.unit.label}`}
                    subtitle="只有主动进入校对才能改卷面；已有收集会按唯一对应对接回，接不上的保留待重新关联。"
                    initialCandidate={context.candidate}
                    units={context.units}
                    onPreview={handlePreview}
                    onApply={handleApply}
                    onCancel={() => setContext(null)}
                  />
                </>
              ) : (
                <ul className="pdf-anomaly-list" aria-label="可校对的卷内单元">
                  {paper.units.map((unit) => {
                    const active = unit.unitId === selectedUnitId
                    return (
                      <li key={unit.unitId}>
                        <div className={`pdf-anomaly-card${active ? ' is-selected' : ''}`}>
                          <div className="pdf-anomaly-card-main">
                            <div className="pdf-anomaly-top">
                              <span className="pdf-anomaly-section">{unit.label}</span>
                              <span className="pdf-anomaly-page">{unit.partLabel}</span>
                            </div>
                            <p className="pdf-anomaly-msg">
                              {unit.questionCount > 0 ? `${unit.questionCount} 题` : ''}
                              {unit.wordBankCount > 0 ? ` · 词库 ${unit.wordBankCount} 词` : ''}
                              {unit.articleId !== null ? ' · 含正文' : ''}
                            </p>
                          </div>
                          <div className="pdf-anomaly-actions">
                            <button
                              type="button"
                              className="button button-small button-primary"
                              disabled={loading}
                              onClick={() => void handleStart(unit.unitId)}
                            >
                              {loading && active ? '正在加载…' : '开始校对'}
                            </button>
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>

          <div className="pdf-preview-right">
            {context?.source && focusRegion ? (
              <PdfPageViewer source={context.source} focusRegion={focusRegion} />
            ) : selectedUnit && paper.sourcePath ? (
              <div className="pdf-viewer-state">
                <p>选择一个单元开始校对，右侧会对照这一卷的原页。</p>
              </div>
            ) : (
              <div className="pdf-viewer-state">
                <p>
                  该卷未记录本机原 PDF。仍可直接校对已保存的文字；需要对照原页时可在文章库重新指定原文件。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
