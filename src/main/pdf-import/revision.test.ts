import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PaperUnitContent } from '../../shared/paper'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import {
  applyPaperUnitRevisions,
  planPaperUnitRevisions,
  type UnitRevision
} from './revision'

const REGION = { page: 5, x: 0.08, y: 0.2, width: 0.84, height: 0.14 }

function emptyContent(overrides: Partial<PaperUnitContent> = {}): PaperUnitContent {
  return {
    directions: null,
    omissionNotice: null,
    givenSentence: null,
    chinesePassage: null,
    passageTitle: null,
    paragraphs: [],
    wordBank: [],
    questionGroups: [],
    questions: [],
    ...overrides
  }
}

function question(number: number, stem: string, options: string[]) {
  return {
    itemId: `unit:q-${number}`,
    number,
    stem,
    layout: 'single-column' as const,
    status: 'reliable' as const,
    region: REGION,
    options: options.map((text, index) => ({
      optionId: `unit:q-${number}:${'ABCD'[index]}`,
      letter: 'ABCD'[index]!,
      text,
      region: REGION
    }))
  }
}

describe('安全修订：计划、迁移与回滚', () => {
  let dir: string
  let db: AppDatabase

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shici-revision-'))
    db = openDatabase(join(dir, 'test.db'))
    migrate(db)

    db.prepare(
      `INSERT INTO exam_paper (
         id, exam_type, exam_label, session_key, session_label,
         exam_year, exam_month, exam_set, set_label, title,
         source_pdf, source_sha256, source_version
       ) VALUES ('p1', 'cet6', '六级', '2026-06', '2026年6月', 2026, 6, 1, '第1套',
                 '六级 · 2026年6月 · 第1套', 'cet6.pdf', 'sha-old', 1)`
    ).run()
    db.prepare(
      `INSERT INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256, ordinal
       ) VALUES ('p1-c1', 'Passage One', 'careful_reading', 'exam', '仔细阅读 Passage One',
                 '2026-06', '2026年6月', '第1套', 2026, 6, 1, 10,
                 'The resilient city grew.', 'cet6.pdf', 'sha-old', 0)`
    ).run()
    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES ('p1-c1', 'P1', 0, 'The resilient city grew.', 5, 5)`
    ).run()
    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES ('p1-c1', 'P1', 0, 'The resilient city grew.', 0, 24, 5)`
    ).run()
    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id,
         page_start, page_end, region_json, content_json
       ) VALUES ('p1-c1', 'p1', 'careful_reading', 'Part III', '仔细阅读 Passage One',
                 'reliable', 0, 'p1-c1', 5, 5, ?, ?)`
    ).run(
      JSON.stringify(REGION),
      JSON.stringify(
        emptyContent({ questions: [question(46, 'Why?', ['A1', 'B1', 'C1', 'D1'])] })
      )
    )
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-1', 'resilient', 'resilient', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    ).run()
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at
       ) VALUES ('es-1', 'we-1', 'p1-c1', 'P1', 0, 'resilient', 4, 13, '2026-12-01T00:00:00Z')`
    ).run()
    db.prepare(
      `INSERT INTO entry_paper_source (
         id, entry_id, paper_id, unit_id, target_kind, target_id, source_key,
         surface, char_start, char_end, source_text, source_label, source_page, collected_at
       ) VALUES ('eps-1', 'we-1', 'p1', 'p1-c1', 'option', 'unit:q-46:A',
                 'option:unit:q-46:A', 'A1', 0, 2, 'A1', '第 46 题 A 项', 5, '2026-12-01T00:00:00Z')`
    ).run()
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  function revision(text: string, content: PaperUnitContent): UnitRevision {
    return {
      unitId: 'p1-c1',
      unitKind: 'careful_reading',
      content,
      paragraphs: [{ id: 'P1', letter: null, text, page: 5 }],
      markManualOverride: true
    }
  }

  it('正文里唯一对应的原句和仍在的选项各自接回，记录 id 与收集时间不变', () => {
    const next = revision(
      'Recently the resilient city grew.',
      emptyContent({ questions: [question(46, 'Why?', ['Updated A1', 'B1', 'C1', 'D1'])] })
    )
    const plan = planPaperUnitRevisions(db, 'p1', [next])
    expect(plan.relocatedCount).toBe(2)
    expect(plan.pendingCount).toBe(0)

    applyPaperUnitRevisions(db, 'p1', [next], plan)

    const sentence = db
      .prepare('SELECT id, surface, char_start, char_end, collected_at FROM entry_sentence')
      .get() as { id: string; surface: string; char_start: number; char_end: number; collected_at: string }
    expect(sentence).toEqual({
      id: 'es-1',
      surface: 'resilient',
      char_start: 13,
      char_end: 22,
      collected_at: '2026-12-01T00:00:00Z'
    })
    const source = db
      .prepare('SELECT id, char_start, char_end, source_text FROM entry_paper_source')
      .get() as { id: string; char_start: number; char_end: number; source_text: string }
    expect(source.id).toBe('eps-1')
    expect(source.source_text).toBe('Updated A1')
    expect(source.char_start).toBe(8)
    expect(source.char_end).toBe(10)
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
    expect(
      (db.prepare('SELECT manual_override FROM paper_unit WHERE id = ?').get('p1-c1') as {
        manual_override: number
      }).manual_override
    ).toBe(1)
  })

  it('只改一句时，同篇其他已收原句原样保留，同一句里重复出现也不算受影响', () => {
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-2', 'to', 'to', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    ).run()
    const secondText = 'We want to learn to read.'
    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES ('p1-c1', 'P2', 1, ?, 5, 5)`
    ).run(secondText)
    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES ('p1-c1', 'P2', 0, ?, 0, ?, 5)`
    ).run(secondText, secondText.length)
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at
       ) VALUES ('es-2', 'we-2', 'p1-c1', 'P2', 0, 'to', 8, 10, '2026-12-01T00:00:00Z')`
    ).run()

    const next: UnitRevision = {
      unitId: 'p1-c1',
      unitKind: 'careful_reading',
      content: emptyContent({ questions: [question(46, 'Why?', ['A1', 'B1', 'C1', 'D1'])] }),
      paragraphs: [
        { id: 'P1', letter: null, text: 'Recently the resilient city grew.', page: 5 },
        { id: 'P2', letter: null, text: secondText, page: 5 }
      ],
      markManualOverride: true
    }
    const plan = planPaperUnitRevisions(db, 'p1', [next])
    expect(plan.relocations.map((relocation) => relocation.id)).toEqual(['es-1'])

    applyPaperUnitRevisions(db, 'p1', [next], plan)

    const rows = db
      .prepare(
        `SELECT id, surface, paragraph_id, char_start, char_end, collected_at
           FROM entry_sentence ORDER BY id ASC`
      )
      .all() as Array<{
      id: string
      surface: string
      paragraph_id: string
      char_start: number
      char_end: number
      collected_at: string
    }>
    expect(rows).toEqual([
      {
        id: 'es-1',
        surface: 'resilient',
        paragraph_id: 'P1',
        char_start: 13,
        char_end: 22,
        collected_at: '2026-12-01T00:00:00Z'
      },
      {
        id: 'es-2',
        surface: 'to',
        paragraph_id: 'P2',
        char_start: 8,
        char_end: 10,
        collected_at: '2026-12-01T00:00:00Z'
      }
    ])
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
  })

  it('两处同文时两条记录都停进待重新关联，旧文、词形与候选位置保留', () => {
    const next: UnitRevision = {
      unitId: 'p1-c1',
      unitKind: 'careful_reading',
      content: emptyContent({ questions: [question(46, 'Why?', ['A1', 'B1', 'C1', 'D1'])] }),
      paragraphs: [
        { id: 'P2', letter: null, text: 'The resilient city grew.', page: 5 },
        { id: 'P3', letter: null, text: 'The resilient city grew.', page: 5 }
      ],
      markManualOverride: true
    }
    const plan = planPaperUnitRevisions(db, 'p1', [next])
    expect(plan.pendingCount).toBe(1)

    applyPaperUnitRevisions(db, 'p1', [next], plan)
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_sentence').get()).toEqual({ n: 0 })
    const pending = db
      .prepare('SELECT * FROM entry_source_pending WHERE id = ?')
      .get('es-1') as {
      source_text: string
      surface: string
      reason: string
      candidates_json: string
    }
    expect(pending.source_text).toBe('The resilient city grew.')
    expect(pending.surface).toBe('resilient')
    expect(pending.reason).toBe('ambiguous')
    expect(JSON.parse(pending.candidates_json).length).toBe(2)
  })

  it('题目换归属单元时卷面出处跟着换单元，不新增收集', () => {
    db.prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, part_label, label, status, ordinal, article_id,
         page_start, page_end, region_json, content_json
       ) VALUES ('p1-c2', 'p1', 'careful_reading', 'Part III', '仔细阅读 Passage Two',
                 'reliable', 1, NULL, 6, 6, ?, ?)`
    ).run(JSON.stringify(REGION), JSON.stringify(emptyContent()))

    const empty = emptyContent()
    const moved = emptyContent({ questions: [question(46, 'Why?', ['A1', 'B1', 'C1', 'D1'])] })
    const plan = planPaperUnitRevisions(db, 'p1', [
      {
        unitId: 'p1-c1',
        unitKind: 'careful_reading',
        content: empty,
        paragraphs: [{ id: 'P1', letter: null, text: 'The resilient city grew.', page: 5 }],
        markManualOverride: false
      },
      {
        unitId: 'p1-c2',
        unitKind: 'careful_reading',
        content: moved,
        paragraphs: null,
        markManualOverride: false
      }
    ])
    expect(plan.relocatedCount).toBe(1)
    applyPaperUnitRevisions(db, 'p1', [], plan)
    const source = db
      .prepare('SELECT unit_id, id FROM entry_paper_source WHERE id = ?')
      .get('eps-1') as { unit_id: string; id: string }
    expect(source).toEqual({ unit_id: 'p1-c2', id: 'eps-1' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_paper_source').get()).toEqual({ n: 1 })
  })

  it('写入中途失败时整笔回滚：正文、原句与待重新关联都不留半截', () => {
    const next = revision(
      'The resilience of the city grew.',
      emptyContent({ questions: [question(46, 'Why?', ['A1', 'B1', 'C1', 'D1'])] })
    )
    const plan = planPaperUnitRevisions(db, 'p1', [next])
    expect(plan.pendingCount).toBe(1)

    db.exec(`
      CREATE TRIGGER fail_pending BEFORE INSERT ON entry_source_pending
      BEGIN
        SELECT RAISE(ABORT, '模拟写入失败');
      END;
    `)

    expect(() =>
      db.transaction(() => {
        applyPaperUnitRevisions(db, 'p1', [next], plan)
      })()
    ).toThrow()

    const paragraph = db
      .prepare('SELECT text FROM paragraph WHERE article_id = ? AND id = ?')
      .get('p1-c1', 'P1') as { text: string }
    expect(paragraph.text).toBe('The resilient city grew.')
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_sentence').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
  })
})
