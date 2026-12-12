import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PdfRejectReason } from '../../shared/pdf-preview'

export type ExtractedTextItem = {
  text: string
  /** 左上角原点、以 pt 为单位的坐标。 */
  x: number
  y: number
  width: number
  height: number
}

export type ExtractedPdfPage = {
  page: number
  width: number
  height: number
  items: ExtractedTextItem[]
}

export type ExtractedPdfDocument = {
  sha256: string
  fileSize: number
  mtimeMs: number
  pageCount: number
  pages: ExtractedPdfPage[]
}

export class PdfExtractError extends Error {
  readonly reason: PdfRejectReason
  readonly detail?: string

  constructor(reason: PdfRejectReason, message: string, detail?: string) {
    super(message)
    this.reason = reason
    this.detail = detail
  }
}

export class PdfExtractCancelledError extends Error {
  constructor() {
    super('已取消解析')
  }
}

function resolvePdfJsAssetDir(subDir: 'cmaps' | 'standard_fonts'): string | undefined {
  const candidates = [
    join(__dirname, 'pdfjs', subDir),
    join(__dirname, '..', 'pdfjs', subDir),
    join(process.cwd(), 'node_modules', 'pdfjs-dist', subDir)
  ]
  for (const dir of candidates) {
    if (existsSync(dir)) {
      const url = pathToFileURL(dir).href
      return url.endsWith('/') ? url : `${url}/`
    }
  }
  return undefined
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfExtractCancelledError()
  }
}

/**
 * 用 pdfjs-dist 在主进程离线提取每一页的文字与精确坐标，不依赖 Python 或外部服务。
 */
export async function extractPdfDocument(
  filePath: string,
  options?: { signal?: AbortSignal }
): Promise<ExtractedPdfDocument> {
  checkAbort(options?.signal)

  let fileSize = 0
  let mtimeMs = 0
  let buffer: Buffer
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      throw new PdfExtractError('unopenable', '所选路径不是可读取的文件。')
    }
    fileSize = info.size
    mtimeMs = info.mtimeMs
    buffer = await readFile(filePath)
  } catch (error) {
    if (error instanceof PdfExtractError) throw error
    const code = (error as NodeJS.ErrnoException)?.code
    throw new PdfExtractError(
      'unopenable',
      code === 'ENOENT' ? '文件不存在或已被移动，无法打开。' : '无法读取所选 PDF 文件，请检查文件权限或是否被占用。',
      error instanceof Error ? error.message : undefined
    )
  }

  checkAbort(options?.signal)

  if (buffer.length < 8) {
    throw new PdfExtractError('corrupted', '文件内容为空或不完整，无法按 PDF 打开。')
  }

  // 检查文件头部 1024 字节内是否包含 %PDF- 签名
  const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1')
  if (!head.includes('%PDF-')) {
    throw new PdfExtractError('corrupted', '文件不是有效的 PDF（缺少 PDF 文件头），可能已损坏或扩展名不符。')
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  checkAbort(options?.signal)

  const cMapUrl = resolvePdfJsAssetDir('cmaps')
  const standardFontDataUrl = resolvePdfJsAssetDir('standard_fonts')

  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']> | null = null
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
      useSystemFonts: false,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
      ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
      ...(standardFontDataUrl ? { standardFontDataUrl } : {})
    })
    doc = await loadingTask.promise
    checkAbort(options?.signal)

    const pageCount = doc.numPages
    if (pageCount <= 0) {
      throw new PdfExtractError('corrupted', '该 PDF 不包含任何页面。')
    }

    const pages: ExtractedPdfPage[] = []
    let totalVisibleChars = 0

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      checkAbort(options?.signal)
      const page = await doc.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const textContent = await page.getTextContent()
      const items: ExtractedTextItem[] = []

      for (const rawItem of textContent.items) {
        if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue
        const text = rawItem.str.replace(/\u00a0/g, ' ').replace(/\u3000/g, ' ')
        if (text.trim() === '') continue
        totalVisibleChars += text.replace(/\s+/g, '').length

        const tx = rawItem.transform
        const fontHeight = Math.max(
          6,
          typeof rawItem.height === 'number' && rawItem.height > 0
            ? rawItem.height
            : Math.hypot(tx[2] ?? 0, tx[3] ?? 10)
        )
        const x = tx[4] ?? 0
        const pdfY = tx[5] ?? 0
        const y = Math.max(0, viewport.height - pdfY - fontHeight)
        const width = Math.max(
          fontHeight * 0.4,
          typeof rawItem.width === 'number' && rawItem.width > 0
            ? rawItem.width
            : text.length * fontHeight * 0.45
        )

        items.push({
          text: text.trim(),
          x,
          y,
          width,
          height: fontHeight
        })
      }

      pages.push({
        page: pageNumber,
        width: viewport.width,
        height: viewport.height,
        items
      })
    }

    if (totalVisibleChars < 20) {
      throw new PdfExtractError(
        'scanned-image-only',
        '该 PDF 没有可用的文字层（疑似纯图片扫描件），当前版本不支持扫描件 OCR。'
      )
    }

    return {
      sha256,
      fileSize,
      mtimeMs,
      pageCount,
      pages
    }
  } catch (error) {
    if (error instanceof PdfExtractError || error instanceof PdfExtractCancelledError) {
      throw error
    }
    const name = error instanceof Error ? error.name : ''
    const message = error instanceof Error ? error.message : String(error)
    if (name === 'PasswordException' || /password/i.test(message)) {
      throw new PdfExtractError('unopenable', '该 PDF 受密码保护，无法直接读取。', message)
    }
    throw new PdfExtractError(
      'corrupted',
      '无法解析该 PDF，文件可能已损坏或结构异常。',
      message
    )
  } finally {
    if (doc) {
      try {
        await doc.destroy()
      } catch {
        // 忽略关闭异常
      }
    }
  }
}
