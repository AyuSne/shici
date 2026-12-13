import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { readLibrary, readPaperDetail, searchLibrary } from '../library/queries'
import { openPaperReadingView, openReadingView, saveReadingPoint } from '../reading/queries'
import { collectSelection } from '../entries/queries'
import { searchEverything } from '../search/global'
import { readArticleContextMaterials } from '../chat/threads'
import { buildSampleCetPdf } from '../../testing/pdf-fixture'
import { parseCetPdfFile } from './parser'
import { createPdfPreviewService } from './preview-service'
import { confirmPdfImport, planPdfImport } from './importer'

describe('PDF 试卷确认导入与异常隔离 (importer)', () => {
  let dir: string
  let db: AppDatabase

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shici-pdf-import-test-'))
    db = openDatabase(join(dir, 'test.db'))
    migrate(db)
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('未内置四级与六级同月同套试卷可并存导入，章节、题号、词库与原页关系与预览一致', async () => {
    const cet4Path = join(dir, 'cet4-2027-06-s1.pdf')
    const cet6Path = join(dir, 'cet6-2027-06-s1.pdf')
    writeFileSync(
      cet4Path,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 6 月大学英语四级考试真题（第 1 套）',
        doubleColumnOptions: true
      })
    )
    writeFileSync(
      cet6Path,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2027 年 6 月大学英语六级考试真题（第 1 套）',
        omitListening: true
      })
    )

    const cet4Parsed = await parseCetPdfFile(cet4Path, { requestId: 'r-cet4' })
    expect(cet4Parsed.status).toBe('ready')
    if (cet4Parsed.status !== 'ready') return

    const plan4 = planPdfImport(db, cet4Parsed.preview, 'pv-cet4')
    expect(plan4.disposition).toBe('new')
    expect(plan4.canConfirm).toBe(true)
    expect(plan4.paperId).toBe('cet4-2027-06-s1')
    expect(plan4.summary.addedArticles).toBe(3)
    expect(plan4.summary.addedUnits).toBe(cet4Parsed.preview.sections.length)

    const res4 = await confirmPdfImport(db, {
      previewId: 'pv-cet4',
      preview: cet4Parsed.preview,
      expectedPlanHash: plan4.planHash
    })
    expect(res4.status).toBe('imported')
    if (res4.status !== 'imported') return
    expect(res4.paperId).toBe('cet4-2027-06-s1')
    expect(res4.addedArticles).toBe(3)

    // 同月同套六级（含原卷听力省略）同样可并存导入
    const cet6Parsed = await parseCetPdfFile(cet6Path, { requestId: 'r-cet6' })
    expect(cet6Parsed.status).toBe('ready')
    if (cet6Parsed.status !== 'ready') return

    const plan6 = planPdfImport(db, cet6Parsed.preview, 'pv-cet6')
    expect(plan6.disposition).toBe('new')
    expect(plan6.paperId).toBe('cet6-2027-06-s1')
    expect(plan6.summary.omittedUnits).toBe(1)

    const res6 = await confirmPdfImport(db, {
      previewId: 'pv-cet6',
      preview: cet6Parsed.preview,
      expectedPlanHash: plan6.planHash
    })
    expect(res6.status).toBe('imported')

    // 两卷在文章库中并存
    const listing = readLibrary(db)
    expect(listing.paperCount).toBe(2)
    expect(listing.articleCount).toBe(6)
    const session = listing.sessions.find((s) => s.id === '2027-06')
    expect(session?.sets.map((s) => s.paperId)).toEqual([
      'cet4-2027-06-s1',
      'cet6-2027-06-s1'
    ])

    // 整卷连读与单篇阅读共用内置卷路径，原卷省略照常显示
    const paperView4 = openPaperReadingView(db, 'cet4-2027-06-s1')
    expect(paperView4).not.toBeNull()
    expect(paperView4!.units.length).toBe(cet4Parsed.preview.sections.length)
    const clozeUnit = paperView4!.units.find((u) => u.unitKind === 'banked_cloze')
    expect(clozeUnit?.content?.wordBank.length).toBe(15)
    expect(clozeUnit?.content?.wordBank[0]?.region.page).toBeGreaterThan(0)

    const paperView6 = openPaperReadingView(db, 'cet6-2027-06-s1')
    const listening6 = paperView6!.units.find((u) => u.unitKind === 'listening')
    expect(listening6?.status).toBe('omitted')
    expect(listening6?.content?.omissionNotice).toBeTruthy()

    const singleArticle = openReadingView(db, 'cet4-2027-06-s1-c1')
    expect(singleArticle).not.toBeNull()
    expect(singleArticle!.paragraphs.length).toBeGreaterThan(0)
  })

  it('相同文件改名不产生副本；同卷另一版本优先补缺并保住收集；同名异卷仍判冲突', async () => {
    const fileA = join(dir, 'original-name.pdf')
    const fileRenamed = join(dir, 'renamed-copy.pdf')
    const fileDifferentVersion = join(dir, 'different-edition.pdf')
    const fileOtherPaper = join(dir, 'same-title-other-paper.pdf')

    const bytesA = buildSampleCetPdf({
      examType: 'cet4',
      header: '2027 年 6 月大学英语四级考试真题（第 1 套）'
    })
    writeFileSync(fileA, bytesA)
    writeFileSync(fileRenamed, bytesA)
    writeFileSync(
      fileDifferentVersion,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 6 月大学英语四级考试真题（第 1 套）',
        doubleColumnOptions: true // 同场次同套但排版/内容不同 → 不同 SHA-256
      })
    )
    writeFileSync(
      fileOtherPaper,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 6 月大学英语四级考试真题（第 1 套）',
        alternateReading: true // 同名同场次同套，但阅读正文完全不同
      })
    )

    const parsedA = await parseCetPdfFile(fileA, { requestId: 'a' })
    expect(parsedA.status).toBe('ready')
    if (parsedA.status !== 'ready') return
    const planA = planPdfImport(db, parsedA.preview, 'pv-a')
    const resA = await confirmPdfImport(db, {
      previewId: 'pv-a',
      preview: parsedA.preview,
      expectedPlanHash: planA.planHash
    })
    expect(resA.status).toBe('imported')

    // 先在已导入文章上做一次阅读定位与选词，验证后续重复/冲突绝不重置既有收集与阅读点
    const viewBefore = openReadingView(db, 'cet4-2027-06-s1-c1')!
    const p0 = viewBefore.paragraphs[0]!
    const s0 = p0.sentences[0]!
    saveReadingPoint(db, {
      articleId: 'cet4-2027-06-s1-c1',
      paragraphId: p0.id,
      sentenceOrdinal: s0.ordinal
    })
    const firstWordMatch = s0.text.match(/[A-Za-z]{4,}/)!
    const collectRes = collectSelection(db, {
      articleId: 'cet4-2027-06-s1-c1',
      paragraphId: p0.id,
      sentenceOrdinal: s0.ordinal,
      start: s0.start + firstWordMatch.index!,
      end: s0.start + firstWordMatch.index! + firstWordMatch[0].length
    })
    expect(collectRes.status).toBe('collected')
    if (collectRes.status !== 'collected') return
    const collectedId = collectRes.sentence.id

    // 1. 相同文件改名：识别为重复，不产生副本
    const parsedRenamed = await parseCetPdfFile(fileRenamed, { requestId: 'b' })
    expect(parsedRenamed.status).toBe('ready')
    if (parsedRenamed.status !== 'ready') return
    const planRenamed = planPdfImport(db, parsedRenamed.preview, 'pv-b')
    expect(planRenamed.disposition).toBe('duplicate')
    expect(planRenamed.summary.addedUnits).toBe(0)
    expect(planRenamed.summary.preservedUnits).toBeGreaterThan(0)
    expect(readLibrary(db).paperCount).toBe(1)

    // 2. 同场次同套但不同 SHA-256，且卷面结构对得上：按同卷另一版本处理
    const parsedDiff = await parseCetPdfFile(fileDifferentVersion, { requestId: 'c' })
    expect(parsedDiff.status).toBe('ready')
    if (parsedDiff.status !== 'ready') return
    const planDiff = planPdfImport(db, parsedDiff.preview, 'pv-c')
    expect(planDiff.disposition).toBe('new-version')
    expect(planDiff.canConfirm).toBe(true)
    expect(planDiff.existingPaperId).toBe('cet4-2027-06-s1')
    expect(planDiff.changes.length).toBe(planDiff.summary.changedUnits)

    const resDiff = await confirmPdfImport(db, {
      previewId: 'pv-c',
      preview: parsedDiff.preview,
      expectedPlanHash: planDiff.planHash
    })
    expect(resDiff.status).toBe('imported')
    if (resDiff.status !== 'imported') return
    expect(resDiff.changedUnits).toBe(planDiff.summary.changedUnits)

    // 既有收集与阅读点完好无损；来源指针换到了新版
    const viewAfter = openReadingView(db, 'cet4-2027-06-s1-c1')!
    expect(viewAfter.collected.length).toBe(1)
    expect(viewAfter.collected[0]!.id).toBe(collectedId)
    expect(viewAfter.collected[0]!.surface).toBe(firstWordMatch[0])
    expect(viewAfter.readingPoint?.paragraphId).toBe(p0.id)
    expect(readPaperDetail(db, 'cet4-2027-06-s1')?.sourceSha256).toBe(
      parsedDiff.preview.source.sha256
    )
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM paper_source_version WHERE paper_id = ?').get(
        'cet4-2027-06-s1'
      )
    ).toEqual({ n: 2 })

    // 3. 同名同场次同套但正文完全不同：不能仅凭标题合并，仍判冲突
    const parsedOther = await parseCetPdfFile(fileOtherPaper, { requestId: 'd' })
    expect(parsedOther.status).toBe('ready')
    if (parsedOther.status !== 'ready') return
    const planOther = planPdfImport(db, parsedOther.preview, 'pv-d')
    expect(planOther.disposition).toBe('conflict')
    expect(planOther.canConfirm).toBe(false)
    const resOther = await confirmPdfImport(db, {
      previewId: 'pv-d',
      preview: parsedOther.preview,
      expectedPlanHash: planOther.planHash
    })
    expect(resOther.status).toBe('conflict')
    expect(openReadingView(db, 'cet4-2027-06-s1-c1')!.collected.length).toBe(1)
  })

  it('同卷新版本：计划列出变化与受影响记录，提交后唯一对应的原句接回新位置', async () => {
    const originalPath = join(dir, 'cet4-2027-08-s1.pdf')
    const revisedPath = join(dir, 'cet4-2027-08-s1-revised.pdf')
    writeFileSync(
      originalPath,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 8 月大学英语四级考试真题（第 1 套）'
      })
    )
    writeFileSync(
      revisedPath,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 8 月大学英语四级考试真题（第 1 套）',
        revisedReading: true
      })
    )

    const parsedOriginal = await parseCetPdfFile(originalPath, { requestId: 'v1' })
    expect(parsedOriginal.status).toBe('ready')
    if (parsedOriginal.status !== 'ready') return
    const planOriginal = planPdfImport(db, parsedOriginal.preview, 'pv-v1')
    const imported = await confirmPdfImport(db, {
      previewId: 'pv-v1',
      preview: parsedOriginal.preview,
      expectedPlanHash: planOriginal.planHash
    })
    expect(imported.status).toBe('imported')

    const view = openReadingView(db, 'cet4-2027-08-s1-c1')!
    const paragraph = view.paragraphs.find((item) => item.text.includes('harassment'))!
    const sentence = paragraph.sentences.find((item) => item.text.includes('harassment'))!
    const offset = sentence.text.indexOf('harassment')
    const collected = collectSelection(db, {
      articleId: 'cet4-2027-08-s1-c1',
      paragraphId: paragraph.id,
      sentenceOrdinal: sentence.ordinal,
      start: sentence.start + offset,
      end: sentence.start + offset + 'harassment'.length
    })
    expect(collected.status).toBe('collected')
    if (collected.status !== 'collected') return
    const collectedId = collected.sentence.id

    const parsedRevised = await parseCetPdfFile(revisedPath, { requestId: 'v2' })
    expect(parsedRevised.status).toBe('ready')
    if (parsedRevised.status !== 'ready') return
    const planRevised = planPdfImport(db, parsedRevised.preview, 'pv-v2')
    expect(planRevised.disposition).toBe('new-version')
    expect(planRevised.canConfirm).toBe(true)
    expect(planRevised.summary.changedUnits).toBeGreaterThan(0)
    expect(planRevised.changes.some((change) => change.kind === 'text')).toBe(true)
    expect(planRevised.summary.affectedCount).toBe(1)
    expect(planRevised.summary.relocatedCount).toBe(1)
    expect(planRevised.summary.pendingCount).toBe(0)
    expect(planRevised.affected[0]).toMatchObject({
      entryMainForm: 'harassment',
      action: 'relocate'
    })

    const confirmed = await confirmPdfImport(db, {
      previewId: 'pv-v2',
      preview: parsedRevised.preview,
      expectedPlanHash: planRevised.planHash
    })
    expect(confirmed.status).toBe('imported')
    if (confirmed.status !== 'imported') return
    expect(confirmed.relocatedCount).toBe(1)
    expect(confirmed.pendingCount).toBe(0)

    const row = db
      .prepare(
        `SELECT id, surface, char_start, char_end FROM entry_sentence WHERE article_id = ?`
      )
      .get('cet4-2027-08-s1-c1') as {
      id: string
      surface: string
      char_start: number
      char_end: number
    }
    expect(row.id).toBe(collectedId)
    expect(row.surface).toBe('harassment')
    expect(row.char_start).toBeGreaterThan(0)
    expect(
      (
        db
          .prepare('SELECT body_text FROM article WHERE id = ?')
          .get('cet4-2027-08-s1-c1') as { body_text: string }
      ).body_text
    ).toContain('Recently workplace harassment')
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM paper_source_version WHERE paper_id = ?').get(
        'cet4-2027-08-s1'
      )
    ).toEqual({ n: 2 })
  })

  it('部分导入：只隔离有疑义项，保留可靠内容；待核对项随卷持久化且不进正式选词/计数/搜索/学习上下文', async () => {
    const mixedPath = join(dir, 'cet4-mixed-issues.pdf')
    writeFileSync(
      mixedPath,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 12 月大学英语四级考试真题（第 2 套）',
        doubleColumnOptions: true,
        crossPageHyphen: true,
        missingQuestion48: true,
        incompleteWordBank: true,
        appendAnswerBooklet: true,
        injectInlineAnswerLeak: true
      })
    )

    const parsed = await parseCetPdfFile(mixedPath, { requestId: 'mixed' })
    expect(parsed.status).toBe('ready')
    if (parsed.status !== 'ready') return

    const plan = planPdfImport(db, parsed.preview, 'pv-mixed')
    expect(plan.disposition).toBe('partial')
    expect(plan.canConfirm).toBe(true)
    expect(plan.summary.reviewItemCount).toBeGreaterThan(0)
    expect(plan.summary.excludedCount + plan.summary.quarantinedCount).toBeGreaterThan(0)

    const res = await confirmPdfImport(db, {
      previewId: 'pv-mixed',
      preview: parsed.preview,
      expectedPlanHash: plan.planHash
    })
    expect(res.status).toBe('imported')
    if (res.status !== 'imported') return
    expect(res.reviewItemCount).toBeGreaterThan(0)

    // 持久化待核对项保留来源、原因、位置与核对依据
    const detail = readPaperDetail(db, res.paperId)!
    expect(detail.reviewItemCount).toBe(res.reviewItemCount)
    expect(detail.reviewItems.length).toBe(res.reviewItemCount)
    expect(detail.sourcePath).toBe(mixedPath)
    expect(detail.sourceSha256).toBe(parsed.preview.source.sha256)
    for (const item of detail.reviewItems) {
      expect(item.reason.length).toBeGreaterThan(0)
      expect(item.region.page).toBeGreaterThan(0)
      expect(item.sourceSha256).toBe(parsed.preview.source.sha256)
    }

    // 缺失词库的选词填空单元词库不计入正式完整词库，其他阅读与题目仍可用
    const cloze = detail.units.find((u) => u.unitKind === 'banked_cloze')
    expect(cloze?.status).toBe('needs-review')
    expect(cloze?.wordBankCount).toBe(0)

    // 排除的范文/答案与疑似混入文本绝不进入正式搜索、正文或学习上下文
    expect(searchLibrary(db, 'First and foremost, this model essay').results).toHaveLength(0)
    expect(searchEverything(db, 'First and foremost, this model essay').articles).toHaveLength(0)
    for (const article of detail.articles) {
      const ctx = readArticleContextMaterials(db, article.id)
      expect(ctx.article?.text).toBeTruthy()
      expect(ctx.article?.text).not.toContain('First and foremost, this model essay')
      expect(ctx.article?.text).not.toContain('答案：')
    }
  })

  it('确认前源文件变更或目标库变化时停止并报 stale；写入中途失败整体回滚不污染资料库', async () => {
    const samplePath = join(dir, 'stale-and-rollback.pdf')
    writeFileSync(
      samplePath,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2028 年 6 月大学英语六级考试真题（第 1 套）'
      })
    )

    const service = createPdfPreviewService({ database: db })
    service.registerPickedFile(samplePath)
    const started = await service.startPreview({ requestId: 'req-1', filePath: samplePath })
    expect(started.status).toBe('ready')
    if (started.status !== 'ready' || !started.previewId) return

    const planRes = await service.getImportPlan({ previewId: started.previewId })
    expect(planRes.status).toBe('ready')
    if (planRes.status !== 'ready') return

    // 1. 模拟写入中途失败：必须整体回滚，不留半截卷或文章
    const failed = await confirmPdfImport(
      db,
      {
        previewId: started.previewId,
        preview: started.preview,
        expectedPlanHash: planRes.plan.planHash
      },
      {
        afterPaperWrite: () => {
          throw new Error('simulated disk write failure')
        }
      }
    )
    expect(failed.status).toBe('failed')
    expect(readLibrary(db).paperCount).toBe(0)
    expect(readLibrary(db).articleCount).toBe(0)

    // 2. 确认前源文件被篡改：必须停下并报 source-changed
    writeFileSync(samplePath, Buffer.from('MODIFIED_AFTER_PREVIEW', 'utf8'))
    const staleSource = await service.confirmImport({
      previewId: started.previewId,
      expectedPlanHash: planRes.plan.planHash
    })
    expect(staleSource.status).toBe('stale')
    if (staleSource.status === 'stale') {
      expect(staleSource.reason).toBe('source-changed')
    }
    expect(readLibrary(db).paperCount).toBe(0)

    // 3. 预览版本号过期（传入旧 planHash）：报 target-changed 并带回最新比对
    const freshBytes = buildSampleCetPdf({
      examType: 'cet6',
      header: '2028 年 6 月大学英语六级考试真题（第 1 套）'
    })
    writeFileSync(samplePath, freshBytes)
    const started2 = await service.startPreview({ requestId: 'req-2', filePath: samplePath })
    expect(started2.status).toBe('ready')
    if (started2.status !== 'ready' || !started2.previewId) return

    const staleTarget = await service.confirmImport({
      previewId: started2.previewId,
      expectedPlanHash: createHash('sha256').update('outdated-hash').digest('hex')
    })
    expect(staleTarget.status).toBe('stale')
    if (staleTarget.status === 'stale') {
      expect(staleTarget.reason).toBe('target-changed')
      expect(staleTarget.plan).toBeDefined()
    }
    expect(readLibrary(db).paperCount).toBe(0)
  })

  it('单题缺项只隔离该题，主体无法确认时不导入；重启后新会话可按持久化来源校验读取原页', async () => {
    const samplePath = join(dir, 'cet6-2029-06-s1.pdf')
    writeFileSync(
      samplePath,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2029 年 6 月大学英语六级考试真题（第 1 套）'
      })
    )

    const parsed = await parseCetPdfFile(samplePath, { requestId: 'q-iso' })
    expect(parsed.status).toBe('ready')
    if (parsed.status !== 'ready') return

    // 1. 构造主体无法确认（examType = unknown）：必须阻止导入
    const unconfirmedPlan = planPdfImport(
      db,
      { ...parsed.preview, examType: 'unknown', examLabel: '未识别' },
      'pv-unknown'
    )
    expect(unconfirmedPlan.disposition).toBe('blocked')
    expect(unconfirmedPlan.canConfirm).toBe(false)

    // 2. 构造单题缺项：只隔离该题，其余题与正文仍可靠可用
    const modifiedSections = parsed.preview.sections.map((sec) => {
      if (sec.kind !== 'careful_reading' || sec.questions.length < 2) return sec
      return {
        ...sec,
        status: 'needs-review' as const,
        questions: sec.questions.map((q, idx) =>
          idx === 0 ? { ...q, status: 'needs-review' as const } : q
        )
      }
    })
    const firstCareful = parsed.preview.sections.find((s) => s.kind === 'careful_reading')!
    const badQ = firstCareful.questions[0]!
    const previewWithOneBadQ = {
      ...parsed.preview,
      sections: modifiedSections,
      anomalies: [
        ...parsed.preview.anomalies,
        {
          id: 'anom-q-missing-opt',
          kind: 'missing-option' as const,
          severity: 'review' as const,
          sectionId: firstCareful.id,
          sectionLabel: firstCareful.title,
          message: `第 ${badQ.number} 题缺少 D 选项`,
          excerpt: badQ.stem || `第 ${badQ.number} 题`,
          region: badQ.region
        }
      ]
    }

    const partialPlan = planPdfImport(db, previewWithOneBadQ, 'pv-one-bad-q')
    expect(partialPlan.disposition).toBe('partial')
    expect(partialPlan.canConfirm).toBe(true)
    expect(partialPlan.summary.isolatedQuestions).toBeGreaterThanOrEqual(1)

    const imported = await confirmPdfImport(db, {
      previewId: 'pv-one-bad-q',
      preview: previewWithOneBadQ,
      expectedPlanHash: partialPlan.planHash
    })
    expect(imported.status).toBe('imported')
    if (imported.status !== 'imported') return

    // 验证该单元只隔离了那 1 道题，正文与其他题仍可用
    const paperView = openPaperReadingView(db, imported.paperId)!
    const carefulUnit = paperView.units.find((u) => u.unitId === `${imported.paperId}-c1`)!
    expect(carefulUnit.article).not.toBeNull()
    expect(carefulUnit.content!.questions.some((q) => q.number === badQ.number)).toBe(false)
    expect(carefulUnit.content!.questions.length).toBe(firstCareful.questions.length - 1)

    // 3. 模拟重启：全新 PdfPreviewService（无 pickedPaths）仍可凭持久化 sourcePath + SHA-256 读取原页，
    //    但未登记的任意路径仍然拒绝
    const restartedService = createPdfPreviewService({ database: db })
    const bytesOk = await restartedService.readVerifiedBytes({
      filePath: samplePath,
      expectedSha256: parsed.preview.source.sha256
    })
    expect(bytesOk.status).toBe('ok')

    const bytesDenied = await restartedService.readVerifiedBytes({
      filePath: join(dir, 'other-unregistered.pdf'),
      expectedSha256: parsed.preview.source.sha256
    })
    expect(bytesDenied.status).toBe('unauthorized')
  })

  it('同原件补缺：已有部分单元时只补齐缺失单元，不重置既有收集与阅读点', async () => {
    const samplePath = join(dir, 'cet6-2029-12-s1.pdf')
    writeFileSync(
      samplePath,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2029 年 12 月大学英语六级考试真题（第 1 套）'
      })
    )

    const parsed = await parseCetPdfFile(samplePath, { requestId: 'fill' })
    expect(parsed.status).toBe('ready')
    if (parsed.status !== 'ready') return

    const plan1 = planPdfImport(db, parsed.preview, 'pv-fill-1')
    const res1 = await confirmPdfImport(db, {
      previewId: 'pv-fill-1',
      preview: parsed.preview,
      expectedPlanHash: plan1.planHash
    })
    expect(res1.status).toBe('imported')

    // 模拟旧库只保留了阅读单元，删掉写作与翻译单元，并在 c1 上保留阅读点与收词
    const viewBefore = openReadingView(db, 'cet6-2029-12-s1-c1')!
    const p0 = viewBefore.paragraphs[0]!
    const s0 = p0.sentences[0]!
    saveReadingPoint(db, {
      articleId: 'cet6-2029-12-s1-c1',
      paragraphId: p0.id,
      sentenceOrdinal: s0.ordinal
    })
    const m = s0.text.match(/[A-Za-z]{4,}/)!
    collectSelection(db, {
      articleId: 'cet6-2029-12-s1-c1',
      paragraphId: p0.id,
      sentenceOrdinal: s0.ordinal,
      start: s0.start + m.index!,
      end: s0.start + m.index! + m[0].length
    })
    db.prepare('DELETE FROM paper_unit WHERE id IN (?, ?)').run(
      'cet6-2029-12-s1-writing',
      'cet6-2029-12-s1-translation'
    )

    const plan2 = planPdfImport(db, parsed.preview, 'pv-fill-2')
    expect(plan2.disposition).toBe('fill-missing')
    expect(plan2.canConfirm).toBe(true)
    expect(plan2.summary.filledUnits).toBe(2)
    expect(plan2.summary.preservedUnits).toBe(parsed.preview.sections.length - 2)

    const res2 = await confirmPdfImport(db, {
      previewId: 'pv-fill-2',
      preview: parsed.preview,
      expectedPlanHash: plan2.planHash
    })
    expect(res2.status).toBe('imported')
    if (res2.status !== 'imported') return
    expect(res2.filledUnits).toBe(2)

    // 既有收集与阅读点完好保留
    const viewAfter = openReadingView(db, 'cet6-2029-12-s1-c1')!
    expect(viewAfter.collected.length).toBe(1)
    expect(viewAfter.readingPoint?.paragraphId).toBe(p0.id)
    expect(readPaperDetail(db, 'cet6-2029-12-s1')?.unitCount).toBe(parsed.preview.sections.length)
  })
})
