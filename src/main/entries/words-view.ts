import type { EntrySummary, PaperTextKind } from '../../shared/entries'
import type { PaperUnitContent, PaperUnitKind, PaperUnitStatus } from '../../shared/paper'
import type {
  WordsCounts,
  WordsOccurrence,
  WordsOccurrenceGroup,
  WordsUnitGroup,
  WordsView
} from '../../shared/words'
import type { AppDatabase } from '../db/database'
import { paragraphLetter } from '../corpus/letter'
import { readArticleDetail } from '../library/queries'
import { readEntrySummary } from './queries'
import { resolvePaperTextTarget } from './paper-sources'

/**
 * 集中整理的读模型：从整卷或单篇进入同一份视图。
 *
 * 顺序按真实卷面：先章节（单元序号），再组内「考试说明 → 写作给定句 → 题组说明 →
 * 正文段落 → 题干与选项 → 词库」。正文原句仍按段序、句序与段内位置；卷面文字按
 * 目标在单元里的真实顺序，目标在这一版卷面已对不上时排到组末并标记失效。
 *
 * 这里只读：不写完成时间、不记最近打开、不改阅读位置、不写学习内容。已整理状态
 * 是「收集之后写过学习内容」——旧内容不会让新语境自动显示成已整理。
 */

type PaperUnitRow = {
  id: string
  ordinal: number
  unit_kind: string
  part_label: string | null
  label: string
  status: string | null
  article_id: string | null
  content_json: string | null
}

type PaperRow = {
  id: string
  title: string
  exam_label: string
  session_label: string
  set_label: string
  source_pdf: string | null
  source_sha256: string | null
  source_path: string | null
  page_count: number | null
}

type SentenceOccurrenceRow = {
  id: string
  entry_id: string
  surface: string
  char_start: number
  char_end: number
  collected_at: string
  article_id: string
  paragraph_id: string
  sentence_ordinal: number
  sentence_text: string
  sentence_char_start: number
  sentence_page: number | null
  article_kind: string
  article_title: string
  paragraph_ordinal: number
}

type PaperSourceOccurrenceRow = {
  id: string
  entry_id: string
  paper_id: string
  unit_id: string
  target_kind: PaperTextKind
  target_id: string
  surface: string
  char_start: number
  char_end: number
  source_text: string
  source_label: string
  source_page: number | null
  collected_at: string
}

/** 排序用的中间形状：先按卷面上真实的段 / 题 / 词库分组，再按组内位置。 */
type SortableOccurrence = {
  occurrence: WordsOccurrence
  /** 0 说明、1 给定句、2 题组说明、3 正文、4 题干选项、5 词库、9 失效目标。 */
  group: number
  /** 组内序号：段序、题序或词库项序。 */
  order: number
  /** 同一组内再按句序 / 选项字母 / 字区间细分。 */
  start: number
}

/** 组内排序的层级：说明 → 给定句 → 题组说明 → 正文 → 题干选项 → 词库；失效目标垫底。 */
const SORT_GROUP = {
  directions: 0,
  givenSentence: 1,
  groupPrompt: 2,
  body: 3,
  questions: 4,
  wordBank: 5,
  missing: 9
} as const

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function readPaperRow(database: AppDatabase, paperId: string): PaperRow | undefined {
  return database
    .prepare(
      `SELECT id, title, exam_label, session_label, set_label,
              source_pdf, source_sha256, source_path, page_count
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as PaperRow | undefined
}

function readPaperUnits(database: AppDatabase, paperId: string): PaperUnitRow[] {
  return database
    .prepare(
      `SELECT id, ordinal, unit_kind, part_label, label, status, article_id, content_json
         FROM paper_unit
        WHERE paper_id = ?
        ORDER BY ordinal ASC, id ASC`
    )
    .all(paperId) as PaperUnitRow[]
}

/**
 * 一篇独立文章属于哪一卷：优先用请求里明确带来的卷，否则按卷与单元顺序取第一处。
 * 生成文章与不在任何卷里的文章返回 null。
 */
function readArticleUnit(
  database: AppDatabase,
  articleId: string,
  preferredPaperId: string | null
): { paperId: string; unitId: string } | null {
  if (preferredPaperId !== null) {
    const preferred = database
      .prepare(
        `SELECT paper_id, id AS unit_id FROM paper_unit
          WHERE paper_id = ? AND article_id = ?
          ORDER BY ordinal ASC, id ASC LIMIT 1`
      )
      .get(preferredPaperId, articleId) as { paper_id: string; unit_id: string } | undefined
    // 指定了卷就只认这一卷：这一篇不在卷里时，本篇范围为空，不悄悄换到别的卷。
    return preferred === undefined
      ? null
      : { paperId: preferred.paper_id, unitId: preferred.unit_id }
  }
  const row = database
    .prepare(
      `SELECT paper_id, id AS unit_id FROM paper_unit
        WHERE article_id = ?
        ORDER BY paper_id ASC, ordinal ASC, id ASC LIMIT 1`
    )
    .get(articleId) as { paper_id: string; unit_id: string } | undefined
  return row === undefined ? null : { paperId: row.paper_id, unitId: row.unit_id }
}

/** 一篇文章的正文原句；卷内文章带单元身份，单独文章没有单元。 */
function readSentenceOccurrences(
  database: AppDatabase,
  request: { paperId: string | null; articleId: string | null }
): (SentenceOccurrenceRow & { unit_id: string | null })[] {
  if (request.paperId !== null) {
    const rows = database
      .prepare(
        `SELECT es.id, es.entry_id, es.surface, es.char_start, es.char_end, es.collected_at,
                es.article_id, es.paragraph_id, es.sentence_ordinal,
                s.text AS sentence_text, s.char_start AS sentence_char_start,
                s.page AS sentence_page, a.kind AS article_kind, a.title AS article_title,
                p.ordinal AS paragraph_ordinal,
                pu.id AS unit_id, pu.ordinal AS unit_ordinal
           FROM entry_sentence es
           JOIN paper_unit pu ON pu.article_id = es.article_id
           JOIN article a ON a.id = es.article_id
           JOIN paragraph p ON p.article_id = es.article_id AND p.id = es.paragraph_id
           JOIN sentence s
             ON s.article_id = es.article_id
            AND s.paragraph_id = es.paragraph_id
            AND s.ordinal = es.sentence_ordinal
          WHERE pu.paper_id = ?
          ORDER BY pu.ordinal ASC, pu.id ASC, p.ordinal ASC, es.sentence_ordinal ASC,
                   es.char_start ASC, es.id ASC`
      )
      .all(request.paperId) as (SentenceOccurrenceRow & {
      unit_id: string | null
      unit_ordinal: number
    })[]
    // 同一篇被多个单元引用时只留最靠前的那一处，绝不让一条原句算两处。
    const seen = new Set<string>()
    const unique: (SentenceOccurrenceRow & { unit_id: string | null })[] = []
    for (const row of rows) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      unique.push(row)
    }
    return unique
  }

  if (request.articleId === null) return []
  return database
    .prepare(
      `SELECT es.id, es.entry_id, es.surface, es.char_start, es.char_end, es.collected_at,
              es.article_id, es.paragraph_id, es.sentence_ordinal,
              s.text AS sentence_text, s.char_start AS sentence_char_start,
              s.page AS sentence_page, a.kind AS article_kind, a.title AS article_title,
              p.ordinal AS paragraph_ordinal
         FROM entry_sentence es
         JOIN article a ON a.id = es.article_id
         JOIN paragraph p ON p.article_id = es.article_id AND p.id = es.paragraph_id
         JOIN sentence s
           ON s.article_id = es.article_id
          AND s.paragraph_id = es.paragraph_id
          AND s.ordinal = es.sentence_ordinal
        WHERE es.article_id = ?
        ORDER BY p.ordinal ASC, es.sentence_ordinal ASC, es.char_start ASC, es.id ASC`
    )
    .all(request.articleId) as (SentenceOccurrenceRow & { unit_id: string | null })[]
}

function readPaperSourceOccurrences(
  database: AppDatabase,
  paperId: string
): PaperSourceOccurrenceRow[] {
  return database
    .prepare(
      `SELECT id, entry_id, paper_id, unit_id, target_kind, target_id, surface,
              char_start, char_end, source_text, source_label, source_page, collected_at
         FROM entry_paper_source
        WHERE paper_id = ?
        ORDER BY unit_id ASC, collected_at ASC, id ASC`
    )
    .all(paperId) as PaperSourceOccurrenceRow[]
}

/** 每个词条最近一次写下 / 改动学习内容的时间；没有学习内容的词条不在表里。 */
function readLatestNoteTimes(
  database: AppDatabase,
  entryIds: readonly string[]
): Map<string, string> {
  if (entryIds.length === 0) return new Map()
  const placeholders = entryIds.map(() => '?').join(', ')
  const rows = database
    .prepare(
      `SELECT entry_id, MAX(updated_at) AS last_note_at
         FROM learning_note
        WHERE entry_id IN (${placeholders})
        GROUP BY entry_id`
    )
    .all(...entryIds) as { entry_id: string; last_note_at: string }[]
  return new Map(rows.map((row) => [row.entry_id, row.last_note_at]))
}

function sentenceSourceLabel(row: SentenceOccurrenceRow): string {
  const letter = paragraphLetter(
    row.article_kind as 'long_match' | 'careful_reading',
    row.paragraph_id,
    row.paragraph_ordinal
  )
  const paragraph = letter ?? `第 ${row.paragraph_ordinal + 1} 段`
  return `${paragraph} · 第 ${row.sentence_ordinal + 1} 句`
}

function sentenceOccurrence(
  row: SentenceOccurrenceRow & { unit_id: string | null },
  entryId: string,
  organized: boolean
): SortableOccurrence {
  const occurrence: WordsOccurrence = {
    key: `sentence:${row.id}`,
    id: row.id,
    kind: 'sentence',
    entryId,
    surface: row.surface,
    text: row.sentence_text,
    surfaceOffset: row.char_start - row.sentence_char_start,
    sourceLabel: sentenceSourceLabel(row),
    sourceContext: `${row.article_title} · ${sentenceSourceLabel(row)}`,
    page: row.sentence_page,
    organized,
    collectedAt: row.collected_at,
    unitId: row.unit_id ?? '',
    paragraphId: row.paragraph_id,
    paragraphOrdinal: row.paragraph_ordinal + 1,
    paragraphLetter: paragraphLetter(
      row.article_kind as 'long_match' | 'careful_reading',
      row.paragraph_id,
      row.paragraph_ordinal
    ),
    sentenceOrdinal: row.sentence_ordinal,
    targetKind: null,
    targetId: null,
    missing: false
  }
  return {
    occurrence,
    group: SORT_GROUP.body,
    order: row.paragraph_ordinal * 100 + row.sentence_ordinal,
    start: row.char_start
  }
}

/**
 * 卷面目标在单元里的排序位置。说明与给定句在正文之前，正文段落在中间，
 * 题干与选项在正文之后，词库在最后；目标失效时排到组末。
 */
function paperTargetSort(
  kind: PaperTextKind,
  content: PaperUnitContent | null,
  targetId: string
): { group: number; order: number } | null {
  if (kind === 'directions') return { group: SORT_GROUP.directions, order: 0 }
  if (kind === 'given-sentence') return { group: SORT_GROUP.givenSentence, order: 0 }
  if (!content) return null
  if (kind === 'group-prompt') {
    const index = content.questionGroups.findIndex((group) => group.groupId === targetId)
    if (index < 0) return null
    return { group: SORT_GROUP.groupPrompt, order: index }
  }
  if (kind === 'unit-paragraph') {
    const index = content.paragraphs.findIndex((paragraph) => paragraph.id === targetId)
    return index < 0 ? null : { group: SORT_GROUP.body, order: index * 100 }
  }
  if (kind === 'question-stem') {
    const index = content.questions.findIndex((question) => question.itemId === targetId)
    return index < 0 ? null : { group: SORT_GROUP.questions, order: index * 100 }
  }
  if (kind === 'option') {
    const questionIndex = content.questions.findIndex((question) =>
      question.options.some((option) => option.optionId === targetId)
    )
    if (questionIndex < 0) return null
    const question = content.questions[questionIndex]!
    const optionIndex = question.options.findIndex((option) => option.optionId === targetId)
    return {
      group: SORT_GROUP.questions,
      order: questionIndex * 100 + optionIndex + 1
    }
  }
  const wordBankIndex = content.wordBank.findIndex((item) => item.itemId === targetId)
  return wordBankIndex < 0 ? null : { group: SORT_GROUP.wordBank, order: wordBankIndex }
}

function paperOccurrence(
  row: PaperSourceOccurrenceRow,
  content: PaperUnitContent | null,
  entryId: string,
  organized: boolean,
  context: { paperTitle: string; unitLabel: string }
): SortableOccurrence {
  const resolved = resolvePaperTextTarget(content, row.target_kind, row.target_id)
  const stillMatches =
    resolved !== null &&
    resolved.text.length >= row.char_end &&
    resolved.text.slice(row.char_start, row.char_end) === row.surface
  const target = paperTargetSort(row.target_kind, content, row.target_id)
  const occurrence: WordsOccurrence = {
    key: `paper:${row.id}`,
    id: row.id,
    kind: 'paper',
    entryId,
    surface: row.surface,
    // 显示收集那一刻的原文；卷面后来改了也不在库里静默改写。
    text: row.source_text,
    surfaceOffset: row.char_start,
    sourceLabel: resolved?.label ?? row.source_label,
    sourceContext: [context.paperTitle, context.unitLabel, resolved?.label ?? row.source_label]
      .filter((part) => part !== '')
      .join(' · '),
    page: row.source_page ?? resolved?.page ?? null,
    organized,
    collectedAt: row.collected_at,
    unitId: row.unit_id,
    paragraphId: null,
    paragraphOrdinal: null,
    paragraphLetter: null,
    sentenceOrdinal: null,
    targetKind: row.target_kind,
    targetId: row.target_id,
    missing: !stillMatches
  }
  return {
    occurrence,
    group: target?.group ?? SORT_GROUP.missing,
    order: target?.order ?? 0,
    start: row.char_start
  }
}

function compareSortable(left: SortableOccurrence, right: SortableOccurrence): number {
  return (
    left.group - right.group ||
    left.order - right.order ||
    left.start - right.start ||
    left.occurrence.collectedAt.localeCompare(right.occurrence.collectedAt) ||
    left.occurrence.key.localeCompare(right.occurrence.key)
  )
}

function countsOf(occurrences: readonly WordsOccurrence[]): WordsCounts {
  return {
    entryCount: new Set(occurrences.map((occurrence) => occurrence.entryId)).size,
    occurrenceCount: occurrences.length
  }
}

/** 一篇（或一卷里一篇）的分组：正文段落 + 所属单元里的题目与词库。 */
function buildArticleGroups(
  articleId: string,
  unitId: string | null,
  unitOccurrences: readonly WordsOccurrence[]
): WordsOccurrenceGroup[] {
  const sentences = unitOccurrences.filter(
    (occurrence) => occurrence.kind === 'sentence' && occurrence.paragraphId !== null
  )
  const byParagraph = new Map<string, WordsOccurrence[]>()
  for (const occurrence of sentences) {
    const paragraphId = occurrence.paragraphId as string
    const list = byParagraph.get(paragraphId) ?? []
    list.push(occurrence)
    byParagraph.set(paragraphId, list)
  }

  const groups: WordsOccurrenceGroup[] = []
  for (const [paragraphId, list] of byParagraph) {
    const first = list[0]!
    groups.push({
      id: `paragraph:${paragraphId}`,
      kind: 'paragraph',
      label: first.paragraphLetter ?? `第 ${first.paragraphOrdinal ?? 1} 段`,
      paragraphId,
      paragraphOrdinal: first.paragraphOrdinal,
      paragraphLetter: first.paragraphLetter,
      occurrences: [...list].sort(
        (left, right) =>
          (left.sentenceOrdinal ?? 0) - (right.sentenceOrdinal ?? 0) ||
          left.surfaceOffset - right.surfaceOffset ||
          left.key.localeCompare(right.key)
      )
    })
  }
  groups.sort(
    (left, right) =>
      (left.paragraphOrdinal ?? 0) - (right.paragraphOrdinal ?? 0) ||
      left.id.localeCompare(right.id)
  )

  // 卷面文字已经按单元里的真实顺序排好，这里只筛不重排，避免「第 100 题」排到「第 47 题」前。
  const questions = unitOccurrences.filter((occurrence) => occurrence.kind === 'paper')
  if (questions.length > 0) {
    groups.push({
      id: `questions:${unitId ?? articleId}`,
      kind: 'questions',
      label: '本篇题目',
      paragraphId: null,
      paragraphOrdinal: null,
      paragraphLetter: null,
      occurrences: questions
    })
  }
  return groups
}

/**
 * 读完一份集中整理视图。整卷与单篇读的是同一份收集：范围的差别只在筛选与分组。
 * 卷或文章都不存在时返回 null，界面据此退回文章库。
 */
export function readWordsView(
  database: AppDatabase,
  request: { articleId?: string | null; paperId?: string | null } = {}
): WordsView | null {
  const requestedArticleId = request.articleId ?? null
  const requestedPaperId = request.paperId ?? null
  const requestedArticle =
    requestedArticleId === null ? null : readArticleDetail(database, requestedArticleId)
  // 地址里带着已删除的文章、但仍指着一卷时，退回这一卷继续整理；只有单篇入口
  // 找不到文章才返回 null。
  if (requestedArticleId !== null && requestedArticle === null && requestedPaperId === null) {
    return null
  }

  const requestedUnit =
    requestedArticleId === null || requestedArticle === null
      ? null
      : readArticleUnit(database, requestedArticleId, requestedPaperId)
  const paperId = requestedPaperId ?? requestedUnit?.paperId ?? null
  const paperRow = paperId === null ? null : readPaperRow(database, paperId)
  if (paperId !== null && paperRow === undefined) {
    return null
  }
  const paper =
    paperRow === undefined || paperRow === null
      ? null
      : {
          id: paperRow.id,
          title: paperRow.title,
          examLabel: paperRow.exam_label,
          sessionLabel: paperRow.session_label,
          setLabel: paperRow.set_label,
          sourcePdf: paperRow.source_pdf,
          sourceSha256: paperRow.source_sha256,
          sourcePath: paperRow.source_path,
          pageCount: paperRow.page_count
        }

  if (paper === null && requestedArticle === null) {
    return null
  }

  const unitRows = paper === null ? [] : readPaperUnits(database, paper.id)
  const unitById = new Map(unitRows.map((unit) => [unit.id, unit]))
  // 待核对单元里的题面、选项与词库不进入整理、计数或轻问材料：
  // 它们不是正式卷面文字，等校对通过后才会在原位出现。
  const blockedUnits = new Set(
    unitRows
      .filter((unit) => (unit.status ?? 'reliable') === 'needs-review')
      .map((unit) => unit.id)
  )
  const unitContent = (unitId: string): PaperUnitContent | null => {
    const unit = unitById.get(unitId)
    return unit === undefined ? null : parseJsonOrNull<PaperUnitContent>(unit.content_json)
  }

  const sentenceRows = readSentenceOccurrences(database, {
    paperId: paper?.id ?? null,
    articleId: requestedArticleId
  })
  const paperRows = paper === null ? [] : readPaperSourceOccurrences(database, paper.id)

  const entryIds = [
    ...new Set([
      ...sentenceRows.map((row) => row.entry_id),
      ...paperRows.map((row) => row.entry_id)
    ])
  ]
  const summaries = new Map<string, EntrySummary>()
  for (const entryId of entryIds) {
    const summary = readEntrySummary(database, entryId)
    if (summary !== null) summaries.set(entryId, summary)
  }
  const latestNotes = readLatestNoteTimes(database, [...summaries.keys()])

  const organizedOf = (entryId: string, collectedAt: string): boolean => {
    const lastNoteAt = latestNotes.get(entryId)
    if (lastNoteAt === undefined) return false
    return lastNoteAt >= collectedAt
  }

  const sortable: SortableOccurrence[] = []
  for (const row of sentenceRows) {
    if (!summaries.has(row.entry_id)) continue
    sortable.push(
      sentenceOccurrence(row, row.entry_id, organizedOf(row.entry_id, row.collected_at))
    )
  }
  for (const row of paperRows) {
    if (!summaries.has(row.entry_id)) continue
    if (blockedUnits.has(row.unit_id)) continue
    sortable.push(
      paperOccurrence(
        row,
        unitContent(row.unit_id),
        row.entry_id,
        organizedOf(row.entry_id, row.collected_at),
        {
          paperTitle: paper?.title ?? '',
          unitLabel: unitById.get(row.unit_id)?.label ?? ''
        }
      )
    )
  }
  sortable.sort(compareSortable)

  const occurrences = sortable.map((item) => item.occurrence)

  const units: WordsUnitGroup[] = []
  for (const unit of unitRows) {
    const inUnit = occurrences.filter((occurrence) => occurrence.unitId === unit.id)
    if (inUnit.length === 0) continue
    units.push({
      unitId: unit.id,
      ordinal: unit.ordinal + 1,
      unitKind: unit.unit_kind as PaperUnitKind,
      partLabel: unit.part_label ?? unit.label,
      label: unit.label,
      status: (unit.status as PaperUnitStatus) ?? 'reliable',
      articleId: unit.article_id,
      occurrences: inUnit
    })
  }

  // 从整卷进入时也先认下一篇文章：「本篇」开关立刻有内容，切范围不用再读一次。
  // 地址里带来的文章若不属于这一卷（换了卷或地址过期），按这一卷的默认文章算。
  const requestedArticleFits =
    requestedArticle !== null && (paper === null || requestedUnit !== null)
  const articleId =
    (requestedArticleFits ? requestedArticleId : null) ??
    chooseDefaultArticle(
      units,
      requestedUnit,
      requestedArticleFits ? requestedArticle : null
    )
  const article =
    articleId === null
      ? null
      : requestedArticle !== null && requestedArticle.id === articleId
        ? requestedArticle
        : readArticleDetail(database, articleId)
  if (articleId !== null && article === null) {
    // 刚被删掉的文章：本卷仍可整理，只是没有可切换的本篇。
    return finishWithoutArticle()
  }
  const articleUnit =
    article === null ? null : readArticleUnit(database, article.id, paper?.id ?? null)

  const articleOccurrences =
    article === null
      ? []
      : articleUnit !== null
        ? occurrences.filter((occurrence) => occurrence.unitId === articleUnit.unitId)
        : occurrences.filter(
            (occurrence) =>
              occurrence.kind === 'sentence' &&
              sentenceRows.some(
                (row) => row.id === occurrence.id && row.article_id === article.id
              )
          )

  const articleGroups =
    article === null
      ? []
      : buildArticleGroups(article.id, articleUnit?.unitId ?? null, articleOccurrences)

  const defaultArticle = chooseDefaultArticle(units, articleUnit, article)
  const paperCounts = paper === null ? null : countsOf(occurrences)
  const articleCounts = article === null ? null : countsOf(articleOccurrences)

  return {
    article,
    paper,
    articleUnitId: articleUnit?.unitId ?? null,
    defaultArticleId: defaultArticle,
    entries: entriesInScope(summaries, occurrences),
    units: paper === null ? [] : units,
    articleGroups,
    counts: { paper: paperCounts, article: articleCounts }
  }

  function finishWithoutArticle(): WordsView {
    return {
      article: null,
      paper,
      articleUnitId: null,
      defaultArticleId: null,
      entries: entriesInScope(summaries, occurrences),
      units: paper === null ? [] : units,
      articleGroups: [],
      counts: {
        paper: paper === null ? null : countsOf(occurrences),
        article: null
      }
    }
  }
}

/** 只把真正出现在这一份视图里的词条摘要带出去；待核对单元里的孤立摘要不混进来。 */
function entriesInScope(
  summaries: ReadonlyMap<string, EntrySummary>,
  occurrences: readonly WordsOccurrence[]
): Record<string, EntrySummary> {
  const used = new Set(occurrences.map((occurrence) => occurrence.entryId))
  return Object.fromEntries(
    [...summaries].filter(([entryId]) => used.has(entryId))
  )
}

/**
 * 从整卷切到「本篇」时打开哪一篇：先认当前打开的这一篇，否则认最近收词所在的
 * 单元，最后退回卷内第一篇文章。整卷里没有可独立打开的文章时为 null。
 */
function chooseDefaultArticle(
  units: readonly WordsUnitGroup[],
  current: { paperId: string; unitId: string } | null,
  article: { id: string } | null
): string | null {
  if (article !== null) return article.id
  if (current !== null) {
    const unit = units.find((candidate) => candidate.unitId === current.unitId)
    if (unit?.articleId !== null && unit?.articleId !== undefined) return unit.articleId
  }
  let best: { articleId: string; collectedAt: string } | null = null
  let first: string | null = null
  for (const unit of units) {
    if (unit.articleId === null) continue
    if (first === null) first = unit.articleId
    for (const occurrence of unit.occurrences) {
      if (best === null || occurrence.collectedAt > best.collectedAt) {
        best = { articleId: unit.articleId, collectedAt: occurrence.collectedAt }
      }
    }
  }
  return best?.articleId ?? first
}
