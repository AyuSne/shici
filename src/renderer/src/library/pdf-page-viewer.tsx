import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfPageRegion, PdfSourceIdentity } from '../../../shared/pdf-preview'
import { readVerifiedPdfBytes } from '../api'

type PdfJsModule = typeof import('pdfjs-dist')

let pdfJsPromise: Promise<PdfJsModule> | null = null

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist').then((mod) => {
      // 使用随包分发的离线 worker，不发任何外网请求
      mod.GlobalWorkerOptions.workerSrc = new URL(
        './assets/pdfjs/pdf.worker.min.mjs',
        window.location.href
      ).href
      return mod
    })
  }
  return pdfJsPromise
}

/**
 * 离线原文对照视图：从主进程读取经 SHA-256 核验的原件字节，
 * 在本地 canvas 渲染指定页，并在聚焦区域叠加高亮框。
 */
export function PdfPageViewer({
  source,
  focusRegion,
  onPageChange
}: {
  source: PdfSourceIdentity
  focusRegion: PdfPageRegion | null
  onPageChange?: (page: number) => void
}) {
  const [pageNumber, setPageNumber] = useState(() => focusRegion?.page ?? 1)
  const [pageCount, setPageCount] = useState(source.pageCount)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [rendering, setRendering] = useState(false)

  const docRef = useRef<PDFDocumentProxy | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const highlightRef = useRef<HTMLDivElement | null>(null)

  // 当点击异常或章节跳转时，切到目标页
  useEffect(() => {
    if (focusRegion && focusRegion.page >= 1) {
      setPageNumber(Math.min(focusRegion.page, Math.max(1, pageCount)))
    }
  }, [focusRegion, pageCount])

  // 加载当前核验文件的 PDF 文档
  useEffect(() => {
    let active = true
    setStatus('loading')
    setErrorMessage(null)

    const load = async (): Promise<void> => {
      const bytesRes = await readVerifiedPdfBytes({
        filePath: source.filePath,
        expectedSha256: source.sha256
      })
      if (!active) return
      if (bytesRes.status !== 'ok') {
        setStatus('error')
        setErrorMessage(bytesRes.message)
        return
      }

      try {
        const pdfjs = await loadPdfJs()
        if (!active) return
        const cMapUrl = new URL('./assets/pdfjs/cmaps/', window.location.href).href
        const standardFontDataUrl = new URL(
          './assets/pdfjs/standard_fonts/',
          window.location.href
        ).href
        const task = pdfjs.getDocument({
          data: bytesRes.bytes,
          cMapUrl,
          cMapPacked: true,
          standardFontDataUrl,
          isEvalSupported: false,
          verbosity: 0
        })
        const doc = await task.promise
        if (!active) {
          await doc.destroy()
          return
        }
        docRef.current?.destroy().catch(() => {})
        docRef.current = doc
        setPageCount(doc.numPages)
        setStatus('ready')
      } catch (error) {
        if (!active) return
        setStatus('error')
        setErrorMessage(
          error instanceof Error ? `原页渲染初始化失败：${error.message}` : '无法渲染原 PDF 页面。'
        )
      }
    }

    void load()
    return () => {
      active = false
      const existing = docRef.current
      docRef.current = null
      if (existing) {
        existing.destroy().catch(() => {})
      }
    }
  }, [source.filePath, source.sha256])

  // 渲染当前页到 canvas
  useEffect(() => {
    const doc = docRef.current
    const canvas = canvasRef.current
    if (status !== 'ready' || !doc || !canvas) return

    let cancelled = false
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | null =
      null

    const renderPage = async (): Promise<void> => {
      setRendering(true)
      try {
        const safePage = Math.max(1, Math.min(pageNumber, doc.numPages))
        const page = await doc.getPage(safePage)
        if (cancelled) return

        const baseViewport = page.getViewport({ scale: 1 })
        const targetWidth = 440
        const scale = targetWidth / baseViewport.width
        const viewport = page.getViewport({ scale })
        const dpr = Math.min(window.devicePixelRatio || 1, 2)

        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`

        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, viewport.width, viewport.height)

        renderTask = page.render({ canvas, canvasContext: ctx, viewport })
        await renderTask.promise
        if (!cancelled) {
          onPageChange?.(safePage)
          highlightRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : ''
        if (!cancelled && name !== 'RenderingCancelledException') {
          setErrorMessage('渲染该页时出错，请切换页码重试。')
        }
      } finally {
        if (!cancelled) setRendering(false)
      }
    }

    void renderPage()
    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [status, pageNumber, onPageChange])

  const showHighlight = focusRegion !== null && focusRegion.page === pageNumber

  return (
    <section className="pdf-viewer" aria-label="原文对照">
      <div className="pdf-viewer-toolbar">
        <span className="pdf-viewer-title">原文对照</span>
        <div className="pdf-viewer-nav">
          <button
            type="button"
            className="button button-small"
            disabled={pageNumber <= 1 || status !== 'ready'}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
          >
            上一页
          </button>
          <span className="pdf-viewer-page-label" data-testid="pdf-viewer-page">
            第 {pageNumber} / {pageCount} 页
          </span>
          <button
            type="button"
            className="button button-small"
            disabled={pageNumber >= pageCount || status !== 'ready'}
            onClick={() => setPageNumber((p) => Math.min(pageCount, p + 1))}
          >
            下一页
          </button>
        </div>
      </div>

      {focusRegion?.label ? (
        <div className="pdf-viewer-focus-bar" data-testid="pdf-viewer-focus-label">
          已定位：{focusRegion.label}
        </div>
      ) : null}

      <div className="pdf-viewer-stage">
        {status === 'loading' ? (
          <p className="empty-line" aria-busy="true">
            正在离线加载原页…
          </p>
        ) : status === 'error' ? (
          <p className="pdf-viewer-error" role="alert">
            {errorMessage ?? '无法显示原页'}
          </p>
        ) : (
          <div className="pdf-canvas-wrap">
            <canvas ref={canvasRef} className="pdf-canvas" />
            {showHighlight && focusRegion ? (
              <div
                ref={highlightRef}
                className="pdf-region-highlight"
                data-testid="pdf-region-highlight"
                aria-label={focusRegion.label ?? '原页高亮区域'}
                style={{
                  left: `${focusRegion.x * 100}%`,
                  top: `${focusRegion.y * 100}%`,
                  width: `${Math.max(4, focusRegion.width * 100)}%`,
                  height: `${Math.max(2, focusRegion.height * 100)}%`
                }}
              />
            ) : null}
            {rendering ? <span className="pdf-rendering-hint">渲染中…</span> : null}
          </div>
        )}
      </div>
    </section>
  )
}
