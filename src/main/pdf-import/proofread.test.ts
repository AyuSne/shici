import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProofreadCandidate, ProofreadUnitChoice } from '../../shared/pdf-proofread'
import type { PdfExamPreview, PdfPageRegion } from '../../shared/pdf-preview'
import { buildSampleCetPdf } from '../../testing/pdf-fixture'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { confirmPdfImport, planPdfImport } from './importer'
import { createPdfPreviewService } from './preview-service'
import {
  applyPaperUnitProofread,
  applyPersistedReviewProofread,
  applyPreviewProofread,
  loadPaperUnitProofreadContext,
  loadPaperReviewProofreadContext,
  previewPaperUnitProofread,
  previewPersistedReviewProofread,
  previewPreviewProofread,
  validateProofreadCandidate
} from './proofread'

const REGION: PdfPageRegion = { page: 5, x: 0.08, y: 0.2, width: 0.84, height: 0.14 }

function makeBasePreview(): PdfExamPreview {
  return {
    source: {
      sha256: 'a'.repeat(64),
      fileName: 'cet6-2027-06-s1.pdf',
      filePath: 'C:\\tmp\\cet6-2027-06-s1.pdf',
      fileSize: 12345,
      mtimeMs: 1000,
      pageCount: 8,
      compatibility: 'compatible',
      verifiedSampleKey: null
    },
    examType: 'cet6',
    examLabel: '六级',
    sessionKey: '2027-06',
    sessionLabel: '2027年6月',
    examSet: 1,
    setLabel: '第1套',
    paperTitle: '六级 · 2027年6月 · 第1套',
    statusBanner: '检测到 2 项待核对异常，请核对原页后再确认。',
    hasAnomalies: true,
    counts: {
      reliableSections: 1,
      omittedSections: 0,
      needsReviewSections: 1,
      anomalyCount: 2,
      excludedCount: 1,
      quarantinedCount: 0,
      questionCount: 2
    },
    sections: [
      {
        id: 'part-3-section-c-1',
        kind: 'careful_reading',
        partLabel: 'Part III · Section C · Passage One',
        title: '仔细阅读 Passage One',
        status: 'needs-review',
        itemCount: 2,
        itemCountLabel: '2 题',
        pageRange: '第 5–6 页',
        region: REGION,
        directions: 'Read Passage One carefully.',
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [
          {
            id: 'p1',
            letter: null,
            text: 'Researchers discovered a remarkable phenom- enon across modern cities.',
            annotations: [],
            region: REGION,
            crossPageJoins: [{ joinedWord: 'phenomenon', region: REGION }]
          },
          {
            id: 'p2',
            letter: null,
            text: '2027年6月六级真题水印 www.example.com',
            annotations: [],
            region: REGION,
            crossPageJoins: []
          }
        ],
        wordBank: [],
        questionGroups: [
          {
            id: 'g-c1',
            prompt: 'Questions 46 to 50 are based on the following passage.',
            questionNumbers: [46, 51],
            region: REGION
          }
        ],
        questions: [
          {
            itemId: 'q-46',
            number: 46,
            stem: 'What did researchers discover?',
            layout: 'double-column',
            status: 'needs-review',
            options: [
              { optionId: 'q46-A', letter: 'A', text: 'Urban green spaces shrink rapidly.', region: REGION },
              { optionId: 'q46-C', letter: 'C', text: 'Public transit usage doubled.', region: REGION },
              { optionId: 'q46-B', letter: 'B', text: 'Noise levels declined steadily.', region: REGION }
            ],
            region: REGION
          },
          {
            itemId: 'q-51',
            number: 51,
            stem: 'Which factor shaped Passage Two?',
            layout: 'single-column',
            status: 'reliable',
            options: [
              { optionId: 'q51-A', letter: 'A', text: 'Option A', region: REGION },
              { optionId: 'q51-B', letter: 'B', text: 'Option B', region: REGION },
              { optionId: 'q51-C', letter: 'C', text: 'Option C', region: REGION },
              { optionId: 'q51-D', letter: 'D', text: 'Option D', region: REGION }
            ],
            region: REGION
          }
        ]
      },
      {
        id: 'part-3-section-c-2',
        kind: 'careful_reading',
        partLabel: 'Part III · Section C · Passage Two',
        title: '仔细阅读 Passage Two',
        status: 'reliable',
        itemCount: 0,
        itemCountLabel: '0 题',
        pageRange: '第 7 页',
        region: { ...REGION, page: 7 },
        directions: 'Read Passage Two carefully.',
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [
          {
            id: 'p1',
            letter: null,
            text: 'Passage two examines coastal ecosystems.',
            annotations: [],
            region: { ...REGION, page: 7 },
            crossPageJoins: []
          }
        ],
        wordBank: [],
        questionGroups: [
          {
            id: 'g-c2',
            prompt: 'Questions 51 to 55 are based on the following passage.',
            questionNumbers: [],
            region: { ...REGION, page: 7 }
          }
        ],
        questions: []
      }
    ],
    anomalies: [
      {
        id: 'an-46',
        kind: 'missing-option',
        severity: 'review',
        sectionId: 'part-3-section-c-1',
        sectionLabel: '仔细阅读 Passage One',
        message: '第 46 题仅识别到 3 个选项，缺少 D 项。',
        excerpt: '46. What did researchers discover?',
        region: REGION
      },
      {
        id: 'an-hyphen',
        kind: 'cross-page-hyphen',
        severity: 'review',
        sectionId: 'part-3-section-c-1',
        sectionLabel: '仔细阅读 Passage One',
        message: '检测到跨页断词 phenom- enon，请对照原页核对。',
        excerpt: 'phenom- enon',
        region: REGION
      }
    ],
    excludedBlocks: [
      {
        id: 'ex-1',
        disposition: 'excluded',
        category: 'answer-key',
        reason: '合订本标准答案/参考答案区，已自动排除',
        excerpt: '参考答案 46-50 ABCDD',
        region: { ...REGION, page: 8 }
      }
    ]
  }
}

describe('proofread 核心校验、预览与持久化补回', () => {
  let dir: string
  let db: AppDatabase

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shici-proofread-'))
    db = openDatabase(join(dir, 'test.db'))
    migrate(db)
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('结构再校验拦截缺选项与疑似答案混入，确保继续待核对', () => {
    const units: ProofreadUnitChoice[] = [
      { unitId: 'u1', unitKind: 'careful_reading', label: '仔细阅读 Passage One', groups: [] }
    ]

    const stillMissingOption: ProofreadCandidate = {
      kind: 'question',
      unitId: 'u1',
      unitKind: 'careful_reading',
      question: {
        itemId: 'q-46',
        number: 46,
        stem: 'What did researchers discover?',
        layout: 'single-column',
        targetUnitId: 'u1',
        targetGroupId: null,
        region: REGION,
        options: [
          { optionId: 'o1', letter: 'A', text: 'One', region: REGION },
          { optionId: 'o2', letter: 'B', text: 'Two', region: REGION },
          { optionId: 'o3', letter: 'C', text: 'Three', region: REGION }
        ]
      }
    }
    const missingIssues = validateProofreadCandidate(stillMissingOption, units)
    expect(missingIssues.some((i) => i.code === 'missing-options')).toBe(true)

    const withAnswerLeak: ProofreadCandidate = {
      kind: 'question',
      unitId: 'u1',
      unitKind: 'careful_reading',
      question: {
        itemId: 'q-46',
        number: 46,
        stem: 'What did researchers discover? 【参考答案】B',
        layout: 'single-column',
        targetUnitId: 'u1',
        targetGroupId: null,
        region: REGION,
        options: [
          { optionId: 'o1', letter: 'A', text: 'One', region: REGION },
          { optionId: 'o2', letter: 'B', text: 'Two', region: REGION },
          { optionId: 'o3', letter: 'C', text: 'Three', region: REGION },
          { optionId: 'o4', letter: 'D', text: 'Four', region: REGION }
        ]
      }
    }
    const leakIssues = validateProofreadCandidate(withAnswerLeak, units)
    expect(leakIssues.some((i) => i.code === 'answer-leak')).toBe(true)
  })

  it('导入前校对：补齐缺失选项、纠正双栏错序、跨章节改归属、修断词与去水印，且保留已排除答案区', () => {
    const preview = makeBasePreview()

    // 1. 补齐第 46 题缺失的 D 项并纠正双栏错序 (A, C, B -> A, B, C, D)
    const fixedQ46: ProofreadCandidate = {
      kind: 'question',
      unitId: 'part-3-section-c-1',
      unitKind: 'careful_reading',
      question: {
        itemId: 'q-46',
        number: 46,
        stem: 'What did researchers discover?',
        layout: 'double-column',
        targetUnitId: 'part-3-section-c-1',
        targetGroupId: 'g-c1',
        region: REGION,
        options: [
          { optionId: 'q46-A', letter: 'A', text: 'Urban green spaces shrink rapidly.', region: REGION },
          { optionId: 'q46-B', letter: 'B', text: 'Noise levels declined steadily.', region: REGION },
          { optionId: 'q46-C', letter: 'C', text: 'Public transit usage doubled.', region: REGION },
          { optionId: 'q46-D', letter: 'D', text: 'Solar rooftops cut peak demand.', region: REGION }
        ]
      }
    }

    const q46Impact = previewPreviewProofread(preview, 'part-3-section-c-1', fixedQ46)
    expect(q46Impact.valid).toBe(true)
    expect(q46Impact.canApply).toBe(true)
    expect(q46Impact.diffs.length).toBeGreaterThan(0)

    const afterQ46 = applyPreviewProofread(preview, 'part-3-section-c-1', fixedQ46)
    expect(afterQ46.status).toBe('applied')
    if (afterQ46.status !== 'applied') return

    const sec1AfterQ46 = afterQ46.preview.sections[0]!
    const q46 = sec1AfterQ46.questions.find((q) => q.number === 46)!
    expect(q46.options.map((o) => o.letter)).toEqual(['A', 'B', 'C', 'D'])
    expect(q46.status).toBe('reliable')
    expect(afterQ46.preview.anomalies.some((a) => a.id === 'an-46')).toBe(false)
    // 已排除的答案块绝不被放行或删除
    expect(afterQ46.preview.excludedBlocks).toHaveLength(1)

    // 2. 把误归属到 Passage One 的第 51 题移回 Passage Two
    const reassignQ51: ProofreadCandidate = {
      kind: 'question',
      unitId: 'part-3-section-c-1',
      unitKind: 'careful_reading',
      question: {
        itemId: 'q-51',
        number: 51,
        stem: 'Which factor shaped Passage Two?',
        layout: 'single-column',
        targetUnitId: 'part-3-section-c-2',
        targetGroupId: 'g-c2',
        region: REGION,
        options: [
          { optionId: 'q51-A', letter: 'A', text: 'Option A', region: REGION },
          { optionId: 'q51-B', letter: 'B', text: 'Option B', region: REGION },
          { optionId: 'q51-C', letter: 'C', text: 'Option C', region: REGION },
          { optionId: 'q51-D', letter: 'D', text: 'Option D', region: REGION }
        ]
      }
    }
    const afterMove = applyPreviewProofread(afterQ46.preview, 'part-3-section-c-1', reassignQ51)
    expect(afterMove.status).toBe('applied')
    if (afterMove.status !== 'applied') return
    expect(afterMove.preview.sections[0]!.questions.map((q) => q.number)).toEqual([46])
    expect(afterMove.preview.sections[1]!.questions.map((q) => q.number)).toEqual([51])

    // 3. 修正跨页断词并删除误入水印段落
    const fixedPassage: ProofreadCandidate = {
      kind: 'passage',
      unitId: 'part-3-section-c-1',
      unitKind: 'careful_reading',
      articleId: null,
      paragraphs: [
        {
          id: 'p1',
          letter: null,
          text: 'Researchers discovered a remarkable phenomenon across modern cities.',
          region: REGION
        }
      ]
    }
    const afterPassage = applyPreviewProofread(afterMove.preview, 'part-3-section-c-1', fixedPassage)
    expect(afterPassage.status).toBe('applied')
    if (afterPassage.status !== 'applied') return
    expect(afterPassage.preview.sections[0]!.paragraphs).toHaveLength(1)
    expect(afterPassage.preview.sections[0]!.paragraphs[0]!.text).toContain('phenomenon')
    expect(afterPassage.preview.anomalies).toHaveLength(0)
    expect(afterPassage.preview.hasAnomalies).toBe(false)
    expect(afterPassage.preview.sections[0]!.status).toBe('reliable')
  })

  it('导入后校对：原位补回隔离题且只出现一次、设置 manual_override 并写入修正日志', () => {
    const paperId = 'cet6-2027-06-s1'
    const unitId = `${paperId}-c1`
    const reviewId = `${paperId}:rev:part-3-section-c-1:q-46`

    db.prepare(
      `INSERT INTO exam_paper (
         id, exam_type, exam_label, session_key, session_label,
         exam_year, exam_month, exam_set, set_label, title,
         source_pdf, source_sha256, source_path, page_count
       ) VALUES (?, 'cet6', '六级', '2027-06', '2027年6月', 2027, 6, 1, '第1套', '六级 · 2027年6月 · 第1套',
                 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', 8)`
    ).run(paperId, 'a'.repeat(64))

    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id, page_start, page_end, region_json, content_json
       ) VALUES (?, ?, 'careful_reading', 'Part III · Section C · Passage One', '仔细阅读 Passage One', 'needs-review', 0, NULL, 5, 6, ?, ?)`
    ).run(
      unitId,
      paperId,
      JSON.stringify(REGION),
      JSON.stringify({
        directions: 'Read carefully.',
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questionGroups: [
          {
            groupId: 'g-c1',
            prompt: 'Questions 46 to 50 are based on the following passage.',
            questionItemIds: ['q-47'],
            questionNumbers: [47],
            region: REGION
          }
        ],
        questions: [
          {
            itemId: 'q-47',
            number: 47,
            stem: 'Existing reliable question 47',
            layout: 'single-column',
            status: 'reliable',
            options: [
              { optionId: 'q47-A', letter: 'A', text: 'A', region: REGION },
              { optionId: 'q47-B', letter: 'B', text: 'B', region: REGION },
              { optionId: 'q47-C', letter: 'C', text: 'C', region: REGION },
              { optionId: 'q47-D', letter: 'D', text: 'D', region: REGION }
            ],
            region: REGION
          }
        ]
      })
    )

    const isolatedCandidate: ProofreadCandidate = {
      kind: 'question',
      unitId,
      unitKind: 'careful_reading',
      question: {
        itemId: 'q-46',
        number: 46,
        stem: 'What did the study show?',
        layout: 'single-column',
        targetUnitId: unitId,
        targetGroupId: 'g-c1',
        region: REGION,
        options: [
          { optionId: 'q46-A', letter: 'A', text: 'First choice', region: REGION },
          { optionId: 'q46-B', letter: 'B', text: 'Second choice', region: REGION },
          { optionId: 'q46-C', letter: 'C', text: 'Third choice', region: REGION }
        ]
      }
    }

    db.prepare(
      `INSERT INTO paper_review_item (
         id, paper_id, unit_id, unit_label, kind, severity, scope, item_ref, reason, excerpt,
         region_json, source_pdf, source_sha256, source_path, candidate_json
       ) VALUES (?, ?, ?, '仔细阅读 Passage One', 'missing-option', 'review', 'question', '第 46 题',
                 '第 46 题缺少 D 项', 'What did the study show?', ?, 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', ?)`
    ).run(reviewId, paperId, unitId, JSON.stringify(REGION), 'a'.repeat(64), JSON.stringify(isolatedCandidate))

    const loaded = loadPaperReviewProofreadContext(db, paperId, reviewId)
    expect(loaded).not.toBeNull()
    expect(loaded!.candidate.kind).toBe('question')

    const fixedCandidate: ProofreadCandidate = {
      ...isolatedCandidate,
      question: {
        ...isolatedCandidate.question,
        options: [
          ...isolatedCandidate.question.options,
          { optionId: 'q46-D', letter: 'D', text: 'Fourth choice', region: REGION }
        ]
      }
    }

    const impact = previewPersistedReviewProofread(db, paperId, reviewId, fixedCandidate)
    expect(impact.status).toBe('ready')
    if (impact.status !== 'ready') return
    expect(impact.impact.canApply).toBe(true)
    expect(impact.impact.requiresSafeRevision).toBe(false)

    const applied = applyPersistedReviewProofread(db, paperId, reviewId, fixedCandidate)
    expect(applied.status).toBe('applied')
    if (applied.status !== 'applied') return
    expect(applied.remainingReviewCount).toBe(0)

    // 检查 paper_unit：第 46 题原位补全在 47 之前且只出现一次，状态恢复 reliable，manual_override = 1
    const unitRow = db
      .prepare('SELECT status, manual_override, content_json FROM paper_unit WHERE id = ?')
      .get(unitId) as { status: string; manual_override: number; content_json: string }
    expect(unitRow.status).toBe('reliable')
    expect(unitRow.manual_override).toBe(1)
    const content = JSON.parse(unitRow.content_json)
    expect(content.questions.map((q: { number: number }) => q.number)).toEqual([46, 47])
    expect(content.questionGroups[0].questionNumbers).toEqual([46, 47])

    // 检查修正记录落库，待核对项已移除
    const logs = db
      .prepare('SELECT review_item_id, scope, target_ref FROM paper_proofread_log WHERE paper_id = ?')
      .all(paperId) as Array<{ review_item_id: string; scope: string; target_ref: string }>
    expect(logs).toHaveLength(1)
    expect(logs[0]!.review_item_id).toBe(reviewId)
    expect(db.prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ?').get(paperId)).toEqual({
      n: 0
    })
  })

  it('触及已有已收集原句时按唯一对应对接回原位，保留记录 id、词形与收集时间', () => {
    const paperId = 'cet6-2027-06-s1'
    const unitId = `${paperId}-c1`
    const reviewId = `${paperId}:rev:passage`

    db.prepare(
      `INSERT INTO exam_paper (
         id, exam_type, exam_label, session_key, session_label,
         exam_year, exam_month, exam_set, set_label, title,
         source_pdf, source_sha256, source_path, page_count
       ) VALUES (?, 'cet6', '六级', '2027-06', '2027年6月', 2027, 6, 1, '第1套', '六级 · 2027年6月 · 第1套',
                 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', 8)`
    ).run(paperId, 'a'.repeat(64))

    db.prepare(
      `INSERT INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256, ordinal
       ) VALUES (?, 'Passage One', 'careful_reading', 'exam', '仔细阅读 Passage One', '2027-06', '2027年6月', '第1套',
                 2027, 6, 1, 10, 'The resilient city grew.', 'cet6.pdf', ?, 0)`
    ).run(unitId, 'a'.repeat(64))

    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 5, 5)`
    ).run(unitId)

    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 0, 24, 5)`
    ).run(unitId)

    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id, page_start, page_end, region_json, content_json
       ) VALUES (?, ?, 'careful_reading', 'Part III · Section C · Passage One', '仔细阅读 Passage One', 'needs-review', 0, ?, 5, 5, ?, ?)`
    ).run(
      unitId,
      paperId,
      unitId,
      JSON.stringify(REGION),
      JSON.stringify({
        directions: null,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questionGroups: [],
        questions: []
      })
    )

    // 在该段落已有 1 条已收集原句
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-1', 'resilient', 'resilient', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`
    ).run()
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at
       ) VALUES ('es-1', 'we-1', ?, 'p1', 0, 'resilient', 4, 13, '2026-12-12T00:00:00Z')`
    ).run(unitId)

    const passageCandidate: ProofreadCandidate = {
      kind: 'passage',
      unitId,
      unitKind: 'careful_reading',
      articleId: unitId,
      paragraphs: [{ id: 'p1', letter: null, text: 'The resilient city grew.', region: REGION }]
    }
    db.prepare(
      `INSERT INTO paper_review_item (
         id, paper_id, unit_id, unit_label, kind, severity, scope, item_ref, reason, excerpt,
         region_json, source_pdf, source_sha256, source_path, candidate_json
       ) VALUES (?, ?, ?, '仔细阅读 Passage One', 'cross-page-hyphen', 'review', 'passage', '正文',
                 '跨页断词', 'resilient', ?, 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', ?)`
    ).run(reviewId, paperId, unitId, JSON.stringify(REGION), 'a'.repeat(64), JSON.stringify(passageCandidate))

    const edited: ProofreadCandidate = {
      ...passageCandidate,
      paragraphs: [
        {
          id: 'p1',
          letter: null,
          text: 'Recently the resilient city grew.',
          region: REGION
        }
      ]
    }

    const previewRes = previewPersistedReviewProofread(db, paperId, reviewId, edited)
    expect(previewRes.status).toBe('ready')
    if (previewRes.status !== 'ready') return
    expect(previewRes.impact.requiresSafeRevision).toBe(true)
    expect(previewRes.impact.affectedSentenceCount).toBe(1)
    expect(previewRes.impact.affectedPaperCount).toBe(0)
    expect(previewRes.impact.relocatedCount).toBe(1)
    expect(previewRes.impact.pendingCount).toBe(0)
    expect(previewRes.impact.affectedEntries).toEqual(['resilient'])
    expect(previewRes.impact.canApply).toBe(true)
    expect(previewRes.impact.revisionHash).not.toBeNull()
    expect(previewRes.impact.relocations).toHaveLength(1)
    expect(previewRes.impact.relocations[0]!.action).toBe('relocate')

    // 提交时先核对版本指纹，再按原 id 接回新位置
    const staleRes = applyPersistedReviewProofread(db, paperId, reviewId, edited, {
      expectedRevisionHash: 'stale'
    })
    expect(staleRes.status).toBe('stale')

    const applyRes = applyPersistedReviewProofread(db, paperId, reviewId, edited, {
      expectedRevisionHash: previewRes.impact.revisionHash ?? undefined
    })
    expect(applyRes.status).toBe('applied')
    if (applyRes.status !== 'applied') return
    expect(applyRes.relocatedCount).toBe(1)
    expect(applyRes.pendingCount).toBe(0)

    const para = db
      .prepare('SELECT text FROM paragraph WHERE article_id = ? AND id = ?')
      .get(unitId, 'p1') as { text: string }
    expect(para.text).toBe('Recently the resilient city grew.')

    const relocated = db
      .prepare(
        `SELECT id, surface, char_start, char_end, collected_at FROM entry_sentence
          WHERE entry_id = 'we-1'`
      )
      .all() as Array<{
      id: string
      surface: string
      char_start: number
      char_end: number
      collected_at: string
    }>
    expect(relocated).toHaveLength(1)
    expect(relocated[0]!.id).toBe('es-1')
    expect(relocated[0]!.surface).toBe('resilient')
    expect(relocated[0]!.char_start).toBe(13)
    expect(relocated[0]!.char_end).toBe(22)
    expect(relocated[0]!.collected_at).toBe('2026-12-12T00:00:00Z')
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()
    ).toEqual({ n: 0 })
  })

  it('所选词随校对改变时保留旧文、词形、范围与学习关系，等待手动重新关联', () => {
    const paperId = 'cet6-2027-06-s1'
    const unitId = `${paperId}-c1`
    const reviewId = `${paperId}:rev:passage`

    db.prepare(
      `INSERT INTO exam_paper (
         id, exam_type, exam_label, session_key, session_label,
         exam_year, exam_month, exam_set, set_label, title,
         source_pdf, source_sha256, source_path, page_count
       ) VALUES (?, 'cet6', '六级', '2027-06', '2027年6月', 2027, 6, 1, '第1套', '六级 · 2027年6月 · 第1套',
                 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', 8)`
    ).run(paperId, 'a'.repeat(64))

    db.prepare(
      `INSERT INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256, ordinal
       ) VALUES (?, 'Passage One', 'careful_reading', 'exam', '仔细阅读 Passage One', '2027-06', '2027年6月', '第1套',
                 2027, 6, 1, 10, 'The resilient city grew.', 'cet6.pdf', ?, 0)`
    ).run(unitId, 'a'.repeat(64))

    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 5, 5)`
    ).run(unitId)
    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 0, 24, 5)`
    ).run(unitId)
    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id, page_start, page_end, region_json, content_json
       ) VALUES (?, ?, 'careful_reading', 'Part III · Section C · Passage One', '仔细阅读 Passage One', 'needs-review', 0, ?, 5, 5, ?, ?)`
    ).run(
      unitId,
      paperId,
      unitId,
      JSON.stringify(REGION),
      JSON.stringify({
        directions: null,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questionGroups: [],
        questions: []
      })
    )
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-1', 'resilient', 'resilient', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`
    ).run()
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at
       ) VALUES ('es-1', 'we-1', ?, 'p1', 0, 'resilient', 4, 13, '2026-12-12T00:00:00Z')`
    ).run(unitId)
    db.prepare(
      `INSERT INTO learning_note (id, entry_id, body, pinned, source_kind, created_at, updated_at)
       VALUES ('ln-1', 'we-1', '有韧性的', 1, 'manual', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`
    ).run()

    const candidate: ProofreadCandidate = {
      kind: 'passage',
      unitId,
      unitKind: 'careful_reading',
      articleId: unitId,
      paragraphs: [
        { id: 'p1', letter: null, text: 'The resilience of the city grew.', region: REGION }
      ]
    }
    db.prepare(
      `INSERT INTO paper_review_item (
         id, paper_id, unit_id, unit_label, kind, severity, scope, item_ref, reason, excerpt,
         region_json, source_pdf, source_sha256, source_path, candidate_json
       ) VALUES (?, ?, ?, '仔细阅读 Passage One', 'cross-page-hyphen', 'review', 'passage', '正文',
                 '跨页断词', 'resilient', ?, 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', ?)`
    ).run(
      reviewId,
      paperId,
      unitId,
      JSON.stringify(REGION),
      'a'.repeat(64),
      JSON.stringify({
        kind: 'passage',
        unitId,
        unitKind: 'careful_reading',
        articleId: unitId,
        paragraphs: [{ id: 'p1', letter: null, text: 'The resilient city grew.', region: REGION }]
      })
    )

    const preview = previewPersistedReviewProofread(db, paperId, reviewId, candidate)
    expect(preview.status).toBe('ready')
    if (preview.status !== 'ready') return
    expect(preview.impact.canApply).toBe(true)
    expect(preview.impact.relocatedCount).toBe(0)
    expect(preview.impact.pendingCount).toBe(1)
    expect(preview.impact.relocations[0]!.reason).toBe('changed')

    const applied = applyPersistedReviewProofread(db, paperId, reviewId, candidate, {
      expectedRevisionHash: preview.impact.revisionHash ?? undefined
    })
    expect(applied.status).toBe('applied')
    if (applied.status !== 'applied') return
    expect(applied.relocatedCount).toBe(0)
    expect(applied.pendingCount).toBe(1)

    // 原记录已经离开正式收集，但词条、学习内容与旧快照都还在。
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_sentence').get()).toEqual({ n: 0 })
    expect(db.prepare("SELECT COUNT(*) AS n FROM word_entry WHERE id = 'we-1'").get()).toEqual({
      n: 1
    })
    expect(db.prepare("SELECT COUNT(*) AS n FROM learning_note WHERE id = 'ln-1'").get()).toEqual({
      n: 1
    })
    const pending = db
      .prepare('SELECT * FROM entry_source_pending WHERE id = ?')
      .get('es-1') as {
      entry_id: string
      kind: string
      surface: string
      char_start: number
      char_end: number
      source_text: string
      source_label: string
      collected_at: string
      reason: string
      candidates_json: string
    }
    expect(pending.entry_id).toBe('we-1')
    expect(pending.kind).toBe('sentence')
    expect(pending.surface).toBe('resilient')
    expect(pending.char_start).toBe(4)
    expect(pending.char_end).toBe(13)
    expect(pending.source_text).toBe('The resilient city grew.')
    expect(pending.source_label).toContain('Passage One')
    expect(pending.collected_at).toBe('2026-12-12T00:00:00Z')
    expect(pending.reason).toBe('changed')
    const candidates = JSON.parse(pending.candidates_json) as Array<{
      paragraphId: string
      text: string
    }>
    expect(candidates.length).toBeGreaterThan(0)
    expect(candidates[0]!.paragraphId).toBe('p1')
    expect(candidates[0]!.text).toBe('The resilience of the city grew.')
  })

  it('主动校对任意单元：不依赖待核对项，唯一对应接回并写修正日志', () => {
    const paperId = 'cet6-2027-06-s1'
    const unitId = `${paperId}-c1`

    db.prepare(
      `INSERT INTO exam_paper (
         id, exam_type, exam_label, session_key, session_label,
         exam_year, exam_month, exam_set, set_label, title,
         source_pdf, source_sha256, source_path, page_count
       ) VALUES (?, 'cet6', '六级', '2027-06', '2027年6月', 2027, 6, 1, '第1套', '六级 · 2027年6月 · 第1套',
                 'cet6.pdf', ?, 'C:\\tmp\\cet6.pdf', 8)`
    ).run(paperId, 'a'.repeat(64))
    db.prepare(
      `INSERT INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256, ordinal
       ) VALUES (?, 'Passage One', 'careful_reading', 'exam', '仔细阅读 Passage One', '2027-06', '2027年6月', '第1套',
                 2027, 6, 1, 10, 'The resilient city grew.', 'cet6.pdf', ?, 0)`
    ).run(unitId, 'a'.repeat(64))
    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 5, 5)`
    ).run(unitId)
    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES (?, 'p1', 0, 'The resilient city grew.', 0, 24, 5)`
    ).run(unitId)
    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id, page_start, page_end, region_json, content_json
       ) VALUES (?, ?, 'careful_reading', 'Part III · Section C · Passage One', '仔细阅读 Passage One', 'reliable', 0, ?, 5, 5, ?, ?)`
    ).run(
      unitId,
      paperId,
      unitId,
      JSON.stringify(REGION),
      JSON.stringify({
        directions: null,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questionGroups: [],
        questions: []
      })
    )
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-1', 'resilient', 'resilient', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`
    ).run()
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at
       ) VALUES ('es-1', 'we-1', ?, 'p1', 0, 'resilient', 4, 13, '2026-12-12T00:00:00Z')`
    ).run(unitId)

    const ctx = loadPaperUnitProofreadContext(db, paperId, unitId)
    expect(ctx).not.toBeNull()
    expect(ctx!.candidate.kind).toBe('unit')
    if (ctx!.candidate.kind !== 'unit') return
    expect(ctx!.candidate.paragraphs[0]!.text).toBe('The resilient city grew.')

    const candidate: ProofreadCandidate = {
      ...ctx!.candidate,
      paragraphs: [
        { id: 'p1', letter: null, text: 'Recently the resilient city grew.', region: REGION }
      ]
    }
    const preview = previewPaperUnitProofread(db, paperId, unitId, candidate)
    expect(preview.status).toBe('ready')
    if (preview.status !== 'ready') return
    expect(preview.impact.canApply).toBe(true)
    expect(preview.impact.relocatedCount).toBe(1)

    const applied = applyPaperUnitProofread(db, paperId, unitId, candidate, {
      expectedRevisionHash: preview.impact.revisionHash ?? undefined
    })
    expect(applied.status).toBe('applied')
    if (applied.status !== 'applied') return
    expect(applied.relocatedCount).toBe(1)

    const sentence = db
      .prepare('SELECT id, char_start, char_end FROM entry_sentence WHERE entry_id = ?')
      .get('we-1') as { id: string; char_start: number; char_end: number }
    expect(sentence.id).toBe('es-1')
    expect(sentence.char_start).toBe(13)
    expect(sentence.char_end).toBe(22)

    const log = db
      .prepare('SELECT review_item_id, scope, summary FROM paper_proofread_log')
      .get() as { review_item_id: string | null; scope: string; summary: string }
    expect(log.review_item_id).toBeNull()
    expect(log.scope).toBe('unit')
    expect(log.summary).toContain('自动重新关联 1 处')
    expect(db.prepare('SELECT COUNT(*) AS n FROM paper_review_item').get()).toEqual({ n: 0 })

    const stale = applyPaperUnitProofread(db, paperId, unitId, candidate, {
      expectedRevisionHash: 'stale'
    })
    expect(stale.status).toBe('stale')
  })

  it('再次解析同一 PDF 与重新指定不匹配/匹配的源 PDF：保留已确认修正与待核对进度，不修改原 PDF', async () => {
    const pdfBytes = buildSampleCetPdf({
      examType: 'cet6',
      header: '2027 年 6 月大学英语六级考试真题（第 1 套）',
      missingOption46D: true
    })
    const otherBytes = buildSampleCetPdf({
      examType: 'cet4',
      header: '2027 年 6 月大学英语四级考试真题（第 1 套）'
    })
    const pdfPath = join(dir, 'cet6-source.pdf')
    const movedPath = join(dir, 'cet6-source-moved.pdf')
    const wrongPath = join(dir, 'cet4-wrong.pdf')
    writeFileSync(pdfPath, pdfBytes)
    writeFileSync(movedPath, pdfBytes)
    writeFileSync(wrongPath, otherBytes)

    const service = createPdfPreviewService({ database: db })
    service.registerPickedFile(pdfPath)
    const previewRes = await service.startPreview({ requestId: 'r1', filePath: pdfPath })
    expect(previewRes.status).toBe('ready')
    if (previewRes.status !== 'ready') return

    const plan = planPdfImport(db, previewRes.preview, previewRes.previewId!)
    const imported = await confirmPdfImport(db, {
      previewId: previewRes.previewId!,
      preview: previewRes.preview,
      expectedPlanHash: plan.planHash
    })
    expect(imported.status).toBe('imported')
    if (imported.status !== 'imported') return
    expect(imported.reviewItemCount).toBe(1)

    // 1. 尝试指定指纹不匹配的 PDF → 明确报错且待核对进度保留
    const mismatchRes = await service.relocatePaperSource(imported.paperId, wrongPath)
    expect(mismatchRes.status).toBe('mismatch')
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ?').get(imported.paperId)
    ).toEqual({ n: 1 })

    // 2. 指定指纹匹配的移动副本 → 成功更新 source_path
    const relocatedRes = await service.relocatePaperSource(imported.paperId, movedPath)
    expect(relocatedRes.status).toBe('relocated')

    // 3. 校对并补回第 46 题缺失的 D 项
    const reviewRow = db
      .prepare('SELECT id FROM paper_review_item WHERE paper_id = ?')
      .get(imported.paperId) as { id: string }
    const ctx = loadPaperReviewProofreadContext(db, imported.paperId, reviewRow.id)!
    expect(ctx.candidate.kind).toBe('question')
    if (ctx.candidate.kind !== 'question') return
    const fixed: ProofreadCandidate = {
      ...ctx.candidate,
      question: {
        ...ctx.candidate.question,
        options: [
          ...ctx.candidate.question.options,
          { optionId: 'q46-D', letter: 'D', text: 'Restored option D', region: ctx.candidate.question.region }
        ]
      }
    }
    const applied = applyPersistedReviewProofread(db, imported.paperId, reviewRow.id, fixed)
    expect(applied.status).toBe('applied')

    // 4. 再次解析同一 PDF 并比对导入计划：不复活已解决的待核对项，也不覆盖已确认的人工修正
    const rePlan = planPdfImport(db, previewRes.preview, 'reparse-1')
    expect(rePlan.disposition).toBe('duplicate')
    expect(rePlan.summary.reviewItemCount).toBe(0)
  })
})
