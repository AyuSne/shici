import type {
  DismissRelinkResult,
  EntryRelinkCandidate,
  EntryRelinkPending,
  EntryRelinkReason,
  PaperTextKind,
  RelinkEntryRequest,
  RelinkEntryResult
} from '../../shared/entries'
import type { AppDatabase } from '../db/database'
import { refreshLastCollected } from './entry-state'
import {
  paperSourceKey,
  readExistingPaperSource,
  readPaperUnitContext,
  resolvePaperTextTarget
} from './paper-sources'
import { readEntrySummary } from './queries'

/**
 * 待重新关联的旧出处：换版或校对接不上时，旧文、词形、范围、旧版出处与学习关系都留在这里。
 * 未解决期间它不算正式收集；重新关联按原来的 id 写回，因此不会多计一处。
 */

export type PendingRow = {
  id: string
  entry_id: string
  kind: 'sentence' | 'paper'
  surface: string
  char_start: number
  char_end: number
  source_text: string
  source_label: string
  source_page: number | null
  collected_at: string
  reason: EntryRelinkReason
  message: string
  candidates_json: string
  source_pdf: string
  source_sha256: string
  source_version: number | null
  paper_id: string | null
  unit_id: string | null
  article_id: string | null
  paragraph_id: string | null
  sentence_ordinal: number | null
  target_kind: PaperTextKind | null
  target_id: string | null
  source_key: string | null
  created_at: string
}

export type PendingInsert = {
  id: string
  entryId: string
  kind: 'sentence' | 'paper'
  surface: string
  start: number
  end: number
  text: string
  label: string
  page: number | null
  collectedAt: string
  reason: EntryRelinkReason
  message: string
  candidates: readonly EntryRelinkCandidate[]
  sourcePdf: string
  sourceSha256: string
  sourceVersion: number | null
  paperId: string | null
  unitId: string | null
  articleId: string | null
  paragraphId: string | null
  sentenceOrdinal: number | null
  targetKind: PaperTextKind | null
  targetId: string | null
  sourceKey: string | null
}

export function insertPendingRow(
  database: AppDatabase,
  row: PendingInsert,
  now: string
): void {
  database
    .prepare(
      `INSERT OR REPLACE INTO entry_source_pending (
         id, entry_id, kind, surface, char_start, char_end, source_text, source_label,
         source_page, collected_at, reason, message, candidates_json, source_pdf,
         source_sha256, source_version, paper_id, unit_id, article_id, paragraph_id,
         sentence_ordinal, target_kind, target_id, source_key, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.entryId,
      row.kind,
      row.surface,
      row.start,
      row.end,
      row.text,
      row.label,
      row.page,
      row.collectedAt,
      row.reason,
      row.message,
      JSON.stringify(row.candidates),
      row.sourcePdf,
      row.sourceSha256,
      row.sourceVersion,
      row.paperId,
      row.unitId,
      row.articleId,
      row.paragraphId,
      row.sentenceOrdinal,
      row.targetKind,
      row.targetId,
      row.sourceKey,
      now
    )
}

function parseCandidates(raw: string): EntryRelinkCandidate[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as EntryRelinkCandidate[]) : []
  } catch {
    return []
  }
}

function toPending(row: PendingRow): EntryRelinkPending {
  // 正文原句的旧区间是段内坐标；展示时按「词形在旧句里的位置」标出来。
  const surfaceOffset =
    row.kind === 'sentence'
      ? row.source_text.indexOf(row.surface)
      : row.char_start
  const start = surfaceOffset
  const end = surfaceOffset < 0 ? surfaceOffset : surfaceOffset + row.surface.length
  return {
    id: row.id,
    entryId: row.entry_id,
    kind: row.kind,
    surface: row.surface,
    text: row.source_text,
    sourceLabel: row.source_label,
    page: row.source_page,
    start,
    end,
    surfaceOffset,
    collectedAt: row.collected_at,
    reason: row.reason,
    message: row.message,
    candidates: parseCandidates(row.candidates_json),
    sourcePdf: row.source_pdf,
    sourceSha256: row.source_sha256,
    sourceVersion: row.source_version,
    paperId: row.paper_id,
    unitId: row.unit_id,
    articleId: row.article_id,
    createdAt: row.created_at
  }
}

export function readEntryPending(
  database: AppDatabase,
  entryId: string
): EntryRelinkPending[] {
  const rows = database
    .prepare(
      `SELECT * FROM entry_source_pending WHERE entry_id = ?
        ORDER BY created_at DESC, id DESC`
    )
    .all(entryId) as PendingRow[]
  return rows.map(toPending)
}

export function readPendingRow(database: AppDatabase, id: string): PendingRow | undefined {
  return database.prepare('SELECT * FROM entry_source_pending WHERE id = ?').get(id) as
    | PendingRow
    | undefined
}

function inRange(text: string, start: number, end: number): boolean {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= text.length
  )
}

type SentenceRow = { text: string; char_start: number; char_end: number }

function relinkSentence(
  database: AppDatabase,
  row: PendingRow,
  candidate: EntryRelinkCandidate,
  range: { start: number; end: number }
): RelinkEntryResult {
  const articleId = candidate.articleId ?? row.article_id
  const paragraphId = candidate.paragraphId ?? row.paragraph_id
  const sentenceOrdinal = candidate.sentenceOrdinal ?? row.sentence_ordinal
  if (articleId === null || paragraphId === null || sentenceOrdinal === null) {
    return { status: 'rejected', reason: 'candidate' }
  }

  const sentence = database
    .prepare(
      `SELECT text, char_start, char_end FROM sentence
        WHERE article_id = ? AND paragraph_id = ? AND ordinal = ?`
    )
    .get(articleId, paragraphId, sentenceOrdinal) as SentenceRow | undefined
  if (!sentence) return { status: 'rejected', reason: 'candidate' }
  // 预览之后正文又变过：候选已经对不上，宁可拒绝也不写错位置。
  if (sentence.text !== candidate.text) return { status: 'rejected', reason: 'candidate' }
  if (!inRange(candidate.text, range.start, range.end)) {
    return { status: 'rejected', reason: 'range' }
  }

  const surface = candidate.text.slice(range.start, range.end)
  if (surface.trim() === '') return { status: 'rejected', reason: 'range' }

  const occupied = database
    .prepare(
      `SELECT id FROM entry_sentence
        WHERE entry_id = ? AND article_id = ? AND paragraph_id = ? AND sentence_ordinal = ?`
    )
    .get(row.entry_id, articleId, paragraphId, sentenceOrdinal) as { id: string } | undefined

  database.transaction(() => {
    if (occupied) {
      // 同一句里已经又收过同一个词：并成一条，不再新增。
      database.prepare('DELETE FROM entry_source_pending WHERE id = ?').run(row.id)
    } else {
      database
        .prepare(
          `INSERT INTO entry_sentence (
             id, entry_id, article_id, paragraph_id, sentence_ordinal,
             surface, char_start, char_end, collected_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.entry_id,
          articleId,
          paragraphId,
          sentenceOrdinal,
          surface,
          sentence.char_start + range.start,
          sentence.char_start + range.end,
          row.collected_at
        )
      database.prepare('DELETE FROM entry_source_pending WHERE id = ?').run(row.id)
    }
    refreshLastCollected(database, row.entry_id)
  })()

  const entry = readEntrySummary(database, row.entry_id)
  if (!entry) return { status: 'missing' }
  return {
    status: 'relinked',
    entry,
    kind: 'sentence',
    articleId,
    paperId: row.paper_id,
    unitId: row.unit_id
  }
}

function relinkPaper(
  database: AppDatabase,
  row: PendingRow,
  candidate: EntryRelinkCandidate,
  range: { start: number; end: number }
): RelinkEntryResult {
  const paperId = candidate.paperId ?? row.paper_id
  const unitId = candidate.unitId ?? row.unit_id
  const targetKind = candidate.targetKind ?? row.target_kind
  const targetId = candidate.targetId ?? row.target_id
  if (
    paperId === null ||
    unitId === null ||
    targetKind === null ||
    targetId === null
  ) {
    return { status: 'rejected', reason: 'candidate' }
  }

  const context = readPaperUnitContext(database, paperId, unitId)
  const resolved = resolvePaperTextTarget(context?.content ?? null, targetKind, targetId)
  if (!resolved || resolved.text !== candidate.text) {
    // 卷面在预览之后又变过：候选已经过时。
    return { status: 'rejected', reason: 'candidate' }
  }
  if (!inRange(candidate.text, range.start, range.end)) {
    return { status: 'rejected', reason: 'range' }
  }
  const surface = candidate.text.slice(range.start, range.end)
  if (surface.trim() === '') return { status: 'rejected', reason: 'range' }

  const sourceKey = paperSourceKey(targetKind, targetId)
  const occupied = readExistingPaperSource(database, row.entry_id, sourceKey)

  database.transaction(() => {
    if (occupied) {
      database.prepare('DELETE FROM entry_source_pending WHERE id = ?').run(row.id)
    } else {
      database
        .prepare(
          `INSERT INTO entry_paper_source (
             id, entry_id, paper_id, unit_id, target_kind, target_id, source_key,
             surface, char_start, char_end, source_text, source_label, source_page, collected_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.entry_id,
          paperId,
          unitId,
          targetKind,
          targetId,
          sourceKey,
          surface,
          range.start,
          range.end,
          resolved.text,
          resolved.label,
          resolved.page,
          row.collected_at
        )
      database.prepare('DELETE FROM entry_source_pending WHERE id = ?').run(row.id)
    }
    refreshLastCollected(database, row.entry_id)
  })()

  const entry = readEntrySummary(database, row.entry_id)
  if (!entry) return { status: 'missing' }
  return {
    status: 'relinked',
    entry,
    kind: 'paper',
    articleId: row.article_id,
    paperId,
    unitId
  }
}

/** 手动把一处待重新关联的记录接回候选位置；只迁这一条，不新增收集。 */
export function relinkEntry(
  database: AppDatabase,
  request: RelinkEntryRequest
): RelinkEntryResult {
  const row = readPendingRow(database, request.pendingId)
  if (!row) return { status: 'missing' }
  if (!readEntrySummary(database, row.entry_id)) {
    return { status: 'rejected', reason: 'entry' }
  }
  const candidates = parseCandidates(row.candidates_json)
  const candidate = candidates.find((item) => item.id === request.candidateId)
  if (!candidate) return { status: 'rejected', reason: 'candidate' }

  const range = {
    start: request.start ?? candidate.start,
    end: request.end ?? candidate.end
  }
  if (row.kind === 'sentence') {
    return relinkSentence(database, row, candidate, range)
  }
  return relinkPaper(database, row, candidate, range)
}

/** 取消一处待重新关联：只丢这条旧出处快照，词条与学习内容不动。 */
export function dismissPending(
  database: AppDatabase,
  pendingId: string
): DismissRelinkResult {
  const row = readPendingRow(database, pendingId)
  if (!row) return { status: 'missing' }
  database.transaction(() => {
    database.prepare('DELETE FROM entry_source_pending WHERE id = ?').run(pendingId)
    refreshLastCollected(database, row.entry_id)
  })()
  return { status: 'dismissed' }
}
