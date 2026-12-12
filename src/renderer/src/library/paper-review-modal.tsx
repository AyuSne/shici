import { useEffect, useState } from 'react'
import type { PaperDetail } from '../../../shared/library'
import type { PaperReviewItem } from '../../../shared/paper'
import type { PdfSourceIdentity } from '../../../shared/pdf-preview'
import { PdfPageViewer } from './pdf-page-viewer'

/**
 * 随卷持久化的待核对项原页核对弹层：
 * 重启后仍可根据已保存的源文件指纹、路径与归一化区域直接定位原页。
 */
export function PaperReviewModal({
  paper,
  initialItemId,
  onClose,
  onJumpToUnit
}: {
  paper: PaperDetail
  initialItemId?: string | null
  onClose: () => void
  onJumpToUnit?: (unitId: string) => void
}) {
  const [selectedId, setSelectedId] = useState<string>(
    () =>
      (initialItemId && paper.reviewItems.some((item) => item.id === initialItemId)
        ? initialItemId
        : paper.reviewItems[0]?.id) ?? ''
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const selected: PaperReviewItem | null =
    paper.reviewItems.find((item) => item.id === selectedId) ?? paper.reviewItems[0] ?? null

  const source: PdfSourceIdentity | null =
    selected && (selected.sourcePath || paper.sourcePath)
      ? {
          sha256: selected.sourceSha256 || paper.sourceSha256 || '',
          fileName: selected.sourcePdf || paper.sourcePdf || `${paper.id}.pdf`,
          filePath: selected.sourcePath || paper.sourcePath || '',
          fileSize: 0,
          mtimeMs: 0,
          pageCount: paper.pageCount ?? selected.region.page,
          compatibility: 'compatible',
          verifiedSampleKey: null
        }
      : null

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
            <p className="eyebrow">本卷待核对项 · 不进入正式选词与搜索</p>
            <h2 className="pdf-preview-title">{paper.title}</h2>
          </div>
          <div className="pdf-preview-header-actions">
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

        <div className="pdf-preview-body">
          <div className="pdf-preview-left">
            <div className="pdf-preview-scroll">
              <ul className="pdf-anomaly-list">
                {paper.reviewItems.map((item) => {
                  const active = selected?.id === item.id
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`pdf-anomaly-card is-${item.severity}${active ? ' is-selected' : ''}`}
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
                    </li>
                  )
                })}
              </ul>
            </div>
          </div>

          <div className="pdf-preview-right">
            {source && selected ? (
              <PdfPageViewer source={source} focusRegion={selected.region} />
            ) : (
              <div className="pdf-viewer-state">
                <p>该卷未记录本机原 PDF 路径，请对照上方核对依据与页码人工检查。</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
