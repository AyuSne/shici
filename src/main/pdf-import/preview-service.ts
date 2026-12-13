import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type {
  PdfExamPreview,
  PdfImportConfirmRequest,
  PdfImportConfirmResult,
  PdfImportPlanRequest,
  PdfImportPlanResult,
  PdfPreviewCancelRequest,
  PdfPreviewCancelResult,
  PdfPreviewStartRequest,
  PdfPreviewStartResult,
  PdfReadBytesRequest,
  PdfReadBytesResult
} from '../../shared/pdf-preview'
import type {
  PaperReviewRelocateSourceResult,
  PdfPreviewProofreadApplyRequest,
  PdfPreviewProofreadApplyResult,
  PdfPreviewProofreadPreviewRequest,
  PdfPreviewProofreadPreviewResult
} from '../../shared/pdf-proofread'
import type { AppDatabase } from '../db/database'
import { confirmPdfImport, planPdfImport } from './importer'
import { parseCetPdfFile } from './parser'
import { applyPreviewProofread, previewPreviewProofread } from './proofread'

export type PdfParseRunner = (
  filePath: string,
  options: { requestId: string; signal: AbortSignal }
) => Promise<PdfPreviewStartResult>

export type PdfPreviewService = {
  registerPickedFile(filePath: string): void
  startPreview(request: PdfPreviewStartRequest): Promise<PdfPreviewStartResult>
  cancelPreview(request: PdfPreviewCancelRequest): PdfPreviewCancelResult
  /**
   * 整库恢复前作废当前会话：中止解析、清掉已选文件与可确认的预览版本。
   * 恢复后旧文档再发来的解析与确认请求不会写进新库。
   */
  invalidate(): void
  readVerifiedBytes(request: PdfReadBytesRequest): Promise<PdfReadBytesResult>
  getImportPlan(request: PdfImportPlanRequest): Promise<PdfImportPlanResult>
  confirmImport(request: PdfImportConfirmRequest): Promise<PdfImportConfirmResult>
  previewProofread(request: PdfPreviewProofreadPreviewRequest): PdfPreviewProofreadPreviewResult
  applyProofread(request: PdfPreviewProofreadApplyRequest): Promise<PdfPreviewProofreadApplyResult>
  relocatePaperSource(paperId: string, filePath: string): Promise<PaperReviewRelocateSourceResult>
}

async function verifySourceFileHash(
  filePath: string,
  expectedSha256: string
): Promise<'ok' | 'missing' | 'mismatch'> {
  try {
    const buf = await readFile(filePath)
    const actual = createHash('sha256').update(buf).digest('hex')
    return actual === expectedSha256 ? 'ok' : 'mismatch'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    return code === 'ENOENT' ? 'missing' : 'mismatch'
  }
}

/**
 * 主进程 PDF 预览与导入会话服务：
 * - 仅允许读取当前会话经用户显式选定的文件路径，或已导入试卷登记且 SHA-256 匹配的源文件
 * - 换文件或显式取消时立即中止上一任务并失效旧 previewId，防止慢任务 A 覆盖新任务 B
 * - 确认导入前复核 previewId、源文件哈希与目标资料库状态，并防止双击并发写入
 */
export function createPdfPreviewService(options?: {
  parseFile?: PdfParseRunner
  database?: AppDatabase
}): PdfPreviewService {
  const parseFile: PdfParseRunner =
    options?.parseFile ??
    ((filePath, opts) => parseCetPdfFile(filePath, { requestId: opts.requestId, signal: opts.signal }))
  const database = options?.database

  const pickedPaths = new Set<string>()
  const verifiedHashes = new Map<string, string>()

  let activeRequestId: string | null = null
  let activeController: AbortController | null = null
  let activePreview: { previewId: string; preview: PdfExamPreview } | null = null
  let confirmingPreviewId: string | null = null
  /** 预览会话版本：恢复备份时加一，跨过恢复的异步结果一律作废。 */
  let sessionRevision = 0

  const normalizePath = (filePath: string): string => resolve(filePath)

  const isPersistedSourceAuthorized = (normalizedPath: string, expectedSha256: string): boolean => {
    if (!database) return false
    // 整卷当前来源与待核对项自己保存的来源都算授权：整卷换了新版原件后，
    // 旧待核对项仍应能按它当时的指纹打开原页，而不是被新指纹挡掉。
    const rows = database
      .prepare(
        `SELECT source_path FROM exam_paper
          WHERE source_sha256 = ? AND source_path IS NOT NULL
         UNION ALL
         SELECT source_path FROM paper_review_item
          WHERE source_sha256 = ? AND source_path IS NOT NULL`
      )
      .all(expectedSha256, expectedSha256) as Array<{ source_path: string }>
    return rows.some((row) => normalizePath(row.source_path) === normalizedPath)
  }

  /** 异步校验回来后，这次预览是否仍属于当前会话、且没有被取消或换掉。 */
  const previewStillCurrent = (previewId: string, revisionAtStart: number): boolean =>
    revisionAtStart === sessionRevision && activePreview?.previewId === previewId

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

      // 切换文件或重跑时中止上一个未完成的任务，并失效旧预览版本
      if (activeController !== null) {
        activeController.abort()
      }
      activePreview = null

      const controller = new AbortController()
      activeRequestId = request.requestId
      activeController = controller
      const revisionAtStart = sessionRevision

      const result = await parseFile(normalized, {
        requestId: request.requestId,
        signal: controller.signal
      })

      // 乱序保护：如果在本任务返回前已有新任务启动或本任务已取消，则丢弃旧结果
      if (
        controller.signal.aborted ||
        activeRequestId !== request.requestId ||
        revisionAtStart !== sessionRevision
      ) {
        return { status: 'cancelled', requestId: request.requestId }
      }

      if (activeRequestId === request.requestId) {
        activeController = null
      }

      if (result.status === 'ready') {
        const previewId = randomUUID()
        verifiedHashes.set(normalized, result.preview.source.sha256)
        activePreview = { previewId, preview: result.preview }
        return { ...result, previewId }
      }
      return result
    },

    cancelPreview(request: PdfPreviewCancelRequest): PdfPreviewCancelResult {
      if (activeRequestId === request.requestId) {
        if (activeController !== null) {
          activeController.abort()
          activeController = null
        }
        activeRequestId = null
        activePreview = null
        return { cancelled: true }
      }
      return { cancelled: false }
    },

    invalidate(): void {
      if (activeController !== null) {
        activeController.abort()
        activeController = null
      }
      activeRequestId = null
      activePreview = null
      confirmingPreviewId = null
      pickedPaths.clear()
      verifiedHashes.clear()
      sessionRevision += 1
    },

    async readVerifiedBytes(request: PdfReadBytesRequest): Promise<PdfReadBytesResult> {
      const normalized = normalizePath(request.filePath)
      const isPicked = pickedPaths.has(normalized)
      const isPersisted = !isPicked && isPersistedSourceAuthorized(normalized, request.expectedSha256)
      if (!isPicked && !isPersisted) {
        return {
          status: 'unauthorized',
          message: '该文件未经当前预览会话选定且未登记为已导入原件，拒绝读取。'
        }
      }

      if (isPicked) {
        const knownHash = verifiedHashes.get(normalized)
        if (knownHash && knownHash !== request.expectedSha256) {
          return {
            status: 'mismatch',
            message: '原件校验指纹与当前预览不一致，请重新选择文件。'
          }
        }
      }

      try {
        const buf = await readFile(normalized)
        const actualSha = createHash('sha256').update(buf).digest('hex')
        if (actualSha !== request.expectedSha256) {
          return {
            status: 'mismatch',
            message: '原 PDF 文件在预览或导入后已被修改，无法按原页定位。'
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
    },

    async getImportPlan(request: PdfImportPlanRequest): Promise<PdfImportPlanResult> {
      if (!database) {
        return {
          status: 'stale',
          reason: 'preview-changed',
          message: '资料库未就绪，无法比对现有试卷。'
        }
      }
      if (!activePreview || activePreview.previewId !== request.previewId) {
        return {
          status: 'stale',
          reason: 'preview-changed',
          message: '当前预览版本已过期或已切换文件，请重新预览。'
        }
      }
      const current = activePreview
      const revisionAtStart = sessionRevision
      const sourceStatus = await verifySourceFileHash(
        current.preview.source.filePath,
        current.preview.source.sha256
      )
      if (!previewStillCurrent(current.previewId, revisionAtStart)) {
        return {
          status: 'stale',
          reason: 'preview-changed',
          message: '预览在比对期间已被取消或切换，已停止写入，请重新预览。'
        }
      }
      if (sourceStatus !== 'ok') {
        return {
          status: 'stale',
          reason: 'source-changed',
          message:
            sourceStatus === 'missing'
              ? '源 PDF 文件已不存在或被移动，请重新选择文件。'
              : '源 PDF 文件在预览期间已被修改，已停止并需要重新预览。'
        }
      }

      const plan = planPdfImport(database, current.preview, current.previewId)
      return { status: 'ready', plan }
    },

    async confirmImport(request: PdfImportConfirmRequest): Promise<PdfImportConfirmResult> {
      if (!database) {
        return { status: 'failed', message: '资料库未就绪，无法写入试卷。' }
      }
      if (confirmingPreviewId !== null) {
        return {
          status: 'in-progress',
          message: '正在写入本机资料库，请勿重复点击。'
        }
      }
      if (!activePreview || activePreview.previewId !== request.previewId) {
        return {
          status: 'stale',
          reason: 'preview-changed',
          message: '预览版本已变化或已取消，已停止写入，请重新预览确认。'
        }
      }

      const current = activePreview
      const revisionAtStart = sessionRevision
      confirmingPreviewId = current.previewId
      try {
        const sourceStatus = await verifySourceFileHash(
          current.preview.source.filePath,
          current.preview.source.sha256
        )
        if (!previewStillCurrent(current.previewId, revisionAtStart)) {
          return {
            status: 'stale',
            reason: 'preview-changed',
            message: '预览已取消、切换，或本机资料库已经换过；本次确认已中止，请重新预览。'
          }
        }
        if (sourceStatus !== 'ok') {
          return {
            status: 'stale',
            reason: 'source-changed',
            message:
              sourceStatus === 'missing'
                ? '确认时源 PDF 文件已不存在或被移动，已停止写入。'
                : '确认时源 PDF 文件内容已变化，已停止写入，请重新预览。'
          }
        }

        return await confirmPdfImport(database, {
          previewId: current.previewId,
          preview: current.preview,
          expectedPlanHash: request.expectedPlanHash
        })
      } finally {
        confirmingPreviewId = null
      }
    },

    previewProofread(
      request: PdfPreviewProofreadPreviewRequest
    ): PdfPreviewProofreadPreviewResult {
      if (!activePreview || activePreview.previewId !== request.previewId) {
        return {
          status: 'stale',
          message: '当前预览版本已过期或已切换文件，请重新预览后再校对。'
        }
      }
      const impact = previewPreviewProofread(
        activePreview.preview,
        request.sectionId,
        request.candidate
      )
      return { status: 'ready', impact }
    },

    async applyProofread(
      request: PdfPreviewProofreadApplyRequest
    ): Promise<PdfPreviewProofreadApplyResult> {
      if (!database) {
        return { status: 'stale', message: '资料库未就绪，无法应用预览校对。' }
      }
      if (!activePreview || activePreview.previewId !== request.previewId) {
        return {
          status: 'stale',
          message: '当前预览版本已过期或已切换文件，请重新预览后再校对。'
        }
      }
      const current = activePreview
      const revisionAtStart = sessionRevision
      const sourceStatus = await verifySourceFileHash(
        current.preview.source.filePath,
        current.preview.source.sha256
      )
      if (!previewStillCurrent(current.previewId, revisionAtStart)) {
        return {
          status: 'stale',
          message:
            revisionAtStart !== sessionRevision
              ? '本机资料库已经换过，本次校对已中止，请重新预览。'
              : '预览在校对期间已被取消或切换，请重新预览。'
        }
      }
      if (sourceStatus !== 'ok') {
        return {
          status: 'stale',
          message:
            sourceStatus === 'missing'
              ? '源 PDF 文件已不存在或被移动，请重新选择文件。'
              : '源 PDF 文件在预览期间已被修改，已停止校对并需要重新预览。'
        }
      }

      const applied = applyPreviewProofread(current.preview, request.sectionId, request.candidate)
      if (applied.status === 'blocked') {
        return applied
      }
      activePreview = {
        previewId: current.previewId,
        preview: applied.preview
      }
      const plan = planPdfImport(database, activePreview.preview, activePreview.previewId)
      return { status: 'applied', preview: activePreview.preview, plan }
    },

    async relocatePaperSource(
      paperId: string,
      filePath: string
    ): Promise<PaperReviewRelocateSourceResult> {
      if (!database) {
        return { status: 'error', message: '资料库未就绪，无法核验原件。' }
      }
      const paper = database
        .prepare('SELECT source_sha256 FROM exam_paper WHERE id = ?')
        .get(paperId) as { source_sha256: string } | undefined
      if (!paper) {
        return { status: 'missing', message: '未找到对应试卷记录。' }
      }
      const normalized = normalizePath(filePath)
      const revisionAtStart = sessionRevision
      const status = await verifySourceFileHash(normalized, paper.source_sha256)
      if (revisionAtStart !== sessionRevision) {
        return {
          status: 'missing',
          message: '本机资料库已经换过，本次来源核验已中止，请重新打开当前整卷。'
        }
      }
      if (status === 'missing') {
        return {
          status: 'missing',
          message: '所选 PDF 文件不存在或无法读取，原有待核对进度已保留。'
        }
      }
      if (status === 'mismatch') {
        return {
          status: 'mismatch',
          message:
            '所选 PDF 文件指纹与该卷记录的原件不一致，未替换来源，原有待核对进度已保留。'
        }
      }
      database.transaction(() => {
        database
          .prepare('UPDATE exam_paper SET source_path = ? WHERE id = ?')
          .run(normalized, paperId)
        database
          .prepare('UPDATE paper_review_item SET source_path = ? WHERE paper_id = ?')
          .run(normalized, paperId)
      })()
      pickedPaths.add(normalized)
      verifiedHashes.set(normalized, paper.source_sha256)
      return {
        status: 'relocated',
        filePath: normalized,
        fileName: basename(normalized)
      }
    }
  }
}
