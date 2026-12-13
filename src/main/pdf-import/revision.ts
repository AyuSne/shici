import { createHash } from 'node:crypto'
import type { PaperTextKind } from '../../shared/entries'
import type { ArticleKind } from '../../shared/library'
import type { PaperUnitContent, PaperUnitKind } from '../../shared/paper'
import type { ProofreadRelocation } from '../../shared/pdf-proofread'
import type { AppDatabase } from '../db/database'
import { splitGeneratedText } from '../library/generated-text'
import { insertPendingRow } from '../entries/pending'
import { paperSourceKey } from '../entries/paper-sources'
import {
  planPaperRelocation,
  planSentenceRelocation,
  type PaperAnchor,
  type PaperRelocationOutcome,
  type RevisedSentence,
  type RevisedTarget,
  type SentenceAnchor,
  type SentenceRelocationOutcome
} from '../entries/relink'

/**
 * 安全修订的落库侧：把一次校对或换版要写的单元内容先算成迁移计划，
 * 再在同一笔事务里改写正文、接回能唯一对应的记录、把接不上的旧出处停进待重新关联。
 *
 * 计划与写入分开，是为了提交前能先看影响范围；写入始终按计划执行，中途失败整体回滚。
 */

export type RevisionAnnotation = {
  sentenceOrdinal: number
  ordinal: number
  surface: string
  gloss: string
  start: number
  end: number
}

export type RevisionParagraph = {
  id: string
  letter: string | null
  text: string
  page: number | null
  annotations?: readonly RevisionAnnotation[]
}

/** 一个单元这次要写入的内容；正文段落只对长篇匹配与仔细阅读给出。 */
export type UnitRevision = {
  unitId: string
  unitKind: PaperUnitKind
  content: PaperUnitContent
  paragraphs: readonly RevisionParagraph[] | null
  /** 人工校对写入时置 1，随包刷新与换版不再覆盖这一单元。 */
  markManualOverride: boolean
}

type PlannedRelocationBase = {
  id: string
  entryId: string
  entryMainForm: string
  surface: string
  /** 旧出处的完整文字。 */
  snapshot: string
  sourceLabel: string
  page: number | null
  collectedAt: string
  articleId: string | null
  paragraphId: string | null
  sentenceOrdinal: number | null
  paperId: string | null
  unitId: string | null
  targetKind: PaperTextKind | null
  targetId: string | null
  sourceKey: string | null
  sourcePdf: string
  sourceSha256: string
  sourceVersion: number | null
  /** 旧范围，只用于待重新关联的旧快照。 */
  oldStart: number
  oldEnd: number
}

export type PlannedSentenceRelocation = PlannedRelocationBase & {
  channel: 'sentence'
  outcome: SentenceRelocationOutcome
}

export type PlannedPaperRelocation = PlannedRelocationBase & {
  channel: 'paper'
  outcome: PaperRelocationOutcome
}

export type PlannedRelocation = PlannedSentenceRelocation | PlannedPaperRelocation

export type RevisionPlan = {
  relocations: PlannedRelocation[]
  affectedSentenceCount: number
  affectedPaperCount: number
  relocatedCount: number
  pendingCount: number
}

export function emptyRevisionPlan(): RevisionPlan {
  return {
    relocations: [],
    affectedSentenceCount: 0,
    affectedPaperCount: 0,
    relocatedCount: 0,
    pendingCount: 0
  }
}

export function toProofreadRelocations(plan: RevisionPlan): ProofreadRelocation[] {
  return plan.relocations.map((relocation) => ({
    id: relocation.id,
    entryId: relocation.entryId,
    entryMainForm: relocation.entryMainForm,
    kind: relocation.channel,
    surface: relocation.surface,
    snapshot: relocation.snapshot,
    sourceLabel: relocation.sourceLabel,
    action: relocation.outcome.status === 'relocated' ? 'relocate' : 'pending',
    reason: relocation.outcome.status === 'pending' ? relocation.outcome.reason : null,
    message: relocation.outcome.status === 'pending' ? relocation.outcome.message : null
  }))
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function emptyUnitContent(): PaperUnitContent {
  return {
    directions: null,
    omissionNotice: null,
    givenSentence: null,
    chinesePassage: null,
    passageTitle: null,
    paragraphs: [],
    wordBank: [],
    questionGroups: [],
    questions: []
  }
}

export function revisionHashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function paperParagraphId(
  unitKind: PaperUnitKind,
  paragraph: { id: string; letter: string | null },
  index: number
): string {
  if (
    unitKind === 'long_match' &&
    paragraph.letter &&
    /^[A-Z]$/.test(paragraph.letter.trim().toUpperCase())
  ) {
    return paragraph.letter.trim().toUpperCase()
  }
  return paragraph.id || `p${index + 1}`
}

/** 按与写入完全相同的规则，把新版段落切成句子；迁移计划与真正写入共用这一份。 */
export function revisedSentencesOf(
  unitKind: PaperUnitKind,
  paragraphs: readonly RevisionParagraph[]
): RevisedSentence[] {
  const sentences: RevisedSentence[] = []
  paragraphs.forEach((paragraph, index) => {
    const text = paragraph.text.trim()
    const paragraphId = paperParagraphId(unitKind, paragraph, index)
    const split = splitGeneratedText(text)
    const parts = split[0]?.sentences ?? [{ text, start: 0, end: text.length }]
    parts.forEach((part, sentenceOrdinal) => {
      sentences.push({
        paragraphId,
        paragraphOrdinal: index,
        paragraphText: text,
        sentenceOrdinal,
        text: part.text,
        start: part.start,
        end: part.end,
        page: paragraph.page
      })
    })
  })
  return sentences
}

function collectable(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  return text
}

function questionLabel(number: number): string {
  return `第 ${number} 题`
}

/**
 * 一个单元里所有可收的卷面文字：题干、选项、词库项、说明、给定句与非文章单元正文。
 * 说明顺序与 paper-sources 的读取顺序一致，迁移时只按内容角色与身份比，不靠这里排序。
 */
export function revisedTargetsOf(
  content: PaperUnitContent,
  unitId: string
): RevisedTarget[] {
  const targets: RevisedTarget[] = []
  const push = (
    targetKind: PaperTextKind,
    targetId: string,
    text: string | null,
    label: string,
    page: number | null,
    order: number
  ): void => {
    const usable = collectable(text)
    if (usable === null) return
    targets.push({ unitId, targetKind, targetId, text: usable, label, page, order })
  }

  push('directions', '', content.directions, '考试说明', null, -3)
  push('given-sentence', '', content.givenSentence, '写作给定首句', null, -2)

  content.paragraphs.forEach((paragraph, index) => {
    push(
      'unit-paragraph',
      paragraph.id,
      paragraph.text,
      paragraph.letter === null ? `第 ${index + 1} 段` : `段 ${paragraph.letter}`,
      paragraph.region.page,
      index
    )
  })

  content.questionGroups.forEach((group, index) => {
    const numbers = group.questionNumbers
    const scope =
      numbers.length === 0
        ? ''
        : numbers.length === 1
          ? `第 ${numbers[0]} 题`
          : `第 ${numbers[0]}–${numbers[numbers.length - 1]} 题`
    push(
      'group-prompt',
      group.groupId,
      group.prompt,
      scope === '' ? '题组说明' : `${scope} 题组说明`,
      group.region.page,
      -1 + index / 1000
    )
  })

  content.questions.forEach((question, questionIndex) => {
    push(
      'question-stem',
      question.itemId,
      question.stem,
      `${questionLabel(question.number)}题干`,
      question.region.page,
      100 + questionIndex * 10
    )
    question.options.forEach((option, optionIndex) => {
      push(
        'option',
        option.optionId,
        option.text,
        `${questionLabel(question.number)} ${option.letter} 项`,
        option.region.page,
        100 + questionIndex * 10 + (optionIndex + 1) / 100
      )
    })
  })

  content.wordBank.forEach((item, index) => {
    push('word-bank', item.itemId, item.word, `词库 ${item.letter} 项`, item.region.page, 1000 + index)
  })

  return targets
}

type PaperMeta = {
  title: string
  sourcePdf: string
  sourceSha256: string
  sourceVersion: number | null
}

function readPaperMeta(database: AppDatabase, paperId: string): PaperMeta | null {
  const row = database
    .prepare(
      `SELECT title, source_pdf, source_sha256, source_version
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as
    | { title: string; source_pdf: string; source_sha256: string; source_version: number | null }
    | undefined
  if (!row) return null
  return {
    title: row.title,
    sourcePdf: row.source_pdf,
    sourceSha256: row.source_sha256,
    sourceVersion: row.source_version ?? null
  }
}

type UnitRow = {
  id: string
  ordinal: number
  unit_kind: PaperUnitKind
  label: string
  article_id: string | null
  page_start: number | null
  page_end: number | null
  content_json: string | null
  manual_override: number
}

function readPaperUnits(database: AppDatabase, paperId: string): UnitRow[] {
  return database
    .prepare(
      `SELECT id, ordinal, unit_kind, label, article_id, page_start, page_end,
              content_json, manual_override
         FROM paper_unit WHERE paper_id = ? ORDER BY ordinal ASC, id ASC`
    )
    .all(paperId) as UnitRow[]
}

type CollectedSentenceRow = {
  id: string
  entry_id: string
  main_form: string
  paragraph_id: string
  sentence_ordinal: number
  surface: string
  char_start: number
  char_end: number
  collected_at: string
  sentence_text: string
  sentence_page: number | null
  paragraph_text: string
  paragraph_ordinal: number
  article_title: string
  source_pdf: string
  source_sha256: string
}

function readCollectedSentences(
  database: AppDatabase,
  articleId: string
): CollectedSentenceRow[] {
  return database
    .prepare(
      `SELECT es.id, es.entry_id, we.main_form, es.paragraph_id, es.sentence_ordinal,
              es.surface, es.char_start, es.char_end, es.collected_at,
              s.text AS sentence_text, s.page AS sentence_page,
              p.text AS paragraph_text, p.ordinal AS paragraph_ordinal,
              a.title AS article_title, a.source_pdf, a.source_sha256
         FROM entry_sentence es
         JOIN word_entry we ON we.id = es.entry_id
         JOIN paragraph p ON p.article_id = es.article_id AND p.id = es.paragraph_id
         JOIN sentence s
           ON s.article_id = es.article_id
          AND s.paragraph_id = es.paragraph_id
          AND s.ordinal = es.sentence_ordinal
         JOIN article a ON a.id = es.article_id
        WHERE es.article_id = ?
        ORDER BY es.collected_at ASC, es.id ASC`
    )
    .all(articleId) as CollectedSentenceRow[]
}

type CollectedPaperRow = {
  id: string
  entry_id: string
  main_form: string
  unit_id: string
  target_kind: PaperTextKind
  target_id: string
  source_key: string
  surface: string
  char_start: number
  char_end: number
  source_text: string
  source_label: string
  source_page: number | null
  collected_at: string
}

function readCollectedPaperSources(
  database: AppDatabase,
  paperId: string
): CollectedPaperRow[] {
  return database
    .prepare(
      `SELECT eps.id, eps.entry_id, we.main_form, eps.unit_id, eps.target_kind,
              eps.target_id, eps.source_key, eps.surface, eps.char_start, eps.char_end,
              eps.source_text, eps.source_label, eps.source_page, eps.collected_at
         FROM entry_paper_source eps
         JOIN word_entry we ON we.id = eps.entry_id
        WHERE eps.paper_id = ?
        ORDER BY eps.collected_at ASC, eps.id ASC`
    )
    .all(paperId) as CollectedPaperRow[]
}

function findTarget(
  targets: readonly RevisedTarget[],
  unitId: string | null,
  targetKind: PaperTextKind,
  targetId: string
): RevisedTarget | null {
  const same = targets.filter(
    (target) => target.targetKind === targetKind && target.targetId === targetId
  )
  if (same.length === 0) return null
  if (unitId !== null) {
    const inUnit = same.find((target) => target.unitId === unitId)
    if (inUnit) return inUnit
  }
  return same[0]!
}

function paperSourceLabel(paperTitle: string, unitLabel: string, targetLabel: string): string {
  return `${paperTitle} · ${unitLabel} · ${targetLabel}`
}

function sentenceSourceLabel(
  articleTitle: string,
  paragraphOrdinal: number,
  sentenceOrdinal: number
): string {
  return `${articleTitle} · 第 ${paragraphOrdinal + 1} 段第 ${sentenceOrdinal + 1} 句`
}

/**
 * 计算这次校对 / 换版对已有学习记录的影响，不写库。
 * 正文只对真正给了新段落的单元算；卷面出处覆盖整套卷，题目换归属也按全卷唯一对应判断。
 */
export function planPaperUnitRevisions(
  database: AppDatabase,
  paperId: string,
  revisions: readonly UnitRevision[]
): RevisionPlan {
  const paper = readPaperMeta(database, paperId)
  if (!paper) return emptyRevisionPlan()
  const units = readPaperUnits(database, paperId)
  const revisionByUnit = new Map(revisions.map((revision) => [revision.unitId, revision]))
  const contents = new Map<string, PaperUnitContent>()
  const labels = new Map<string, string>()
  for (const unit of units) {
    const revision = revisionByUnit.get(unit.id)
    contents.set(
      unit.id,
      revision?.content ?? parseJson<PaperUnitContent>(unit.content_json, emptyUnitContent())
    )
    labels.set(unit.id, unit.label)
  }

  const allTargets: RevisedTarget[] = []
  for (const unit of units) {
    const content = contents.get(unit.id)
    if (!content) continue
    allTargets.push(...revisedTargetsOf(content, unit.id))
  }

  const relocations: PlannedRelocation[] = []
  let affectedSentenceCount = 0
  let affectedPaperCount = 0

  for (const revision of revisions) {
    if (revision.paragraphs === null) continue
    const unit = units.find((candidate) => candidate.id === revision.unitId)
    if (!unit || !unit.article_id) continue
    const articleId = unit.article_id
    const revised = revisedSentencesOf(revision.unitKind, revision.paragraphs)
    for (const row of readCollectedSentences(database, articleId)) {
      // 原锚点在新正文里逐字还在时，这条记录不受影响：不迁移、不重挂、也不进待重新关联。
      const sameSlot = revised.find(
        (candidate) =>
          candidate.paragraphId === row.paragraph_id &&
          candidate.sentenceOrdinal === row.sentence_ordinal
      )
      if (sameSlot) {
        const start = row.char_start - sameSlot.start
        const end = row.char_end - sameSlot.start
        if (
          start >= 0 &&
          end <= sameSlot.text.length &&
          sameSlot.text.slice(start, end) === row.surface
        ) {
          continue
        }
      }
      const outcome = planSentenceRelocation(
        {
          articleId,
          paragraphId: row.paragraph_id,
          sentenceOrdinal: row.sentence_ordinal,
          surface: row.surface,
          start: row.char_start,
          end: row.char_end,
          sentenceText: row.sentence_text,
          paragraphText: row.paragraph_text,
          page: row.sentence_page
        },
        revised
      )
      const unchanged =
        outcome.status === 'relocated' &&
        outcome.anchor.paragraphId === row.paragraph_id &&
        outcome.anchor.sentenceOrdinal === row.sentence_ordinal &&
        outcome.anchor.start === row.char_start &&
        outcome.anchor.end === row.char_end &&
        outcome.surface === row.surface
      if (unchanged) continue
      affectedSentenceCount += 1
      const relocation: PlannedSentenceRelocation = {
        channel: 'sentence',
        id: row.id,
        entryId: row.entry_id,
        entryMainForm: row.main_form,
        surface: row.surface,
        snapshot: row.sentence_text,
        sourceLabel: sentenceSourceLabel(
          row.article_title,
          row.paragraph_ordinal,
          row.sentence_ordinal
        ),
        page: row.sentence_page,
        collectedAt: row.collected_at,
        outcome,
        articleId,
        paragraphId: row.paragraph_id,
        sentenceOrdinal: row.sentence_ordinal,
        paperId: paperId,
        unitId: revision.unitId,
        targetKind: null,
        targetId: null,
        sourceKey: null,
        sourcePdf: row.source_pdf,
        sourceSha256: row.source_sha256,
        sourceVersion: paper.sourceVersion,
        oldStart: row.char_start,
        oldEnd: row.char_end
      }
      relocations.push(relocation)
    }
  }

  for (const row of readCollectedPaperSources(database, paperId)) {
    const current = findTarget(allTargets, row.unit_id, row.target_kind, row.target_id)
    if (
      current &&
      current.text.slice(row.char_start, row.char_end) === row.surface &&
      current.unitId === row.unit_id
    ) {
      continue
    }
    const outcome = planPaperRelocation(
      {
        paperId,
        unitId: row.unit_id,
        targetKind: row.target_kind,
        targetId: row.target_id,
        surface: row.surface,
        start: row.char_start,
        end: row.char_end,
        text: row.source_text,
        label: row.source_label,
        page: row.source_page
      },
      allTargets
    )
    const unchanged =
      outcome.status === 'relocated' &&
      outcome.anchor.targetId === row.target_id &&
      outcome.anchor.targetKind === row.target_kind &&
      outcome.anchor.unitId === row.unit_id &&
      outcome.anchor.start === row.char_start &&
      outcome.anchor.end === row.char_end &&
      outcome.surface === row.surface
    if (unchanged) continue
    affectedPaperCount += 1
    const relocation: PlannedPaperRelocation = {
      channel: 'paper',
      id: row.id,
      entryId: row.entry_id,
      entryMainForm: row.main_form,
      surface: row.surface,
      snapshot: row.source_text,
      sourceLabel: paperSourceLabel(
        paper.title,
        labels.get(row.unit_id) ?? row.unit_id,
        row.source_label
      ),
      page: row.source_page,
      collectedAt: row.collected_at,
      outcome,
      articleId: null,
      paragraphId: null,
      sentenceOrdinal: null,
      paperId,
      unitId: row.unit_id,
      targetKind: row.target_kind,
      targetId: row.target_id,
      sourceKey: row.source_key,
      sourcePdf: paper.sourcePdf,
      sourceSha256: paper.sourceSha256,
      sourceVersion: paper.sourceVersion,
      oldStart: row.char_start,
      oldEnd: row.char_end
    }
    relocations.push(relocation)
  }

  return {
    relocations,
    affectedSentenceCount,
    affectedPaperCount,
    relocatedCount: relocations.filter((relocation) => relocation.outcome.status === 'relocated')
      .length,
    pendingCount: relocations.filter((relocation) => relocation.outcome.status === 'pending')
      .length
  }
}

export function countWords(text: string): number {
  return text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g)?.length ?? 0
}

/** 正文段落真正变化时才重写；文字与切句完全相同就保留原段落、原句锚点。 */
export function articleContentChanged(
  database: AppDatabase,
  articleId: string,
  unitKind: PaperUnitKind,
  paragraphs: readonly RevisionParagraph[]
): boolean {
  const currentParagraphs = database
    .prepare('SELECT id, ordinal, text FROM paragraph WHERE article_id = ? ORDER BY ordinal ASC')
    .all(articleId) as { id: string; ordinal: number; text: string }[]
  if (currentParagraphs.length !== paragraphs.length) return true
  const revised = revisedSentencesOf(unitKind, paragraphs)
  const currentSentences = database
    .prepare(
      `SELECT paragraph_id, ordinal, text FROM sentence WHERE article_id = ?
        ORDER BY paragraph_id ASC, ordinal ASC`
    )
    .all(articleId) as { paragraph_id: string; ordinal: number; text: string }[]
  const key = (paragraphId: string, ordinal: number, text: string): string =>
    `${paragraphId}\u0000${ordinal}\u0000${text}`
  const currentKeys = new Set(
    currentSentences.map((row) => key(row.paragraph_id, row.ordinal, row.text))
  )
  const revisedKeys = new Set(revised.map((row) => key(row.paragraphId, row.sentenceOrdinal, row.text)))
  if (currentKeys.size !== revisedKeys.size) return true
  for (const revisedKey of revisedKeys) {
    if (!currentKeys.has(revisedKey)) return true
  }
  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index]!
    const expectedId = paperParagraphId(unitKind, paragraph, index)
    const current = currentParagraphs[index]!
    if (current.id !== expectedId || current.text !== paragraph.text.trim()) return true
  }
  return false
}

/** 按新版段落重写 article / paragraph / sentence / annotation；调用方负责事务。 */
export function rewriteArticleParagraphs(
  database: AppDatabase,
  articleId: string,
  unitKind: PaperUnitKind,
  paragraphs: readonly RevisionParagraph[]
): void {
  database.prepare('DELETE FROM annotation WHERE article_id = ?').run(articleId)
  database.prepare('DELETE FROM sentence WHERE article_id = ?').run(articleId)
  database.prepare('DELETE FROM paragraph WHERE article_id = ?').run(articleId)

  const insertParagraph = database.prepare(
    `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const insertSentence = database.prepare(
    `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const insertAnnotation = database.prepare(
    `INSERT INTO annotation (
       article_id, paragraph_id, sentence_ordinal, ordinal, surface, gloss, char_start, char_end
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )

  const texts: string[] = []
  paragraphs.forEach((paragraph, index) => {
    const text = paragraph.text.trim()
    texts.push(text)
    const paragraphId = paperParagraphId(unitKind, paragraph, index)
    insertParagraph.run(articleId, paragraphId, index, text, paragraph.page, paragraph.page)

    const split = splitGeneratedText(text)
    const sentences = split[0]?.sentences ?? [{ text, start: 0, end: text.length }]
    sentences.forEach((sentence, sentenceOrdinal) => {
      insertSentence.run(
        articleId,
        paragraphId,
        sentenceOrdinal,
        sentence.text,
        sentence.start,
        sentence.end,
        paragraph.page
      )
    })
    for (const annotation of paragraph.annotations ?? []) {
      insertAnnotation.run(
        articleId,
        paragraphId,
        annotation.sentenceOrdinal,
        annotation.ordinal,
        annotation.surface,
        annotation.gloss,
        annotation.start,
        annotation.end
      )
    }
  })

  const bodyText = texts.join('\n\n')
  database
    .prepare('UPDATE article SET body_text = ?, word_count = ? WHERE id = ?')
    .run(bodyText, countWords(bodyText), articleId)
}

export function ensureReadingArticleForUnit(
  database: AppDatabase,
  paperId: string,
  unit: { id: string; unit_kind: PaperUnitKind; label: string; ordinal: number; page_start: number | null; page_end: number | null; article_id: string | null }
): string {
  if (unit.article_id) return unit.article_id
  const paper = database
    .prepare(
      `SELECT session_key, session_label, set_label, exam_year, exam_month, exam_set,
              source_pdf, source_sha256
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as {
    session_key: string
    session_label: string
    set_label: string
    exam_year: number
    exam_month: number
    exam_set: number
    source_pdf: string
    source_sha256: string
  }
  const articleId = unit.id
  const kind: ArticleKind = unit.unit_kind === 'long_match' ? 'long_match' : 'careful_reading'
  const title = `${paper.session_label} · ${paper.set_label} · ${unit.label}`
  database
    .prepare(
      `INSERT OR IGNORE INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256,
         page_start, page_end, ordinal
       ) VALUES (?, ?, ?, 'exam', ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, ?, ?)`
    )
    .run(
      articleId,
      title,
      kind,
      unit.label,
      paper.session_key,
      paper.session_label,
      paper.set_label,
      paper.exam_year,
      paper.exam_month,
      paper.exam_set,
      paper.source_pdf,
      paper.source_sha256,
      unit.page_start,
      unit.page_end,
      unit.ordinal
    )
  database
    .prepare('UPDATE paper_unit SET article_id = ? WHERE id = ? AND paper_id = ?')
    .run(articleId, unit.id, paperId)
  return articleId
}

function insertRelocatedSentence(
  database: AppDatabase,
  relocation: PlannedSentenceRelocation,
  anchor: SentenceAnchor
): void {
  const occupied = database
    .prepare(
      `SELECT id FROM entry_sentence
        WHERE entry_id = ? AND article_id = ? AND paragraph_id = ? AND sentence_ordinal = ?
          AND id <> ?`
    )
    .get(
      relocation.entryId,
      relocation.articleId,
      anchor.paragraphId,
      anchor.sentenceOrdinal,
      relocation.id
    ) as { id: string } | undefined
  // 预览之后用户又在同一句里收过同一个词：并成一条，不多计一处。
  if (occupied) return
  database
    .prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal,
         surface, char_start, char_end, collected_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      relocation.id,
      relocation.entryId,
      relocation.articleId,
      anchor.paragraphId,
      anchor.sentenceOrdinal,
      relocation.surface,
      anchor.start,
      anchor.end,
      relocation.collectedAt
    )
}

function insertRelocatedPaperSource(
  database: AppDatabase,
  relocation: PlannedPaperRelocation,
  anchor: PaperAnchor
): void {
  const sourceKey = paperSourceKey(anchor.targetKind, anchor.targetId)
  const occupied = database
    .prepare(
      'SELECT id FROM entry_paper_source WHERE entry_id = ? AND source_key = ? AND id <> ?'
    )
    .get(relocation.entryId, sourceKey, relocation.id) as { id: string } | undefined
  if (occupied) {
    // 同一词条已经在新位置收过：旧记录并掉，不重复计数。
    database.prepare('DELETE FROM entry_paper_source WHERE id = ?').run(relocation.id)
    return
  }
  database
    .prepare(
      `UPDATE entry_paper_source
          SET unit_id = ?, target_kind = ?, target_id = ?, source_key = ?,
              surface = ?, char_start = ?, char_end = ?, source_text = ?, source_label = ?,
              source_page = ?
        WHERE id = ?`
    )
    .run(
      anchor.unitId,
      anchor.targetKind,
      anchor.targetId,
      sourceKey,
      relocation.surface,
      anchor.start,
      anchor.end,
      anchor.text,
      anchor.label,
      anchor.page ?? relocation.page,
      relocation.id
    )
}

/**
 * 按计划写入：先改单元内容与正文，再把能对上的记录接回原位，最后停住接不上的。
 * 调用方负责整体事务；这里任何一步失败都会让整笔提交回滚。
 */
export function applyPaperUnitRevisions(
  database: AppDatabase,
  paperId: string,
  revisions: readonly UnitRevision[],
  plan: RevisionPlan,
  options: { now?: string } = {}
): { relocatedCount: number; pendingCount: number } {
  const now = options.now ?? new Date().toISOString()
  const updateUnit = database.prepare(
    `UPDATE paper_unit SET content_json = ?, content_sha256 = ?, manual_override = ?
      WHERE id = ? AND paper_id = ?`
  )
  const units = readPaperUnits(database, paperId)
  const byId = new Map(units.map((unit) => [unit.id, unit]))
  const plannedIds = new Set(plan.relocations.map((relocation) => relocation.id))

  for (const revision of revisions) {
    const unit = byId.get(revision.unitId)
    if (!unit) continue
    updateUnit.run(
      JSON.stringify(revision.content),
      revisionHashOf(revision.content),
      revision.markManualOverride ? 1 : unit.manual_override,
      revision.unitId,
      paperId
    )
    if (revision.paragraphs === null) continue
    const articleId =
      unit.article_id ??
      ensureReadingArticleForUnit(database, paperId, {
        id: unit.id,
        unit_kind: revision.unitKind,
        label: unit.label,
        ordinal: unit.ordinal,
        page_start: unit.page_start,
        page_end: unit.page_end,
        article_id: null
      })
    if (!articleContentChanged(database, articleId, revision.unitKind, revision.paragraphs)) {
      continue
    }
    // 重写正文会按外键级联删掉这一篇的全部原句；先取出不受影响的那些，写完原样放回。
    const kept = database
      .prepare(
        `SELECT id, entry_id, paragraph_id, sentence_ordinal, surface,
                char_start, char_end, collected_at
           FROM entry_sentence WHERE article_id = ?`
      )
      .all(articleId) as Array<{
      id: string
      entry_id: string
      paragraph_id: string
      sentence_ordinal: number
      surface: string
      char_start: number
      char_end: number
      collected_at: string
    }>
    rewriteArticleParagraphs(database, articleId, revision.unitKind, revision.paragraphs)
    const restore = database.prepare(
      `INSERT INTO entry_sentence (
         id, entry_id, article_id, paragraph_id, sentence_ordinal,
         surface, char_start, char_end, collected_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const row of kept) {
      if (plannedIds.has(row.id)) continue
      restore.run(
        row.id,
        row.entry_id,
        articleId,
        row.paragraph_id,
        row.sentence_ordinal,
        row.surface,
        row.char_start,
        row.char_end,
        row.collected_at
      )
    }
  }

  for (const relocation of plan.relocations) {
    if (relocation.outcome.status === 'relocated') {
      if (relocation.channel === 'sentence' && relocation.articleId) {
        insertRelocatedSentence(database, relocation, relocation.outcome.anchor)
      } else if (relocation.channel === 'paper') {
        insertRelocatedPaperSource(database, relocation, relocation.outcome.anchor)
      }
      continue
    }
    const outcome = relocation.outcome
    const pending = {
      id: relocation.id,
      entryId: relocation.entryId,
      kind: relocation.channel,
      surface: relocation.surface,
      start: relocation.oldStart,
      end: relocation.oldEnd,
      text: relocation.snapshot,
      label: relocation.sourceLabel,
      page: relocation.page,
      collectedAt: relocation.collectedAt,
      reason: outcome.reason,
      message: outcome.message,
      candidates: outcome.candidates,
      sourcePdf: relocation.sourcePdf,
      sourceSha256: relocation.sourceSha256,
      sourceVersion: relocation.sourceVersion,
      paperId: relocation.paperId,
      unitId: relocation.unitId,
      articleId: relocation.articleId,
      paragraphId: relocation.paragraphId,
      sentenceOrdinal: relocation.sentenceOrdinal,
      targetKind: relocation.targetKind,
      targetId: relocation.targetId,
      sourceKey: relocation.sourceKey
    } as const
    if (relocation.channel === 'sentence') {
      // 改写正文时原句已随段落级联删除；这里只需把旧快照停进待重新关联。
      insertPendingRow(database, pending, now)
    } else {
      database.prepare('DELETE FROM entry_paper_source WHERE id = ?').run(relocation.id)
      insertPendingRow(database, pending, now)
    }
  }

  return {
    relocatedCount: plan.relocations.filter((relocation) => relocation.outcome.status === 'relocated')
      .length,
    pendingCount: plan.relocations.filter((relocation) => relocation.outcome.status === 'pending')
      .length
  }
}

/** 预览之后资料有没有再变：单元内容、待核对项与已有收集都算进指纹。 */
export function paperRevisionHash(database: AppDatabase, paperId: string): string {
  const units = database
    .prepare(
      `SELECT id, content_sha256, article_id, manual_override
         FROM paper_unit WHERE paper_id = ? ORDER BY id ASC`
    )
    .all(paperId) as Array<{
    id: string
    content_sha256: string | null
    article_id: string | null
    manual_override: number
  }>
  const reviews = database
    .prepare('SELECT id FROM paper_review_item WHERE paper_id = ? ORDER BY id ASC')
    .all(paperId) as Array<{ id: string }>
  const sentences = database
    .prepare(
      `SELECT es.id, es.paragraph_id, es.sentence_ordinal, es.char_start, es.char_end, es.surface
         FROM entry_sentence es
         JOIN paper_unit pu ON pu.article_id = es.article_id
        WHERE pu.paper_id = ?
        ORDER BY es.id ASC`
    )
    .all(paperId) as Array<{
    id: string
    paragraph_id: string
    sentence_ordinal: number
    char_start: number
    char_end: number
    surface: string
  }>
  const paperSources = database
    .prepare(
      `SELECT id, unit_id, target_kind, target_id, char_start, char_end, surface
         FROM entry_paper_source WHERE paper_id = ? ORDER BY id ASC`
    )
    .all(paperId) as Array<{
    id: string
    unit_id: string
    target_kind: string
    target_id: string
    char_start: number
    char_end: number
    surface: string
  }>
  const pending = database
    .prepare('SELECT id FROM entry_source_pending WHERE paper_id = ? ORDER BY id ASC')
    .all(paperId) as Array<{ id: string }>
  return revisionHashOf({ units, reviews, sentences, paperSources, pending })
}
