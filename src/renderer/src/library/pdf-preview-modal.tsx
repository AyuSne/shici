import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PdfExamPreview,
  PdfPageRegion,
  PdfPreviewSection,
  PdfRejectReason
} from '../../../shared/pdf-preview'
import { cancelPdfPreview, pickLocalPdf, startPdfPreview } from '../api'
import { PdfPageViewer } from './pdf-page-viewer'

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
  | { phase: 'ready'; requestId: string; preview: PdfExamPreview }

type PreviewTab = 'structure' | 'anomalies' | 'excluded'

const REJECT_TITLE: Record<PdfRejectReason, string> = {
  unopenable: '无法打开所选 PDF',
  corrupted: 'PDF 文件已损坏或格式无效',
  'scanned-image-only': '检测到纯图片扫描件（无可用文字层）',
  'unrecognized-structure': '未能识别为同版式四六级试卷'
}

function statusBadgeLabel(status: PdfPreviewSection['status']): string {
  if (status === 'omitted') return '原卷省略'
  if (status === 'needs-review') return '待核对'
  return '可靠内容'
}

export function PdfPreviewModal({
  initialFile,
  onClose
}: {
  initialFile: { filePath: string; fileName: string }
  onClose: () => void
}) {
  const requestSeq = useRef(0)
  const activeRequestRef = useRef<string | null>(null)
  const [state, setState] = useState<PdfPreviewModalState>({
    phase: 'parsing',
    requestId: 'init',
    filePath: initialFile.filePath,
    fileName: initialFile.fileName
  })
  const [activeTab, setActiveTab] = useState<PreviewTab>('structure')
  const [expandedSections, setExpandedSections] = useState<string[]>([])
  const [focusRegion, setFocusRegion] = useState<PdfPageRegion | null>(null)

  const runPreview = useCallback(async (filePath: string, fileName: string) => {
    const previousId = activeRequestRef.current
    if (previousId) {
      void cancelPdfPreview({ requestId: previousId })
    }
    requestSeq.current += 1
    const requestId = `pdf-preview-${requestSeq.current}`
    activeRequestRef.current = requestId

    setState({ phase: 'parsing', requestId, filePath, fileName })
    setFocusRegion(null)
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
    setState({ phase: 'ready', requestId, preview: result.preview })
    const firstRegion =
      result.preview.anomalies[0]?.region ?? result.preview.sections[0]?.region ?? null
    setFocusRegion(firstRegion)
  }, [])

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleCancelAndClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleCancelAndClose])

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
            <button type="button" className="button button-small" onClick={() => void handlePickAnother()}>
              换一个文件
            </button>
            <button type="button" className="button button-small" onClick={handleCancelAndClose}>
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
                {activeTab === 'structure' ? (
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
                          <button
                            type="button"
                            className={`pdf-anomaly-card is-${anomaly.severity}`}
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
