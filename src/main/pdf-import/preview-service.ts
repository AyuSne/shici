import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type {
  PdfPreviewCancelRequest,
  PdfPreviewCancelResult,
  PdfPreviewStartRequest,
  PdfPreviewStartResult,
  PdfReadBytesRequest,
  PdfReadBytesResult
} from '../../shared/pdf-preview'
import { parseCetPdfFile } from './parser'

export type PdfParseRunner = (
  filePath: string,
  options: { requestId: string; signal: AbortSignal }
) => Promise<PdfPreviewStartResult>

export type PdfPreviewService = {
  registerPickedFile(filePath: string): void
  startPreview(request: PdfPreviewStartRequest): Promise<PdfPreviewStartResult>
  cancelPreview(request: PdfPreviewCancelRequest): PdfPreviewCancelResult
  readVerifiedBytes(request: PdfReadBytesRequest): Promise<PdfReadBytesResult>
}

/**
 * 主进程 PDF 预览会话服务：
 * - 仅允许读取当前会话经用户显式选定的文件路径
 * - 换文件或显式取消时立即中止上一任务，防止慢任务 A 覆盖新任务 B
 * - 原页字节读取前重新校验 SHA-256，保留核验过的原件身份
 */
export function createPdfPreviewService(options?: {
  parseFile?: PdfParseRunner
}): PdfPreviewService {
  const parseFile: PdfParseRunner =
    options?.parseFile ??
    ((filePath, opts) => parseCetPdfFile(filePath, { requestId: opts.requestId, signal: opts.signal }))

  const pickedPaths = new Set<string>()
  const verifiedHashes = new Map<string, string>()

  let activeRequestId: string | null = null
  let activeController: AbortController | null = null

  const normalizePath = (filePath: string): string => resolve(filePath)

  return {
    registerPickedFile(filePath: string): void {
      pickedPaths.add(normalizePath(filePath))
    },

    async startPreview(request: PdfPreviewStartRequest): Promise<PdfPreviewStartResult> {
      const normalized = normalizePath(request.filePath)
      if (!pickedPaths.has(normalized)) {
        return {
          status: 'rejected',
          requestId: request.requestId,
          fileName: basename(request.filePath),
          filePath: request.filePath,
          reason: 'unopenable',
          message: '只能预览由文件选择器显式选定的本机 PDF。'
        }
      }

      // 切换文件或重跑时中止上一个未完成的任务
      if (activeController !== null) {
        activeController.abort()
      }

      const controller = new AbortController()
      activeRequestId = request.requestId
      activeController = controller

      const result = await parseFile(normalized, {
        requestId: request.requestId,
        signal: controller.signal
      })

      // 乱序保护：如果在本任务返回前已有新任务启动或本任务已取消，则丢弃旧结果
      if (controller.signal.aborted || activeRequestId !== request.requestId) {
        return { status: 'cancelled', requestId: request.requestId }
      }

      if (activeRequestId === request.requestId) {
        activeController = null
      }

      if (result.status === 'ready') {
        verifiedHashes.set(normalized, result.preview.source.sha256)
      }
      return result
    },

    cancelPreview(request: PdfPreviewCancelRequest): PdfPreviewCancelResult {
      if (activeRequestId === request.requestId && activeController !== null) {
        activeController.abort()
        activeController = null
        activeRequestId = null
        return { cancelled: true }
      }
      return { cancelled: false }
    },

    async readVerifiedBytes(request: PdfReadBytesRequest): Promise<PdfReadBytesResult> {
      const normalized = normalizePath(request.filePath)
      if (!pickedPaths.has(normalized)) {
        return {
          status: 'unauthorized',
          message: '该文件未经当前预览会话选定，拒绝读取。'
        }
      }

      const knownHash = verifiedHashes.get(normalized)
      if (knownHash && knownHash !== request.expectedSha256) {
        return {
          status: 'mismatch',
          message: '原件校验指纹与当前预览不一致，请重新选择文件。'
        }
      }

      try {
        const buf = await readFile(normalized)
        const actualSha = createHash('sha256').update(buf).digest('hex')
        if (actualSha !== request.expectedSha256) {
          return {
            status: 'mismatch',
            message: '所选 PDF 在预览期间已被修改，请重新选择并核对。'
          }
        }
        return {
          status: 'ok',
          bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        return {
          status: code === 'ENOENT' ? 'missing' : 'error',
          message:
            code === 'ENOENT'
              ? '原 PDF 文件已不存在或被移动，无法渲染原页。'
              : '读取原 PDF 字节失败。'
        }
      }
    }
  }
}
