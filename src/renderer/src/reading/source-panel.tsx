import { useState } from 'react'
import type { PaperSourceRef } from '../../../shared/paper'
import type { PdfSourceIdentity } from '../../../shared/pdf-preview'
import { relocatePaperReviewSource } from '../api'
import { showToast } from '../components/toast-store'
import { failureText } from '../errors'
import { PdfPageViewer } from '../library/pdf-page-viewer'
import {
  sameSourceFocus,
  sourceFocusLabel,
  type SourceFocus,
  type SourceUnitBounds,
  resolveSourceView
} from './source-focus'

/**
 * 抽屉里的「原卷对照」面板：按核验过的原件与来源位置打开真实原页。
 *
 * - 优先落到题目、选项或单元的真实区域；原句只有页码时就回到那一页并说明这是退级。
 * - 缺少本机原件仍然可读已保存内容，可重新指定文件并按 SHA-256 核验来源。
 * - 只自动打开本单元相关的页，不自动翻到答案或解析附页。
 */
export function SourcePanel({
  paper,
  bounds,
  focus,
  alternatives,
  onSelectFocus
}: {
  paper: PaperSourceRef
  /** 本单元可确认的页范围与整块区域。 */
  bounds: SourceUnitBounds
  /** 当前要对照的目标；为空时落到整个单元。 */
  focus: SourceFocus | null
  /** 可一键切回的其它目标（正在读的句子 / 刚点的题目）。 */
  alternatives: readonly SourceFocus[]
  onSelectFocus: (focus: SourceFocus) => void
}) {
  const [relocated, setRelocated] = useState<{ filePath: string; fileName: string } | null>(null)
  const [relocating, setRelocating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 重新核验成功后重挂原页：同一路径也可能刚从缺失恢复，不能靠路径变化触发重载。 */
  const [reloadToken, setReloadToken] = useState(0)

  const active = focus
  const view = resolveSourceView(focus, bounds)
  const filePath = relocated?.filePath ?? paper.sourcePath
  const fileName = relocated?.fileName ?? paper.sourcePdf ?? '原卷 PDF'
  const sha = paper.sourceSha256

  const source: PdfSourceIdentity | null =
    filePath !== null && filePath !== '' && sha !== null && sha !== ''
      ? {
          sha256: sha,
          fileName,
          filePath,
          fileSize: 0,
          mtimeMs: 0,
          pageCount: paper.pageCount ?? Math.max(1, view.page ?? 1),
          compatibility: 'compatible',
          verifiedSampleKey: null
        }
      : null

  async function relocate(): Promise<void> {
    if (relocating) return
    setRelocating(true)
    setError(null)
    try {
      const result = await relocatePaperReviewSource({ paperId: paper.id })
      if (result.status === 'relocated') {
        setRelocated({ filePath: result.filePath, fileName: result.fileName })
        // 同一个路径也可能是「文件刚放回来」：重挂原页，重新读一次并核验。
        setReloadToken((token) => token + 1)
        showToast({ message: `已核验并重新关联原卷：${result.fileName}` })
      } else if (result.status !== 'cancelled') {
        setError(result.message)
      }
    } catch (failure) {
      setError(failureText(failure, '重新指定原卷失败，再试一次。'))
    } finally {
      setRelocating(false)
    }
  }

  const chips =
    active === null
      ? alternatives
      : alternatives.filter((candidate) => !sameSourceFocus(candidate, active))

  return (
    <div className="reading-source-panel">
      <div className="reading-source-bar">
        <div className="reading-source-targets">
          <span className="reading-source-current">
            {active === null ? '本单元' : sourceFocusLabel(active)}
          </span>
          {chips.length === 0 ? null : (
            <div className="reading-source-chips">
              {chips.map((chip) => (
                <button
                  key={`${chip.kind}:${sourceFocusLabel(chip)}`}
                  type="button"
                  className="reading-source-chip"
                  onClick={() => onSelectFocus(chip)}
                >
                  {sourceFocusLabel(chip)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="reading-source-file">
          <span className="reading-source-filename" title={filePath ?? fileName}>
            {fileName}
          </span>
          <button
            type="button"
            className="button button-small"
            disabled={relocating}
            onClick={() => void relocate()}
          >
            {relocating ? '正在核验…' : source === null ? '重新指定原 PDF' : '更换原卷文件'}
          </button>
        </div>
      </div>

      {error === null ? null : (
        <p className="reading-source-error" role="alert">
          {error}
        </p>
      )}

      {view.notice === null ? null : (
        <p className="reading-source-note" role="note">
          {view.notice}
        </p>
      )}

      {source === null ? (
        <div className="reading-source-missing" role="status">
          <p className="reading-source-missing-title">还没有本机原卷</p>
          <p>
            这套卷没有记录本机的原 PDF，已保存的正文、题干与选项仍然可以照常阅读、选词和提问。
          </p>
          <p>
            要让原卷对照可用，可重新指定文件；软件会按 SHA-256 指纹核验是不是同一套卷，不会修改原文件。
          </p>
        </div>
      ) : (
        <PdfPageViewer
          key={reloadToken}
          source={source}
          focusRegion={view.region}
          focusPage={view.page}
          focusLabel={view.label}
          targetWidth={292}
        />
      )}

      <p className="reading-source-smallprint">
        原卷对照只自动打开本单元相关的页，不展示答案与解析附页。
      </p>
    </div>
  )
}
