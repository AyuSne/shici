import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EntryRelinkCandidate } from '../../shared/entries'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import {
  dismissPending,
  insertPendingRow,
  readEntryPending,
  relinkEntry,
  type PendingInsert
} from './pending'

describe('待重新关联：旧快照保留与手动接回', () => {
  let dir: string
  let db: AppDatabase

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shici-pending-'))
    db = openDatabase(join(dir, 'test.db'))
    migrate(db)

    db.prepare(
      `INSERT INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256, ordinal
       ) VALUES ('a1', 'Passage One', 'careful_reading', 'exam', '仔细阅读 Passage One',
                 '2026-06', '2026年6月', '第1套', 2026, 6, 1, 10,
                 'The resilient city grew.', 'cet6.pdf', 'sha-old', 0)`
    ).run()
    db.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES ('a1', 'p1', 0, 'The resilient city grew.', 5, 5)`
    ).run()
    db.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES ('a1', 'p1', 0, 'The resilient city grew.', 0, 24, 5)`
    ).run()
    db.prepare(
      `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
       VALUES ('we-1', 'resilient', 'resilient', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    ).run()
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  function sentenceCandidate(overrides: Partial<EntryRelinkCandidate> = {}): EntryRelinkCandidate {
    return {
      id: 'sentence|p1|0|4|13',
      label: '第 1 段第 1 句',
      text: 'The resilient city grew.',
      start: 4,
      end: 13,
      page: 5,
      note: '文字相近，需人工确认',
      articleId: 'a1',
      paragraphId: 'p1',
      sentenceOrdinal: 0,
      paperId: null,
      unitId: null,
      targetKind: null,
      targetId: null,
      ...overrides
    }
  }

  function pending(overrides: Partial<PendingInsert> = {}): PendingInsert {
    return {
      id: 'es-pending',
      entryId: 'we-1',
      kind: 'sentence',
      surface: 'resilient',
      start: 4,
      end: 13,
      text: 'The resilient city grew.',
      label: 'Passage One · 第 1 段第 1 句',
      page: 5,
      collectedAt: '2026-12-01T00:00:00Z',
      reason: 'changed',
      message: '所选词已改变',
      candidates: [sentenceCandidate()],
      sourcePdf: 'cet6.pdf',
      sourceSha256: 'sha-old',
      sourceVersion: 1,
      paperId: null,
      unitId: null,
      articleId: 'a1',
      paragraphId: 'p1',
      sentenceOrdinal: 0,
      targetKind: null,
      targetId: null,
      sourceKey: null,
      ...overrides
    }
  }

  it('读回待重新关联时保留旧文、词形、范围、旧版出处与候选位置', () => {
    insertPendingRow(db, pending(), '2026-12-13T00:00:00Z')
    const list = readEntryPending(db, 'we-1')
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      id: 'es-pending',
      surface: 'resilient',
      text: 'The resilient city grew.',
      start: 4,
      end: 13,
      surfaceOffset: 4,
      sourcePdf: 'cet6.pdf',
      sourceSha256: 'sha-old',
      reason: 'changed'
    })
    expect(list[0]!.candidates).toHaveLength(1)
    expect(list[0]!.candidates[0]!.paragraphId).toBe('p1')
  })

  it('手动接回按原 id 与收集时间写回，不算新增一处收集', () => {
    db.prepare(
      `UPDATE paragraph SET text = 'Recently the resilient city grew.' WHERE article_id = 'a1' AND id = 'p1'`
    ).run()
    db.prepare(
      `UPDATE sentence SET text = 'Recently the resilient city grew.', char_start = 0, char_end = 33
        WHERE article_id = 'a1' AND paragraph_id = 'p1' AND ordinal = 0`
    ).run()
    insertPendingRow(
      db,
      pending({
        candidates: [
          sentenceCandidate({
            text: 'Recently the resilient city grew.',
            start: 13,
            end: 22
          })
        ]
      }),
      '2026-12-13T00:00:00Z'
    )

    const result = relinkEntry(db, {
      pendingId: 'es-pending',
      candidateId: 'sentence|p1|0|4|13',
      start: 13,
      end: 22
    })
    expect(result.status).toBe('relinked')
    if (result.status !== 'relinked') return
    expect(result.kind).toBe('sentence')
    expect(result.entry.pendingCount).toBe(0)
    expect(result.entry.sentenceCount).toBe(1)

    const rows = db
      .prepare('SELECT id, surface, char_start, char_end, collected_at FROM entry_sentence')
      .all() as Array<{
      id: string
      surface: string
      char_start: number
      char_end: number
      collected_at: string
    }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id).toBe('es-pending')
    expect(rows[0]!.surface).toBe('resilient')
    expect(rows[0]!.char_start).toBe(13)
    expect(rows[0]!.char_end).toBe(22)
    expect(rows[0]!.collected_at).toBe('2026-12-01T00:00:00Z')
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
  })

  it('预览之后正文又变过时拒绝按旧候选手动接回，保留了待重新关联', () => {
    insertPendingRow(db, pending(), '2026-12-13T00:00:00Z')
    db.prepare(
      `UPDATE sentence SET text = 'A completely different sentence.', char_end = 31
        WHERE article_id = 'a1' AND paragraph_id = 'p1' AND ordinal = 0`
    ).run()
    const result = relinkEntry(db, {
      pendingId: 'es-pending',
      candidateId: 'sentence|p1|0|4|13'
    })
    expect(result.status).toBe('rejected')
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 1 })
  })

  it('同一句里已经有同一词条的收集时并成一条，不重复计数', () => {
    insertPendingRow(db, pending(), '2026-12-13T00:00:00Z')
    db.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal,
         surface, char_start, char_end, collected_at
       ) VALUES ('es-live', 'we-1', 'a1', 'p1', 0, 'city', 17, 21, '2026-12-02T00:00:00Z')`
    ).run()
    const result = relinkEntry(db, {
      pendingId: 'es-pending',
      candidateId: 'sentence|p1|0|4|13'
    })
    expect(result.status).toBe('relinked')
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_sentence').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
  })

  it('取消只丢旧出处快照，词条与学习内容都还在', () => {
    insertPendingRow(db, pending(), '2026-12-13T00:00:00Z')
    db.prepare(
      `INSERT INTO learning_note (id, entry_id, body, pinned, source_kind, created_at, updated_at)
       VALUES ('ln-1', 'we-1', '有韧性的', 1, 'manual', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    ).run()
    expect(dismissPending(db, 'es-pending')).toEqual({ status: 'dismissed' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry_source_pending').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM word_entry').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM learning_note').get()).toEqual({ n: 1 })
  })
})
