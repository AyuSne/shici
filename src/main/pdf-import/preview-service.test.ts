import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PdfPreviewStartResult } from '../../shared/pdf-preview'
import { buildSampleCetPdf } from '../../testing/pdf-fixture'
import { openDatabase } from '../db/database'
import { migrate } from '../db/migrations'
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
    if (previewRes.status !== 'ready') throw new Error('预览没有准备好')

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

  it('恢复备份前作废会话：进行中的解析被判取消，已就绪的预览不能再确认或读取字节', async () => {
    // 1. 解析还在进行时换库：完成得再晚也不能算数。
    let resolvePending!: (value: PdfPreviewStartResult) => void
    const service = createPdfPreviewService({
      parseFile: async (filePath) => {
        if (filePath === fileA) {
          return new Promise<PdfPreviewStartResult>((resolve) => {
            resolvePending = resolve
          })
        }
        throw new Error('这条用例只解析 A')
      }
    })
    service.registerPickedFile(fileA)
    const pending = service.startPreview({ requestId: 'req-before-restore', filePath: fileA })
    service.invalidate()
    resolvePending({
      status: 'cancelled',
      requestId: 'req-before-restore'
    })
    expect(await pending).toEqual({ status: 'cancelled', requestId: 'req-before-restore' })

    // 2. 已就绪的预览在恢复后同样失效：不能再比对、确认或读回原件字节。
    const database = openDatabase(':memory:')
    migrate(database)
    try {
      const readyService = createPdfPreviewService({ database })
      readyService.registerPickedFile(fileB)
      const ready = await readyService.startPreview({ requestId: 'req-ready', filePath: fileB })
      expect(ready.status).toBe('ready')
      if (ready.status !== 'ready') throw new Error('预览没有准备好')
      const previewId = ready.previewId
      expect(previewId).toBeDefined()
      if (previewId === undefined) return

      readyService.invalidate()
      const plan = await readyService.getImportPlan({ previewId })
      expect(plan).toMatchObject({ status: 'stale', reason: 'preview-changed' })
      const confirm = await readyService.confirmImport({
        previewId,
        expectedPlanHash: 'whatever'
      })
      expect(confirm).toMatchObject({ status: 'stale', reason: 'preview-changed' })
      const bytes = await readyService.readVerifiedBytes({
        filePath: fileB,
        expectedSha256: ready.preview.source.sha256
      })
      expect(bytes.status).toBe('unauthorized')
    } finally {
      database.close()
    }
  })

  it('待核对项自带的来源文件按自己的指纹授权：整卷当前来源换过后仍能打开旧原页', async () => {
    const database = openDatabase(':memory:')
    migrate(database)
    try {
      const sha = createHash('sha256').update(readFileSync(fileA)).digest('hex')
      database
        .prepare(
          `INSERT INTO exam_paper (
             id, exam_type, exam_label, session_key, session_label,
             exam_year, exam_month, exam_set, set_label, title,
             source_pdf, source_sha256
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'cet6-2027-06-s1',
          'cet6',
          '六级',
          '2027-06',
          '2027年6月',
          2027,
          6,
          1,
          '第1套',
          '六级 · 2027年6月 · 第1套',
          'newer-version.pdf',
          'f'.repeat(64)
        )
      database
        .prepare(
          `INSERT INTO paper_review_item (
             id, paper_id, unit_id, unit_label, kind, severity, scope, item_ref,
             reason, excerpt, region_json, source_pdf, source_sha256, source_path,
             created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'cet6-2027-06-s1:rev:1',
          'cet6-2027-06-s1',
          null,
          '仔细阅读 Passage One',
          'missing-option',
          'review',
          'question',
          '第 47 题',
          '缺项待核对',
          'Old excerpt',
          JSON.stringify({ page: 1, x: 0, y: 0, width: 1, height: 0.1 }),
          'paper-a.pdf',
          sha,
          fileA,
          '2026-12-13T00:00:00.000Z'
        )

      const service = createPdfPreviewService({ database })
      const bytes = await service.readVerifiedBytes({
        filePath: fileA,
        expectedSha256: sha
      })
      expect(bytes.status).toBe('ok')
    } finally {
      database.close()
    }
  })
})
