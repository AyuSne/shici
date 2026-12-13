import { randomUUID } from 'node:crypto'
import type {
  ChangeMainFormRequest,
  ChangeMainFormResult,
  MergeEntriesRequest,
  MergeEntriesResult,
  MoveEntrySentenceRequest,
  MoveEntrySentenceResult,
  ReselectEntrySentenceRequest,
  ReselectEntryPaperSourceResult,
  ReselectEntrySentenceResult
} from '../../shared/entries'
import type { AppDatabase } from '../db/database'
import type { Dictionary } from '../dictionary/dictionary'
import { reassignPinsFromEntry } from '../pins/pins'
import { entryExists, hasPinnedNote, refreshLastCollected } from './entry-state'
import { resolveEntryKey } from './key'
import {
  finishOccurrenceRemoval,
  readArticleCollections,
  readEntrySentence,
  readEntrySummary
} from './queries'
import {
  hasPaperSourceTable,
  readPaperSourceRow,
  readPaperUnitContext,
  readUnitPaperCollections,
  resolvePaperTextTarget,
  toEntryPaperOccurrence
} from './paper-sources'
import { readEntrySelection } from './selection'

/**
 * 词条页里会改动归属的动作：换主词形、合并词条、把原句拆到别处、重新圈定。
 * 每次改动都按词条重新算计数与最近收集时间，让左栏与中栏马上对得上。
 */

type StoredSentenceRow = {
  id: string
  entry_id: string
  article_id: string
  paragraph_id: string
  sentence_ordinal: number
  surface: string
  collected_at: string
}

function readStoredSentence(database: AppDatabase, id: string): StoredSentenceRow | undefined {
  return database
    .prepare(
      `SELECT id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, collected_at
         FROM entry_sentence WHERE id = ?`
    )
    .get(id) as StoredSentenceRow | undefined
}

function findEntryIdByKey(database: AppDatabase, key: string): string | null {
  const row = database
    .prepare('SELECT id FROM word_entry WHERE normalized_key = ?')
    .get(key) as { id: string } | undefined
  return row?.id ?? null
}

/**
 * 换主词形后让词条的键跟着主词形走（键空着时），这样之后再收同一个词仍落回这一条，
 * 而不是另建一个重复词条。键已经被别的词条占着就不动，宁可保持原键也不撞唯一约束。
 */
function adoptEntryKey(
  database: AppDatabase,
  entryId: string,
  mainForm: string,
  dictionary?: Dictionary
): void {
  const stored = database
    .prepare('SELECT normalized_key FROM word_entry WHERE id = ?')
    .get(entryId) as { normalized_key: string } | undefined
  if (!stored) return
  const key = resolveEntryKey(database, mainForm, dictionary)
  if (key === stored.normalized_key) return
  const owner = findEntryIdByKey(database, key)
  if (owner !== null && owner !== entryId) return
  database.prepare('UPDATE word_entry SET normalized_key = ? WHERE id = ?').run(key, entryId)
}

/** 已收集到的词形。换主词形只能从这些里面挑。 */
function collectedSurfaces(database: AppDatabase, entryIds: readonly string[]): string[] {
  const placeholders = entryIds.map(() => '?').join(', ')
  const paperUnion = hasPaperSourceTable(database)
    ? `UNION ALL
       SELECT surface, entry_id FROM entry_paper_source WHERE entry_id IN (${placeholders})`
    : ''
  const rows = database
    .prepare(
      `SELECT DISTINCT surface FROM (
         SELECT surface, entry_id FROM entry_sentence WHERE entry_id IN (${placeholders})
         ${paperUnion}
       )`
    )
    .all(...entryIds, ...(hasPaperSourceTable(database) ? entryIds : [])) as { surface: string }[]
  return rows.map((row) => row.surface)
}

/** 换主词形：只能从已收集的词形里选，词条键不变。 */
export function changeEntryMainForm(
  database: AppDatabase,
  request: ChangeMainFormRequest,
  options: { dictionary?: Dictionary } = {}
): ChangeMainFormResult {
  if (!entryExists(database, request.entryId)) {
    return { status: 'missing' }
  }
  const surfaces = collectedSurfaces(database, [request.entryId])
  if (!surfaces.includes(request.mainForm)) {
    return { status: 'rejected', reason: 'unknown-form' }
  }

  database
    .prepare('UPDATE word_entry SET main_form = ? WHERE id = ?')
    .run(request.mainForm, request.entryId)
  adoptEntryKey(database, request.entryId, request.mainForm, options.dictionary)

  const entry = readEntrySummary(database, request.entryId)
  return entry ? { status: 'changed', entry } : { status: 'missing' }
}

type MergeCounts = {
  movedSentences: number
  repeatedSentences: number
  movedPaperSources: number
  repeatedPaperSources: number
  movedNotes: number
}

/**
 * 合并词条：源词条的原句与学习内容迁到目标，源词条消失。
 * 同篇同句两边都收过时并成一条；目标已有置顶内容时，迁过来的置顶改为不置顶。
 */
export function mergeEntries(
  database: AppDatabase,
  request: MergeEntriesRequest
): MergeEntriesResult {
  const source = readEntrySummary(database, request.sourceEntryId)
  const target = readEntrySummary(database, request.targetEntryId)
  if (!source || !target) {
    return { status: 'missing' }
  }
  if (source.id === target.id) {
    return { status: 'rejected', reason: 'same-entry' }
  }

  const mainForm = request.mainForm ?? target.mainForm
  if (!collectedSurfaces(database, [source.id, target.id]).includes(mainForm)) {
    return { status: 'rejected', reason: 'main-form' }
  }

  const counts = database.transaction((): MergeCounts => {
    const sentences = database
      .prepare(
        `SELECT id, article_id, paragraph_id, sentence_ordinal
           FROM entry_sentence WHERE entry_id = ?`
      )
      .all(source.id) as {
      id: string
      article_id: string
      paragraph_id: string
      sentence_ordinal: number
    }[]

    let movedSentences = 0
    let repeatedSentences = 0
    for (const sentence of sentences) {
      const duplicate = database
        .prepare(
          `SELECT 1 FROM entry_sentence
            WHERE entry_id = ? AND article_id = ? AND paragraph_id = ? AND sentence_ordinal = ?`
        )
        .get(target.id, sentence.article_id, sentence.paragraph_id, sentence.sentence_ordinal)
      if (duplicate !== undefined) {
        database.prepare('DELETE FROM entry_sentence WHERE id = ?').run(sentence.id)
        repeatedSentences += 1
      } else {
        database
          .prepare('UPDATE entry_sentence SET entry_id = ? WHERE id = ?')
          .run(target.id, sentence.id)
        movedSentences += 1
      }
    }

    // 卷面出处随词条一起合并；同一处目标两边都收过时并成一条。
    let movedPaperSources = 0
    let repeatedPaperSources = 0
    const paperSources = database
      .prepare('SELECT id, source_key FROM entry_paper_source WHERE entry_id = ?')
      .all(source.id) as { id: string; source_key: string }[]
    for (const paper of paperSources) {
      const duplicate = database
        .prepare('SELECT 1 FROM entry_paper_source WHERE entry_id = ? AND source_key = ?')
        .get(target.id, paper.source_key)
      if (duplicate !== undefined) {
        database.prepare('DELETE FROM entry_paper_source WHERE id = ?').run(paper.id)
        repeatedPaperSources += 1
      } else {
        database
          .prepare('UPDATE entry_paper_source SET entry_id = ? WHERE id = ?')
          .run(target.id, paper.id)
        movedPaperSources += 1
      }
    }

    const notes = database
      .prepare('SELECT id, pinned FROM learning_note WHERE entry_id = ?')
      .all(source.id) as { id: string; pinned: number }[]
    let pinnedTaken = hasPinnedNote(database, target.id)
    for (const note of notes) {
      const pinned = note.pinned === 1 && !pinnedTaken ? 1 : 0
      if (pinned === 1) {
        pinnedTaken = true
      }
      database
        .prepare('UPDATE learning_note SET entry_id = ?, pinned = ? WHERE id = ?')
        .run(target.id, pinned, note.id)
    }

    database
      .prepare(
        `UPDATE word_entry
            SET main_form = ?, last_collected_at = MAX(last_collected_at, ?)
          WHERE id = ?`
      )
      .run(mainForm, source.lastCollectedAt, target.id)
    // 钉在这个词条上的学习内容跟着合并过去，落点不能留在一个马上要删的 id 上。
    reassignPinsFromEntry(database, source.id, target.id)
    database.prepare('DELETE FROM word_entry WHERE id = ?').run(source.id)
    // 源词条删掉之后，主词形对应的键才可能空出来。
    adoptEntryKey(database, target.id, mainForm)

    return {
      movedSentences,
      repeatedSentences,
      movedPaperSources,
      repeatedPaperSources,
      movedNotes: notes.length
    }
  })()

  const entry = readEntrySummary(database, target.id)
  return entry ? { status: 'merged', entry, ...counts } : { status: 'missing' }
}

/**
 * 把一条原句拆到另一个已有词条，或按它的词形新建一个词条。
 * 拆走源词条的最后一条原句时，源词条与它的学习内容一起删掉（界面先提示）。
 */
export function moveEntrySentence(
  database: AppDatabase,
  request: MoveEntrySentenceRequest,
  options: { now?: string; dictionary?: Dictionary } = {}
): MoveEntrySentenceResult {
  const stored = readStoredSentence(database, request.entrySentenceId)
  if (!stored) {
    return { status: 'missing' }
  }

  let targetId: string | null
  if (request.target.kind === 'entry') {
    targetId = entryExists(database, request.target.entryId)
      ? request.target.entryId
      : null
  } else {
    const key = resolveEntryKey(database, stored.surface, options.dictionary)
    targetId = findEntryIdByKey(database, key)
  }
  if (targetId === null && request.target.kind === 'entry') {
    return { status: 'missing' }
  }
  if (targetId === stored.entry_id) {
    return { status: 'rejected', reason: 'same-entry' }
  }

  if (targetId !== null) {
    const duplicate = database
      .prepare(
        `SELECT 1 FROM entry_sentence
          WHERE entry_id = ? AND article_id = ? AND paragraph_id = ? AND sentence_ordinal = ?`
      )
      .get(targetId, stored.article_id, stored.paragraph_id, stored.sentence_ordinal)
    if (duplicate !== undefined) {
      return { status: 'rejected', reason: 'duplicate' }
    }
  }

  const now = options.now ?? new Date().toISOString()
  const resolvedTarget = database.transaction((): string => {
    let receiving = targetId
    if (receiving === null) {
      receiving = randomUUID()
      database
        .prepare(
          `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          receiving,
          stored.surface,
          resolveEntryKey(database, stored.surface, options.dictionary),
          now,
          stored.collected_at
        )
    }

    database
      .prepare('UPDATE entry_sentence SET entry_id = ? WHERE id = ?')
      .run(receiving, stored.id)
    refreshLastCollected(database, receiving)
    refreshLastCollected(database, stored.entry_id)

    finishOccurrenceRemoval(database, stored.entry_id)
    return receiving
  })()

  const to = readEntrySummary(database, resolvedTarget)
  if (!to) {
    return { status: 'missing' }
  }
  return {
    status: 'moved',
    from: readEntrySummary(database, stored.entry_id),
    to
  }
}

/** 重新圈定：只在原句所在的那一句里换范围，原句文字与原文逐字一致。 */
export function reselectEntrySentence(
  database: AppDatabase,
  request: ReselectEntrySentenceRequest,
  options: { dictionary?: Dictionary } = {}
): ReselectEntrySentenceResult {
  const stored = readStoredSentence(database, request.entrySentenceId)
  if (!stored) {
    return { status: 'missing' }
  }

  const paragraph = database
    .prepare('SELECT text FROM paragraph WHERE article_id = ? AND id = ?')
    .get(stored.article_id, stored.paragraph_id) as { text: string } | undefined
  const sentence = database
    .prepare(
      `SELECT char_start, char_end FROM sentence
        WHERE article_id = ? AND paragraph_id = ? AND ordinal = ?`
    )
    .get(stored.article_id, stored.paragraph_id, stored.sentence_ordinal) as
    | { char_start: number; char_end: number }
    | undefined
  if (!paragraph || !sentence) {
    return { status: 'missing' }
  }

  const read = readEntrySelection(paragraph.text, sentence, request.start, request.end)
  if (read.status === 'rejected') {
    return read
  }
  const { surface, start, end } = read

  database
    .prepare('UPDATE entry_sentence SET surface = ?, char_start = ?, char_end = ? WHERE id = ?')
    .run(surface, start, end, request.entrySentenceId)

  // 主词形必须是已收集的词形；换掉范围后原来那个不在里面了，就跟着这次圈定的词走。
  const storedEntry = database
    .prepare('SELECT main_form FROM word_entry WHERE id = ?')
    .get(stored.entry_id) as { main_form: string } | undefined
  if (storedEntry && !collectedSurfaces(database, [stored.entry_id]).includes(storedEntry.main_form)) {
    database
      .prepare('UPDATE word_entry SET main_form = ? WHERE id = ?')
      .run(surface, stored.entry_id)
    adoptEntryKey(database, stored.entry_id, surface, options.dictionary)
  }

  const entry = readEntrySummary(database, stored.entry_id)
  const updated = readEntrySentence(database, request.entrySentenceId)
  if (!entry || !updated) {
    return { status: 'missing' }
  }
  return {
    status: 'resaved',
    entry,
    sentence: updated,
    articleId: stored.article_id,
    marks: readArticleCollections(database, stored.article_id)
  }
}

/**
 * 重新圈定一条卷面出处：只在同一段题干、选项、词库项、说明或段落里换范围。
 * 目标已经不在这一版卷面里时明确拒绝，保留旧出处等人工处理，不把范围改挂到别处。
 */
export function reselectEntryPaperSource(
  database: AppDatabase,
  request: { entryPaperSourceId: string; start: number; end: number },
  options: { dictionary?: Dictionary } = {}
): ReselectEntryPaperSourceResult {
  const stored = readPaperSourceRow(database, request.entryPaperSourceId)
  if (!stored) {
    return { status: 'missing' }
  }
  const context = readPaperUnitContext(database, stored.paper_id, stored.unit_id)
  const resolved = resolvePaperTextTarget(
    context?.content ?? null,
    stored.target_kind,
    stored.target_id
  )
  if (!resolved) {
    return { status: 'missing' }
  }

  const read = readEntrySelection(
    resolved.text,
    { char_start: 0, char_end: resolved.text.length },
    request.start,
    request.end
  )
  if (read.status === 'rejected') {
    return read
  }
  const { surface, start, end } = read

  database
    .prepare(
      `UPDATE entry_paper_source
          SET surface = ?, char_start = ?, char_end = ?, source_text = ?,
              source_label = ?, source_page = ?
        WHERE id = ?`
    )
    .run(surface, start, end, resolved.text, resolved.label, resolved.page, stored.id)

  const storedEntry = database
    .prepare('SELECT main_form FROM word_entry WHERE id = ?')
    .get(stored.entry_id) as { main_form: string } | undefined
  if (storedEntry && !collectedSurfaces(database, [stored.entry_id]).includes(storedEntry.main_form)) {
    database
      .prepare('UPDATE word_entry SET main_form = ? WHERE id = ?')
      .run(surface, stored.entry_id)
    adoptEntryKey(database, stored.entry_id, surface, options.dictionary)
  }

  const entry = readEntrySummary(database, stored.entry_id)
  const updated = readPaperSourceRow(database, stored.id)
  if (!entry || !updated) {
    return { status: 'missing' }
  }
  return {
    status: 'resaved',
    entry,
    paper: toEntryPaperOccurrence(database, updated, { context }),
    paperId: stored.paper_id,
    unitId: stored.unit_id,
    paperMarks: readUnitPaperCollections(database, stored.paper_id, stored.unit_id)
  }
}
