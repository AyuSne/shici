import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PdfExamPreview,
  PdfImportDisposition,
  PdfImportPlan,
  PdfImportUnitAction,
  PdfPageRegion,
  PdfPreviewAnomaly,
  PdfPreviewQuestion,
  PdfPreviewSection,
  PdfRejectReason
} from '../../../shared/pdf-preview'
import type {
  ProofreadCandidate,
  ProofreadImpactReport,
  ProofreadUnitChoice
} from '../../../shared/pdf-proofread'
import {
  applyPdfProofreadRequest,
  cancelPdfPreview,
  confirmPdfImportRequest,
  loadPdfImportPlan,
  pickLocalPdf,
  previewPdfProofreadRequest,
  startPdfPreview
} from '../api'
import { showToast } from '../components/toast-store'
import { PdfPageViewer } from './pdf-page-viewer'
import { ProofreadEditor } from './proofread-editor'

export type PdfPreviewModalState =
  | { phase: 'parsing'; requestId: string; filePath: string; fileName: string }
  | {
      phase: 'rejected'
      requestId: string
      filePath: string
      fileName: string
      reason: PdfRejectReason
      message: string
      detail?: string
    }
  | { phase: 'ready'; requestId: string; previewId: string | null; preview: PdfExamPreview }

export type PdfImportSuccessPayload = {
  paperId: string
  paperTitle: string
  firstArticleId: string | null
  addedUnits: number
  addedArticles: number
  filledUnits: number
  reviewItemCount: number
  alreadyUpToDate: boolean
}

type PreviewTab = 'structure' | 'anomalies' | 'excluded'

const REJECT_TITLE: Record<PdfRejectReason, string> = {
  unopenable: '无法打开所选 PDF',
  corrupted: 'PDF 文件已损坏或格式无效',
  'scanned-image-only': '检测到纯图片扫描件（无可用文字层）',
  'unrecognized-structure': '未能识别为同版式四六级试卷'
}

const DISPOSITION_COPY: Record<
  PdfImportDisposition,
  { heading: string; confirmLabel: string }
> = {
  new: { heading: '导入比对：新增整卷', confirmLabel: '确认导入' },
  partial: { heading: '导入比对：先收可靠部分，异常项留待核对', confirmLabel: '确认导入可靠部分' },
  'fill-missing': { heading: '导入比对：同原件补齐缺失单元', confirmLabel: '补齐缺失单元' },
  'new-version': {
    heading: '导入比对：同卷另一版本，优先补缺并保护已有记录',
    confirmLabel: '按新版补缺并保留收集'
  },
  duplicate: { heading: '导入比对：已有相同原件，保留不建副本', confirmLabel: '确认导入' },
  conflict: { heading: '导入比对：同场次不同版本冲突，保住已有内容', confirmLabel: '确认导入' },
  blocked: { heading: '导入比对：主体无法确认，暂不导入', confirmLabel: '确认导入' }
}

const UNIT_ACTION_LABEL: Record<PdfImportUnitAction, string> = {
  add: '新增',
  preserve: '保留',
  fill: '补缺',
  update: '更新到新版',
  omitted: '原卷省略',
  isolated: '隔离待核对'
}

function statusBadgeLabel(status: PdfPreviewSection['status']): string {
  if (status === 'omitted') return '原卷省略'
  if (status === 'needs-review') return '待核对'
  return '可靠内容'
}

export function PdfPreviewModal({
  initialFile,
  onClose,
  onImported,
  onOpenExistingPaper
}: {
  initialFile: { filePath: string; fileName: string }
  onClose: () => void
  onImported?: (result: PdfImportSuccessPayload) => void
  onOpenExistingPaper?: (paperId: string) => void
}) {
  const requestSeq = useRef(0)
  const activeRequestRef = useRef<string | null>(null)
  const confirmingRef = useRef(false)
  const [state, setState] = useState<PdfPreviewModalState>({
    phase: 'parsing',
    requestId: 'init',
    filePath: initialFile.filePath,
    fileName: initialFile.fileName
  })
  const [importPlan, setImportPlan] = useState<PdfImportPlan | null>(null)
  const [planMessage, setPlanMessage] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [activeTab, setActiveTab] = useState<PreviewTab>('structure')
  const [expandedSections, setExpandedSections] = useState<string[]>([])
  const [focusRegion, setFocusRegion] = useState<PdfPageRegion | null>(null)
  const [proofreadTarget, setProofreadTarget] = useState<{
    sectionId: string
    title: string
    subtitle?: string
    candidate: ProofreadCandidate
  } | null>(null)

  const refreshPlan = useCallback(async (previewId: string, requestId: string) => {
    setPlanMessage(null)
    const planRes = await loadPdfImportPlan({ previewId })
    if (activeRequestRef.current !== requestId) return
    if (planRes.status === 'ready') {
      setImportPlan(planRes.plan)
    } else {
      setImportPlan(null)
      setPlanMessage(planRes.message)
    }
  }, [])

  const runPreview = useCallback(async (filePath: string, fileName: string) => {
    const previousId = activeRequestRef.current
    if (previousId) {
      void cancelPdfPreview({ requestId: previousId })
    }
    requestSeq.current += 1
    const requestId = `pdf-preview-${requestSeq.current}`
    activeRequestRef.current = requestId

    setState({ phase: 'parsing', requestId, filePath, fileName })
    setImportPlan(null)
    setPlanMessage(null)
    setConfirming(false)
    confirmingRef.current = false
    setFocusRegion(null)
    setProofreadTarget(null)
    setExpandedSections([])
    setActiveTab('structure')

    const result = await startPdfPreview({ requestId, filePath })
    // 渲染层同样做防乱序检查：晚于新任务 B 返回的旧任务 A 直接丢弃
    if (activeRequestRef.current !== requestId) {
      return
    }
    if (result.status === 'cancelled') {
      return
    }
    if (result.status === 'rejected') {
      setState({
        phase: 'rejected',
        requestId,
        filePath: result.filePath,
        fileName: result.fileName,
        reason: result.reason,
        message: result.message,
        ...(result.detail ? { detail: result.detail } : {})
      })
      return
    }
    const previewId = result.previewId ?? null
    setState({ phase: 'ready', requestId, previewId, preview: result.preview })
    const firstRegion =
      result.preview.anomalies[0]?.region ?? result.preview.sections[0]?.region ?? null
    setFocusRegion(firstRegion)
    if (previewId) {
      void refreshPlan(previewId, requestId)
    }
  }, [refreshPlan])

  useEffect(() => {
    void runPreview(initialFile.filePath, initialFile.fileName)
    return () => {
      if (activeRequestRef.current) {
        void cancelPdfPreview({ requestId: activeRequestRef.current })
      }
    }
  }, [initialFile.filePath, initialFile.fileName, runPreview])

  const handleCancelAndClose = useCallback(() => {
    if (activeRequestRef.current) {
      void cancelPdfPreview({ requestId: activeRequestRef.current })
      activeRequestRef.current = null
    }
    onClose()
  }, [onClose])

  const handlePickAnother = useCallback(async () => {
    const picked = await pickLocalPdf()
    if (picked.status === 'picked') {
      await runPreview(picked.filePath, picked.fileName)
    }
  }, [runPreview])

  const handleConfirmImport = useCallback(async () => {
    if (state.phase !== 'ready' || !state.previewId || !importPlan || !importPlan.canConfirm) {
      return
    }
    if (confirmingRef.current) return
    confirmingRef.current = true
    setConfirming(true)
    setPlanMessage(null)
    const requestId = state.requestId
    try {
      const result = await confirmPdfImportRequest({
        previewId: state.previewId,
        expectedPlanHash: importPlan.planHash
      })
      if (activeRequestRef.current !== requestId) return

      if (result.status === 'imported') {
        onImported?.({
          paperId: result.paperId,
          paperTitle: result.paperTitle,
          firstArticleId: result.firstArticleId,
          addedUnits: result.addedUnits,
          addedArticles: result.addedArticles,
          filledUnits: result.filledUnits,
          reviewItemCount: result.reviewItemCount,
          alreadyUpToDate: result.alreadyUpToDate
        })
        onClose()
        return
      }

      if (result.status === 'stale') {
        setPlanMessage(result.message)
        if (result.plan) {
          setImportPlan(result.plan)
        } else {
          setImportPlan(null)
          // 源文件或预览版本已变化时停下并自动刷新预览
          void runPreview(state.preview.source.filePath, state.preview.source.fileName)
        }
        return
      }

      setPlanMessage(result.message)
      if (result.plan) {
        setImportPlan(result.plan)
      }
    } finally {
      confirmingRef.current = false
      setConfirming(false)
    }
  }, [importPlan, onClose, onImported, runPreview, state])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (confirmingRef.current) return
        if (proofreadTarget !== null) {
          setProofreadTarget(null)
          return
        }
        handleCancelAndClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleCancelAndClose, proofreadTarget])

  const previewUnits: ProofreadUnitChoice[] =
    state.phase === 'ready'
      ? state.preview.sections.map((sec) => ({
          unitId: sec.id,
          unitKind: sec.kind,
          label: sec.title,
          groups: (sec.questionGroups ?? []).map((g) => ({
            groupId: g.id,
            prompt: g.prompt,
            questionNumbers: [...g.questionNumbers]
          }))
        }))
      : []

  const openQuestionProofread = (
    section: PdfPreviewSection,
    q: PdfPreviewQuestion,
    subtitle?: string
  ): void => {
    const group = (section.questionGroups ?? []).find((g) =>
      g.questionNumbers.includes(q.number)
    )
    const itemId = q.itemId ?? `${section.id}:q-${q.number}`
    setFocusRegion({ ...q.region })
    setProofreadTarget({
      sectionId: section.id,
      title: `校对：${section.title} · 第 ${q.number} 题`,
      subtitle,
      candidate: {
        kind: 'question',
        unitId: section.id,
        unitKind: section.kind,
        question: {
          itemId,
          number: q.number,
          stem: q.stem,
          layout: q.layout,
          targetUnitId: section.id,
          targetGroupId: group?.id ?? null,
          region: q.region,
          options: q.options.map((o, idx) => ({
            optionId: o.optionId ?? `${itemId}:opt-${idx}`,
            letter: o.letter,
            text: o.text,
            region: o.region
          }))
        }
      }
    })
  }

  const openPassageProofread = (section: PdfPreviewSection, subtitle?: string): void => {
    setFocusRegion({ ...(section.paragraphs[0]?.region ?? section.region) })
    setProofreadTarget({
      sectionId: section.id,
      title: `校对正文：${section.title}`,
      subtitle,
      candidate: {
        kind: 'passage',
        unitId: section.id,
        unitKind: section.kind,
        articleId: null,
        paragraphs: section.paragraphs.map((p) => ({
          id: p.id,
          letter: p.letter,
          text: p.text,
          region: p.region
        }))
      }
    })
  }

  const openWordBankProofread = (section: PdfPreviewSection, subtitle?: string): void => {
    setFocusRegion({ ...(section.wordBank[0]?.region ?? section.region) })
    setProofreadTarget({
      sectionId: section.id,
      title: `校对词库：${section.title}`,
      subtitle,
      candidate: {
        kind: 'word-bank',
        unitId: section.id,
        unitKind: section.kind,
        wordBank: section.wordBank.map((w, idx) => ({
          itemId: `${section.id}:wb-${idx}`,
          letter: w.letter,
          word: w.word,
          column: w.column,
          region: w.region
        }))
      }
    })
  }

  const openAnomalyProofread = (anomaly: PdfPreviewAnomaly): void => {
    if (state.phase !== 'ready') return
    const section = state.preview.sections.find((s) => s.id === anomaly.sectionId)
    if (!section) return
    setFocusRegion({ ...anomaly.region })
    if (anomaly.kind === 'cross-page-hyphen' && section.paragraphs.length > 0) {
      openPassageProofread(section, anomaly.message)
      return
    }
    if (anomaly.kind === 'incomplete-word-bank') {
      openWordBankProofread(section, anomaly.message)
      return
    }
    const numMatch = (anomaly.message + ' ' + anomaly.excerpt).match(/第\s*(\d+)\s*题|\bQ?(\d+)\b/i)
    const qNum = numMatch ? Number(numMatch[1] || numMatch[2]) : null
    if (qNum !== null) {
      const existing = section.questions.find((q) => q.number === qNum)
      if (existing) {
        openQuestionProofread(section, existing, anomaly.message)
        return
      }
      openQuestionProofread(
        section,
        {
          itemId: `${section.id}:q-${qNum}`,
          number: qNum,
          stem: '',
          layout: 'single-column',
          status: 'needs-review',
          options: [],
          region: anomaly.region
        },
        anomaly.message
      )
      return
    }
    if (section.paragraphs.length > 0) {
      openPassageProofread(section, anomaly.message)
      return
    }
    setProofreadTarget({
      sectionId: section.id,
      title: `校对单元：${section.title}`,
      subtitle: anomaly.message,
      candidate: {
        kind: 'unit',
        unitId: section.id,
        unitKind: section.kind,
        articleId: null,
        directions: section.directions,
        omissionNotice: section.omissionNotice,
        givenSentence: section.givenSentence,
        chinesePassage: section.chinesePassage,
        passageTitle: section.passageTitle,
        paragraphs: section.paragraphs.map((p) => ({
          id: p.id,
          letter: p.letter,
          text: p.text,
          region: p.region
        })),
        wordBank: section.wordBank.map((w, idx) => ({
          itemId: `${section.id}:wb-${idx}`,
          letter: w.letter,
          word: w.word,
          column: w.column,
          region: w.region
        })),
        questions: section.questions.map((q) => {
          const itemId = q.itemId ?? `${section.id}:q-${q.number}`
          return {
            itemId,
            number: q.number,
            stem: q.stem,
            layout: q.layout,
            targetUnitId: section.id,
            targetGroupId: null,
            region: q.region,
            options: q.options.map((o, idx) => ({
              optionId: o.optionId ?? `${itemId}:opt-${idx}`,
              letter: o.letter,
              text: o.text,
              region: o.region
            }))
          }
        })
      }
    })
  }

  const handlePreviewProofread = useCallback(
    async (candidate: ProofreadCandidate): Promise<ProofreadImpactReport | null> => {
      if (state.phase !== 'ready' || !state.previewId || !proofreadTarget) return null
      const res = await previewPdfProofreadRequest({
        previewId: state.previewId,
        sectionId: proofreadTarget.sectionId,
        candidate
      })
      if (res.status !== 'ready') {
        setPlanMessage(res.message)
        return null
      }
      return res.impact
    },
    [proofreadTarget, state]
  )

  const handleApplyProofread = useCallback(
    async (candidate: ProofreadCandidate): Promise<{ ok: boolean; message?: string }> => {
      if (state.phase !== 'ready' || !state.previewId || !proofreadTarget) {
        return { ok: false, message: '预览版本不可用。' }
      }
      const res = await applyPdfProofreadRequest({
        previewId: state.previewId,
        sectionId: proofreadTarget.sectionId,
        candidate
      })
      if (res.status !== 'applied') {
        return { ok: false, message: res.message }
      }
      setState((prev) =>
        prev.phase === 'ready' ? { ...prev, preview: res.preview } : prev
      )
      setImportPlan(res.plan)
      setProofreadTarget(null)
      showToast({ message: '已更新预览校对结果，可继续核对或确认导入。' })
      return { ok: true }
    },
    [proofreadTarget, state]
  )

  const toggleSection = (sectionId: string): void => {
    setExpandedSections((prev) =>
      prev.includes(sectionId) ? prev.filter((id) => id !== sectionId) : [...prev, sectionId]
    )
  }

  const jumpToRegion = (region: PdfPageRegion, sectionId?: string): void => {
    setFocusRegion({ ...region })
    if (sectionId && !expandedSections.includes(sectionId)) {
      setExpandedSections((prev) => [...prev, sectionId])
    }
  }

  return (
    <div className="pdf-preview-backdrop" role="presentation">
      <div
        className="pdf-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本地 PDF 安全预览"
      >
        <header className="pdf-preview-header">
          <div className="pdf-preview-header-main">
            <p className="eyebrow">离线安全预览 · 不写入正式资料</p>
            <h2 className="pdf-preview-title">
              {state.phase === 'ready' ? state.preview.paperTitle : state.fileName}
            </h2>
            {state.phase === 'ready' ? (
              <div className="pdf-preview-badges">
                <span
                  className={`pdf-badge ${state.preview.source.compatibility === 'verified-sample' ? 'pdf-badge-verified' : 'pdf-badge-compatible'}`}
                >
                  {state.preview.source.compatibility === 'verified-sample'
                    ? '已验证样本'
                    : '仅结构兼容'}
                </span>
                <span className="pdf-meta-chip">{state.preview.source.pageCount} 页</span>
                <span className="pdf-meta-chip">{state.preview.source.fileName}</span>
                <span className="pdf-meta-chip" title={`原件指纹 ${state.preview.source.sha256}`}>
                  指纹 {state.preview.source.sha256.slice(0, 8)}
                </span>
              </div>
            ) : null}
          </div>
          <div className="pdf-preview-header-actions">
            {state.phase === 'ready' && importPlan?.canConfirm ? (
              <button
                type="button"
                className="button button-primary button-small"
                disabled={confirming}
                onClick={() => void handleConfirmImport()}
              >
                {confirming
                  ? '正在导入…'
                  : DISPOSITION_COPY[importPlan.disposition].confirmLabel}
              </button>
            ) : state.phase === 'ready' &&
              (importPlan?.disposition === 'duplicate' || importPlan?.disposition === 'conflict') &&
              importPlan.existingPaperId &&
              onOpenExistingPaper ? (
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  onOpenExistingPaper(importPlan.existingPaperId!)
                  onClose()
                }}
              >
                {importPlan.disposition === 'duplicate' ? '打开已有整卷' : '查看已有整卷'}
              </button>
            ) : null}
            <button
              type="button"
              className="button button-small"
              disabled={confirming}
              onClick={() => void handlePickAnother()}
            >
              换一个文件
            </button>
            <button
              type="button"
              className="button button-small"
              disabled={confirming}
              onClick={handleCancelAndClose}
            >
              {state.phase === 'parsing' ? '取消解析' : '关闭预览'}
            </button>
          </div>
        </header>

        {state.phase === 'parsing' ? (
          <div className="pdf-preview-state" aria-busy="true">
            <p className="pdf-preview-state-title">正在离线识别「{state.fileName}」…</p>
            <p className="pdf-preview-state-desc">
              仅读取您选定的本机文件，不上传、不调用模型，也不会改动现有文章库、搜索或阅读进度。
            </p>
            <div className="pdf-preview-state-actions">
              <button type="button" className="button" onClick={handleCancelAndClose}>
                取消解析
              </button>
            </div>
          </div>
        ) : state.phase === 'rejected' ? (
          <div className="pdf-preview-state pdf-preview-state-error" role="alert">
            <p className="pdf-preview-state-title">{REJECT_TITLE[state.reason]}</p>
            <p className="pdf-preview-state-desc">{state.message}</p>
            <p className="pdf-preview-state-note">未创建空卷，现有正式学习资料与进度均未改动。</p>
            <div className="pdf-preview-state-actions">
              <button
                type="button"
                className="button button-primary"
                onClick={() => void runPreview(state.filePath, state.fileName)}
              >
                重试
              </button>
              <button type="button" className="button" onClick={() => void handlePickAnother()}>
                换一个文件
              </button>
              <button type="button" className="button" onClick={handleCancelAndClose}>
                关闭
              </button>
            </div>
          </div>
        ) : (
          <div className="pdf-preview-body">
            <div className="pdf-preview-left">
              <div
                className={`pdf-status-banner ${state.preview.hasAnomalies ? 'pdf-status-warning' : 'pdf-status-ok'}`}
                role="status"
              >
                {state.preview.statusBanner}
              </div>

              {importPlan !== null ? (
                <div
                  className={`pdf-import-plan is-${importPlan.disposition}`}
                  aria-label="导入前资料库比对"
                >
                  <div className="pdf-import-plan-row">
                    <strong>{DISPOSITION_COPY[importPlan.disposition].heading}</strong>
                    <span className="pdf-import-plan-counts">
                      新增 {importPlan.summary.addedUnits} 单元
                      {importPlan.summary.addedArticles > 0
                        ? `（${importPlan.summary.addedArticles} 篇）`
                        : ''}
                      {' · '}保留 {importPlan.summary.preservedUnits}
                      {' · '}补缺 {importPlan.summary.filledUnits}
                      {importPlan.summary.changedUnits > 0
                        ? ` · 变化 ${importPlan.summary.changedUnits}`
                        : ''}
                      {importPlan.summary.affectedCount > 0
                        ? ` · 受影响记录 ${importPlan.summary.affectedCount}`
                        : ''}
                      {' · '}待核对 {importPlan.summary.reviewItemCount}
                    </span>
                  </div>
                  {importPlan.blockReason ? (
                    <p className="pdf-import-plan-note">{importPlan.blockReason}</p>
                  ) : null}
                  {importPlan.units.length > 0 ? (
                    <ul className="pdf-import-plan-units" aria-label="逐单元比对范围">
                      {importPlan.units.map((u) => (
                        <li key={u.unitId} className={`pdf-plan-unit-chip is-${u.action}`}>
                          <span>{u.label}</span>
                          <span className="pdf-plan-unit-tag">{UNIT_ACTION_LABEL[u.action]}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {importPlan.changes.length > 0 ? (
                    <ul className="pdf-import-plan-changes" aria-label="与新版不同的单元">
                      {importPlan.changes.map((change) => (
                        <li key={change.unitId}>
                          <span className="pdf-plan-change-label">{change.label}</span>
                          <span className="pdf-plan-change-summary">{change.summary}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {importPlan.affected.length > 0 ? (
                    <div className="pdf-import-plan-affected" aria-label="会被触及的已有记录">
                      <p className="pdf-import-plan-note">
                        {importPlan.summary.relocatedCount} 处能唯一可靠对应，会自动接到新位置；
                        {importPlan.summary.pendingCount} 处接不上，提交后保留为待重新关联。
                      </p>
                      <ul>
                        {importPlan.affected.slice(0, 8).map((item, index) => (
                          <li key={`${item.unitId}-${item.entryMainForm}-${index}`}>
                            <span>{item.entryMainForm}</span>
                            <span className="pdf-plan-affected-surface">{item.surface}</span>
                            <span className="pdf-plan-affected-source">{item.sourceLabel}</span>
                            <span>{item.action === 'relocate' ? '自动接回' : '待重新关联'}</span>
                          </li>
                        ))}
                      </ul>
                      {importPlan.affected.length > 8 ? (
                        <p className="pdf-import-plan-note">
                          还有 {importPlan.affected.length - 8} 条受影响记录，提交后可到词条页逐条查看。
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {planMessage !== null ? (
                <div className="pdf-import-alert" role="alert">
                  <span>{planMessage}</span>
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() =>
                      void runPreview(
                        state.preview.source.filePath,
                        state.preview.source.fileName
                      )
                    }
                  >
                    重新预览
                  </button>
                </div>
              ) : null}

              <dl className="pdf-summary-grid" aria-label="试卷识别概览">
                <div>
                  <dt>考试</dt>
                  <dd>{state.preview.examLabel}</dd>
                </div>
                <div>
                  <dt>场次 / 套次</dt>
                  <dd>
                    {state.preview.sessionLabel} · {state.preview.setLabel}
                  </dd>
                </div>
                <div>
                  <dt>可收录 / 省略</dt>
                  <dd>
                    {state.preview.counts.reliableSections} 部分可靠 ·{' '}
                    {state.preview.counts.omittedSections} 处省略
                  </dd>
                </div>
                <div>
                  <dt>待核对 / 排除隔离</dt>
                  <dd>
                    {state.preview.counts.anomalyCount} 处待核对 ·{' '}
                    {state.preview.counts.excludedCount} 排除 /{' '}
                    {state.preview.counts.quarantinedCount} 隔离
                  </dd>
                </div>
              </dl>

              <div className="pdf-preview-tabs" role="tablist" aria-label="预览视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'structure'}
                  className={`pdf-tab ${activeTab === 'structure' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('structure')}
                >
                  试卷结构 ({state.preview.sections.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'anomalies'}
                  className={`pdf-tab ${activeTab === 'anomalies' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('anomalies')}
                >
                  待核对异常 ({state.preview.anomalies.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'excluded'}
                  className={`pdf-tab ${activeTab === 'excluded' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('excluded')}
                >
                  排除与隔离 ({state.preview.excludedBlocks.length})
                </button>
              </div>

              <div className="pdf-preview-scroll">
                {proofreadTarget !== null ? (
                  <ProofreadEditor
                    title={proofreadTarget.title}
                    subtitle={proofreadTarget.subtitle}
                    initialCandidate={proofreadTarget.candidate}
                    units={previewUnits}
                    onPreview={handlePreviewProofread}
                    onApply={handleApplyProofread}
                    onCancel={() => setProofreadTarget(null)}
                  />
                ) : activeTab === 'structure' ? (
                  <ul className="pdf-section-list">
                    {state.preview.sections.map((section) => {
                      const isExpanded = expandedSections.includes(section.id)
                      return (
                        <li key={section.id} className="pdf-section-card">
                          <div className="pdf-section-head">
                            <button
                              type="button"
                              className="pdf-section-toggle"
                              aria-expanded={isExpanded}
                              onClick={() => toggleSection(section.id)}
                            >
                              <span className="pdf-section-title">{section.title}</span>
                              <span className="pdf-section-meta">
                                {section.itemCountLabel}
                                {section.pageRange ? ` · ${section.pageRange}` : ''}
                              </span>
                            </button>
                            <div className="pdf-section-head-right">
                              <span className={`pdf-status-pill is-${section.status}`}>
                                {statusBadgeLabel(section.status)}
                              </span>
                              <button
                                type="button"
                                className="button button-small"
                                onClick={() => jumpToRegion(section.region)}
                              >
                                看原页
                              </button>
                            </div>
                          </div>

                          {isExpanded ? (
                            <div className="pdf-section-detail">
                              {section.omissionNotice ? (
                                <p className="pdf-omission-box">{section.omissionNotice}</p>
                              ) : null}

                              {section.givenSentence ? (
                                <div className="pdf-callout">
                                  <strong>作文给定句：</strong>
                                  <span>{section.givenSentence}</span>
                                </div>
                              ) : null}

                              {section.directions ? (
                                <p className="pdf-directions">{section.directions}</p>
                              ) : null}

                              {section.chinesePassage ? (
                                <div className="pdf-callout">
                                  <strong>翻译题中文原题：</strong>
                                  <p>{section.chinesePassage}</p>
                                </div>
                              ) : null}

                              {section.passageTitle ? (
                                <h4 className="pdf-passage-title">{section.passageTitle}</h4>
                              ) : null}

                              {section.paragraphs.length > 0 ? (
                                <div className="pdf-paragraphs">
                                  <div className="pdf-section-inline-bar">
                                    <button
                                      type="button"
                                      className="button button-small"
                                      onClick={() => openPassageProofread(section)}
                                    >
                                      校对正文
                                    </button>
                                  </div>
                                  {section.paragraphs.map((para) => (
                                    <div key={para.id} className="pdf-paragraph-row">
                                      <p className="pdf-paragraph-text">
                                        {para.letter ? <strong>{para.letter}. </strong> : null}
                                        {para.text}
                                      </p>
                                      {para.annotations.length > 0 ? (
                                        <p className="pdf-annotations-line">
                                          原文注释：
                                          {para.annotations
                                            .map((a) => `${a.surface}（${a.gloss}）`)
                                            .join('、')}
                                        </p>
                                      ) : null}
                                      {para.crossPageJoins.length > 0 ? (
                                        <div className="pdf-inline-links">
                                          {para.crossPageJoins.map((join, idx) => (
                                            <button
                                              key={`${para.id}-join-${idx}`}
                                              type="button"
                                              className="pdf-jump-chip"
                                              onClick={() => jumpToRegion(join.region)}
                                            >
                                              核对跨页断词「{join.joinedWord}」· 第{' '}
                                              {join.region.page} 页
                                            </button>
                                          ))}
                                        </div>
                                      ) : null}
                                    </div>
                                  ))}
                                </div>
                              ) : null}

                              {section.wordBank.length > 0 ? (
                                <div className="pdf-word-bank" aria-label="选词填空词库">
                                  <p className="pdf-subhead">
                                    词库（{section.wordBank.length} 词，点击可定位原页）
                                  </p>
                                  <div className="pdf-word-bank-grid">
                                    {section.wordBank.map((item) => (
                                      <button
                                        key={item.letter}
                                        type="button"
                                        className="pdf-word-bank-item"
                                        onClick={() => jumpToRegion(item.region)}
                                      >
                                        <strong>{item.letter}.</strong> {item.word}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {section.questions.length > 0 ? (
                                <ol className="pdf-question-list">
                                  {section.questions.map((q) => (
                                    <li key={q.number} className="pdf-question-item">
                                      <div className="pdf-question-head">
                                        <span className="pdf-question-num">第 {q.number} 题</span>
                                        {q.layout === 'double-column' ? (
                                          <span className="pdf-layout-tag">双栏选项</span>
                                        ) : null}
                                        <button
                                          type="button"
                                          className="pdf-jump-link"
                                          onClick={() => jumpToRegion(q.region)}
                                        >
                                          第 {q.region.page} 页
                                        </button>
                                        <button
                                          type="button"
                                          className="pdf-jump-link"
                                          onClick={() => openQuestionProofread(section, q)}
                                        >
                                          校对本题
                                        </button>
                                      </div>
                                      {q.stem ? <p className="pdf-question-stem">{q.stem}</p> : null}
                                      {q.options.length > 0 ? (
                                        <ul className="pdf-option-list">
                                          {q.options.map((opt) => (
                                            <li key={`${q.number}-${opt.letter}`}>
                                              <button
                                                type="button"
                                                className="pdf-option-btn"
                                                onClick={() => jumpToRegion(opt.region)}
                                              >
                                                <strong>{opt.letter}.</strong> {opt.text}
                                              </button>
                                            </li>
                                          ))}
                                        </ul>
                                      ) : null}
                                    </li>
                                  ))}
                                </ol>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                ) : activeTab === 'anomalies' ? (
                  state.preview.anomalies.length === 0 ? (
                    <p className="empty-line">未发现明显结构或排版异常。</p>
                  ) : (
                    <ul className="pdf-anomaly-list">
                      {state.preview.anomalies.map((anomaly) => (
                        <li key={anomaly.id}>
                          <div className={`pdf-anomaly-card is-${anomaly.severity}`}>
                            <button
                              type="button"
                              className="pdf-anomaly-card-main"
                              onClick={() => jumpToRegion(anomaly.region, anomaly.sectionId)}
                            >
                              <div className="pdf-anomaly-top">
                                <span className="pdf-anomaly-section">{anomaly.sectionLabel}</span>
                                <span className="pdf-anomaly-page">
                                  直达第 {anomaly.region.page} 页
                                </span>
                              </div>
                              <p className="pdf-anomaly-msg">{anomaly.message}</p>
                              {anomaly.excerpt ? (
                                <p className="pdf-anomaly-excerpt">{anomaly.excerpt}</p>
                              ) : null}
                            </button>
                            <div className="pdf-anomaly-actions">
                              <button
                                type="button"
                                className="button button-small button-primary"
                                onClick={() => openAnomalyProofread(anomaly)}
                              >
                                去校对
                              </button>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )
                ) : state.preview.excludedBlocks.length === 0 ? (
                  <p className="empty-line">未检测到需要排除的答案解析或疑似混入内容。</p>
                ) : (
                  <div className="pdf-excluded-wrap">
                    <p className="pdf-excluded-note">
                      合订本中的标准答案、解析、范文、参考译文与题面内疑似混入项均已拦截，不会进入可收录内容或摘要，且不提供一键放行。
                    </p>
                    <ul className="pdf-excluded-list">
                      {state.preview.excludedBlocks.map((block) => (
                        <li
                          key={block.id}
                          className={`pdf-excluded-card is-${block.disposition}`}
                        >
                          <div className="pdf-excluded-top">
                            <span className="pdf-status-pill is-excluded">
                              {block.disposition === 'quarantined' ? '疑似混入 · 已隔离' : '排除项'}
                            </span>
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => jumpToRegion(block.region)}
                            >
                              定位第 {block.region.page} 页
                            </button>
                          </div>
                          <p className="pdf-excluded-reason">{block.reason}</p>
                          <p className="pdf-excluded-excerpt">{block.excerpt}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>

            <div className="pdf-preview-right">
              <PdfPageViewer source={state.preview.source} focusRegion={focusRegion} />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
