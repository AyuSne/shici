import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PdfPreviewStartResult } from '../../shared/pdf-preview'
import { buildSampleCetPdf } from '../../testing/pdf-fixture'
import { createPdfPreviewService } from './preview-service'

describe('PDF 预览会话控制（取消、换文件、防乱序与只读核验）', () => {
  let dir: string
  let fileA: string
  let fileB: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shici-pdf-svc-'))
    fileA = join(dir, 'paper-a.pdf')
    fileB = join(dir, 'paper-b.pdf')
    await writeFile(fileA, buildSampleCetPdf({ examType: 'cet6' }))
    await writeFile(fileB, buildSampleCetPdf({ examType: 'cet4' }))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('A 的解析晚于 B 完成时，A 被判取消且不会覆盖 B 的核验状态', async () => {
    let resolveA!: (value: PdfPreviewStartResult) => void
    const service = createPdfPreviewService({
      parseFile: async (filePath, opts) => {
        if (filePath === fileA) {
          return new Promise<PdfPreviewStartResult>((resolve) => {
            resolveA = resolve
          })
        }
        return {
          status: 'ready',
          requestId: opts.requestId,
          preview: {
            source: {
              sha256: 'b'.repeat(64),
              fileName: 'paper-b.pdf',
              filePath: fileB,
              fileSize: 100,
              mtimeMs: 1,
              pageCount: 4,
              compatibility: 'compatible',
              verifiedSampleKey: null
            },
            examType: 'cet4',
            examLabel: '四级',
            sessionKey: '2027-06',
            sessionLabel: '2027年6月',
            examSet: 1,
            setLabel: '第1套',
            paperTitle: '四级 · 2027年6月 · 第1套',
            statusBanner: '未发现明显异常',
            hasAnomalies: false,
            counts: {
              reliableSections: 1,
              omittedSections: 0,
              needsReviewSections: 0,
              anomalyCount: 0,
              excludedCount: 0,
              quarantinedCount: 0,
              questionCount: 1
            },
            sections: [],
            anomalies: [],
            excludedBlocks: []
          }
        }
      }
    })

    service.registerPickedFile(fileA)
    service.registerPickedFile(fileB)

    const promiseA = service.startPreview({ requestId: 'req-a', filePath: fileA })
    const resultB = await service.startPreview({ requestId: 'req-b', filePath: fileB })
    expect(resultB.status).toBe('ready')

    // A 晚于 B 才返回，必须被视为已取消
    resolveA({
      status: 'ready',
      requestId: 'req-a',
      preview: {
        ...(resultB.status === 'ready' ? resultB.preview : ({} as never)),
        examType: 'cet6',
        paperTitle: '六级 · 晚到的旧结果'
      }
    })
    const resultA = await promiseA
    expect(resultA).toEqual({ status: 'cancelled', requestId: 'req-a' })
  })

  it('支持显式取消进行中的解析，并拒绝未选定文件的字节读取', async () => {
    let aborted = false
    const service = createPdfPreviewService({
      parseFile: async (_filePath, opts) => {
        return new Promise<PdfPreviewStartResult>((resolve) => {
          opts.signal.addEventListener('abort', () => {
            aborted = true
            resolve({ status: 'cancelled', requestId: opts.requestId })
          })
        })
      }
    })

    service.registerPickedFile(fileA)
    const pending = service.startPreview({ requestId: 'req-cancel', filePath: fileA })
    const cancelled = service.cancelPreview({ requestId: 'req-cancel' })
    expect(cancelled).toEqual({ cancelled: true })
    expect(await pending).toEqual({ status: 'cancelled', requestId: 'req-cancel' })
    expect(aborted).toBe(true)

    // 未经用户选定的文件不可读取字节
    const unauthorized = await service.readVerifiedBytes({
      filePath: join(dir, 'not-picked.pdf'),
      expectedSha256: '0'.repeat(64)
    })
    expect(unauthorized.status).toBe('unauthorized')
  })

  it('核验原件 SHA-256 后返回字节，文件被改动时拒绝返回旧字节', async () => {
    const mutableFile = join(dir, 'mutable.pdf')
    await writeFile(mutableFile, buildSampleCetPdf({ examType: 'cet6' }))

    const service = createPdfPreviewService()
    service.registerPickedFile(mutableFile)

    const previewRes = await service.startPreview({ requestId: 'req-1', filePath: mutableFile })
    expect(previewRes.status).toBe('ready')
    if (previewRes.status !== 'ready') return

    const sha = previewRes.preview.source.sha256
    const okBytes = await service.readVerifiedBytes({
      filePath: mutableFile,
      expectedSha256: sha
    })
    expect(okBytes.status).toBe('ok')
    if (okBytes.status === 'ok') {
      expect(okBytes.bytes.byteLength).toBeGreaterThan(100)
    }

    // 修改源文件后，旧 sha256 读取必须返回 mismatch
    await writeFile(mutableFile, buildSampleCetPdf({ examType: 'cet4' }))
    const mismatch = await service.readVerifiedBytes({
      filePath: mutableFile,
      expectedSha256: sha
    })
    expect(mismatch.status).toBe('mismatch')
  })
})
