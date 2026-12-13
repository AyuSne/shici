import type {
  EntryPaperGroup,
  EntryPaperOccurrence,
  PaperCollectionMark,
  PaperTextKind,
  PaperTextTarget
} from '../../shared/entries'
import type { PaperUnitContent, PaperUnitQuestion } from '../../shared/paper'
import type { AppDatabase } from '../db/database'

/**
 * 卷面出处的读法：题干、选项、词库项、考试说明、写作给定句与非文章单元正文。
 *
 * 这几种文字都属于「卷面实际印出的英文」，但不是完整原句：选项可能是短语，词库项是孤立词，
 * 填空正文里还有空缺。因此它们各按自己的目标文字定位，不拼句、不补空、不把题号或选项字母
 * 算进表达；出处身份用卷 + 单元 + 稳定目标 id，不靠题号。
 */

export type PaperSourceRow = {
  id: string
  entry_id: string
  paper_id: string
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

/**
 * 老库还没迁到 v19 时没有这张表。产品启动时迁移总是先跑完，这里只为
 * 「按旧版本造数据的测试与升级脚本」保留一条只读退路，不让卷面出处挡住正文原句。
 */
const paperSourceTableCache = new WeakSet<AppDatabase>()

export function hasPaperSourceTable(database: AppDatabase): boolean {
  // 只缓存「已就绪」：测试若在同一个库上稍后才跑迁移，不能拿旧的否定结果挡住新表。
  if (paperSourceTableCache.has(database)) return true
  const ready =
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entry_paper_source'")
      .get() !== undefined
  if (ready) paperSourceTableCache.add(database)
  return ready
}

export type PaperIdentityRow = {
  id: string
  title: string
  exam_label: string
  session_label: string
  set_label: string
}

export type PaperUnitContext = {
  paper: PaperIdentityRow
  unit: {
    id: string
    label: string
    partLabel: string
    unitKind: string
    status: string
    articleId: string | null
  }
  content: PaperUnitContent | null
}

/** 一处卷面目标解析出来的真实文字、出处说明与页码。 */
export type ResolvedPaperTarget = {
  kind: PaperTextKind
  targetId: string
  text: string
  label: string
  page: number | null
  /** 目标在单元里的卷面顺序索引，越小越靠前；找不到时为 null。 */
  order: number | null
}

export function paperSourceKey(kind: PaperTextKind, targetId: string): string {
  return `${kind}:${targetId}`
}

/**
 * 选区有没有跨过填空空缺（`___26___`）。跨空缺就不是一段连续英文，
 * 收下来会凭空补出原卷没有的句子，因此一律拒收。
 */
export function rangeHitsClozeBlank(text: string, start: number, end: number): boolean {
  const pattern = /___\d{1,3}___/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const from = match.index
    const to = match.index + match[0].length
    if (start < to && end > from) return true
  }
  return false
}

/** 目标在单元里的稳定 id；说明与给定句这类整段目标为空串。 */
export function paperTargetId(target: PaperTextTarget): string {
  switch (target.kind) {
    case 'directions':
    case 'given-sentence':
      return ''
    case 'unit-paragraph':
      return target.paragraphId
    case 'group-prompt':
      return target.groupId
    case 'question-stem':
      return target.questionId
    case 'option':
      return target.optionId
    case 'word-bank':
      return target.wordBankItemId
  }
}

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** 读一套卷里某个单元的题面与身份；卷、单元任一不在时返回 null。 */
export function readPaperUnitContext(
  database: AppDatabase,
  paperId: string,
  unitId: string
): PaperUnitContext | null {
  const paper = database
    .prepare(
      `SELECT id, title, exam_label, session_label, set_label
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as PaperIdentityRow | undefined
  if (!paper) return null

  const unit = database
    .prepare(
      `SELECT id, label, part_label, unit_kind, status, article_id, content_json
         FROM paper_unit WHERE paper_id = ? AND id = ?`
    )
    .get(paperId, unitId) as
    | {
        id: string
        label: string
        part_label: string | null
        unit_kind: string
        status: string | null
        article_id: string | null
        content_json: string | null
      }
    | undefined
  if (!unit) return null

  return {
    paper,
    unit: {
      id: unit.id,
      label: unit.label,
      partLabel: unit.part_label ?? unit.label,
      unitKind: unit.unit_kind,
      status: unit.status ?? 'reliable',
      articleId: unit.article_id
    },
    content: parseJsonOrNull<PaperUnitContent>(unit.content_json)
  }
}

/** 题干里有没有可收的英文；空题干与纯题号都不算目标。 */
function collectableText(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  return text
}

function questionLabel(question: PaperUnitQuestion): string {
  return `第 ${question.number} 题`
}

function findQuestion(
  content: PaperUnitContent,
  questionId: string
): { question: PaperUnitQuestion; index: number } | null {
  const index = content.questions.findIndex((question) => question.itemId === questionId)
  if (index < 0) return null
  return { question: content.questions[index] as PaperUnitQuestion, index }
}

/** 在单元题面里按稳定目标 id 解析出真实文字；目标不在了返回 null。 */
export function resolvePaperTextTarget(
  content: PaperUnitContent | null,
  kind: PaperTextKind,
  targetId: string
): ResolvedPaperTarget | null {
  if (!content) return null

  if (kind === 'directions') {
    const text = collectableText(content.directions)
    return text === null
      ? null
      : { kind, targetId: '', text, label: '考试说明', page: null, order: -3 }
  }

  if (kind === 'given-sentence') {
    const text = collectableText(content.givenSentence)
    return text === null
      ? null
      : { kind, targetId: '', text, label: '写作给定首句', page: null, order: -2 }
  }

  if (kind === 'unit-paragraph') {
    const index = content.paragraphs.findIndex((paragraph) => paragraph.id === targetId)
    if (index < 0) return null
    const paragraph = content.paragraphs[index]!
    const text = collectableText(paragraph.text)
    return text === null
      ? null
      : {
          kind,
          targetId,
          text,
          label: paragraph.letter === null ? `第 ${index + 1} 段` : `段 ${paragraph.letter}`,
          page: paragraph.region.page,
          order: index
        }
  }

  if (kind === 'group-prompt') {
    const index = content.questionGroups.findIndex((group) => group.groupId === targetId)
    if (index < 0) return null
    const group = content.questionGroups[index]!
    const text = collectableText(group.prompt)
    const numbers = group.questionNumbers
    const scope =
      numbers.length === 0
        ? ''
        : numbers.length === 1
          ? `第 ${numbers[0]} 题`
          : `第 ${numbers[0]}–${numbers[numbers.length - 1]} 题`
    return text === null
      ? null
      : {
          kind,
          targetId,
          text,
          label: scope === '' ? '题组说明' : `${scope} 题组说明`,
          page: group.region.page,
          order: -1 + index / 1000
        }
  }

  if (kind === 'question-stem') {
    const found = findQuestion(content, targetId)
    if (!found) return null
    const text = collectableText(found.question.stem)
    return text === null
      ? null
      : {
          kind,
          targetId,
          text,
          label: `${questionLabel(found.question)}题干`,
          page: found.question.region.page,
          order: 100 + found.index * 10
        }
  }

  if (kind === 'option') {
    const questionIndex = content.questions.findIndex((question) =>
      question.options.some((option) => option.optionId === targetId)
    )
    if (questionIndex < 0) return null
    const question = content.questions[questionIndex]!
    const optionIndex = question.options.findIndex((option) => option.optionId === targetId)
    const option = question.options[optionIndex]
    if (!option) return null
    const text = collectableText(option.text)
    return text === null
      ? null
      : {
          kind,
          targetId,
          text,
          label: `${questionLabel(question)} ${option.letter} 项`,
          page: option.region.page,
          order: 100 + questionIndex * 10 + (optionIndex + 1) / 100
        }
  }

  const wordBankIndex = content.wordBank.findIndex((item) => item.itemId === targetId)
  if (wordBankIndex < 0) return null
  const item = content.wordBank[wordBankIndex]!
  const word = collectableText(item.word)
  return word === null
    ? null
    : {
        kind,
        targetId,
        text: word,
        label: `词库 ${item.letter} 项`,
        page: item.region.page,
        order: 1000 + wordBankIndex
      }
}

/** 请求里的卷面目标按同一套稳定 id 解析；目标不在时返回 null。 */
export function resolveRequestedTarget(
  content: PaperUnitContent | null,
  target: PaperTextTarget
): ResolvedPaperTarget | null {
  return resolvePaperTextTarget(content, target.kind, paperTargetId(target))
}

/** 一个单元里所有卷面出处；按目标身份与位置排，渲染层只按目标身份分块，不依赖这里的顺序。 */
export function readUnitPaperCollections(
  database: AppDatabase,
  paperId: string,
  unitId: string
): PaperCollectionMark[] {
  const rows = database
    .prepare(
      `SELECT eps.id, eps.entry_id, we.main_form, eps.surface, eps.unit_id,
              eps.target_kind, eps.target_id, eps.char_start, eps.char_end
         FROM entry_paper_source eps
         JOIN word_entry we ON we.id = eps.entry_id
        WHERE eps.paper_id = ? AND eps.unit_id = ?
        ORDER BY eps.target_kind, eps.target_id, eps.char_start, eps.id`
    )
    .all(paperId, unitId) as {
    id: string
    entry_id: string
    main_form: string
    surface: string
    unit_id: string
    target_kind: PaperTextKind
    target_id: string
    char_start: number
    char_end: number
  }[]

  return rows.map((row) => ({
    id: row.id,
    entryId: row.entry_id,
    entryMainForm: row.main_form,
    surface: row.surface,
    unitId: row.unit_id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    start: row.char_start,
    end: row.char_end
  }))
}

function readPaperSourceRow(
  database: AppDatabase,
  id: string
): PaperSourceRow | undefined {
  return database
    .prepare(
      `SELECT id, entry_id, paper_id, unit_id, target_kind, target_id, source_key,
              surface, char_start, char_end, source_text, source_label, source_page,
              collected_at
         FROM entry_paper_source WHERE id = ?`
    )
    .get(id) as PaperSourceRow | undefined
}

function readEntryPaperRows(database: AppDatabase, entryId: string): PaperSourceRow[] {
  return database
    .prepare(
      `SELECT id, entry_id, paper_id, unit_id, target_kind, target_id, source_key,
              surface, char_start, char_end, source_text, source_label, source_page,
              collected_at
         FROM entry_paper_source
        WHERE entry_id = ?
        ORDER BY collected_at DESC, id DESC`
    )
    .all(entryId) as PaperSourceRow[]
}

/**
 * 把一条库里的卷面出处还原成界面要的形状。目标是否仍然可用按当前卷面判断：
 * 目标 id 还在、且那段文字与当时逐字一致，才算可用；否则说明这一版卷面已经对不上，
 * 旧文字快照继续保留，回跳只能退到单元。
 */
export function toEntryPaperOccurrence(
  database: AppDatabase,
  row: PaperSourceRow,
  options: { context?: PaperUnitContext | null } = {}
): EntryPaperOccurrence {
  const context =
    options.context === undefined
      ? readPaperUnitContext(database, row.paper_id, row.unit_id)
      : options.context
  const resolved = resolvePaperTextTarget(context?.content ?? null, row.target_kind, row.target_id)
  const stillMatches =
    resolved !== null &&
    resolved.text.length >= row.char_end &&
    resolved.text.slice(row.char_start, row.char_end) === row.surface

  return {
    id: row.id,
    surface: row.surface,
    text: row.source_text,
    paperId: row.paper_id,
    paperTitle: context?.paper.title ?? row.paper_id,
    unitId: row.unit_id,
    unitLabel: context?.unit.label ?? row.unit_id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    targetLabel: resolved?.label ?? row.source_label,
    start: row.char_start,
    end: row.char_end,
    surfaceOffset: row.char_start,
    page: row.source_page,
    collectedAt: row.collected_at,
    missing: !stillMatches
  }
}

/** 词条卡与词条页共用的一批卷面出处。 */
export function readEntryPaperOccurrences(
  database: AppDatabase,
  entryId: string
): EntryPaperOccurrence[] {
  return readEntryPaperRows(database, entryId).map((row) =>
    toEntryPaperOccurrence(database, row)
  )
}

function orderOf(occurrence: EntryPaperOccurrence, context: PaperUnitContext | null): number {
  const resolved = resolvePaperTextTarget(
    context?.content ?? null,
    occurrence.targetKind,
    occurrence.targetId
  )
  return resolved?.order ?? 100000
}

/**
 * 词条页的卷面出处按卷与单元分组。组间按这一组最新收集时间倒序；组内按卷面顺序
 * （说明 → 正文 → 题组 → 题干与选项 → 词库），目标失效的排在组末。
 */
export function readEntryPaperGroups(
  database: AppDatabase,
  entryId: string
): EntryPaperGroup[] {
  const rows = readEntryPaperRows(database, entryId)
  const groups = new Map<string, EntryPaperGroup>()
  const contexts = new Map<string, PaperUnitContext | null>()

  for (const row of rows) {
    const key = `${row.paper_id}:${row.unit_id}`
    let context = contexts.get(key)
    if (context === undefined) {
      context = readPaperUnitContext(database, row.paper_id, row.unit_id)
      contexts.set(key, context)
    }
    const occurrence = toEntryPaperOccurrence(database, row, { context })

    let group = groups.get(key)
    if (!group) {
      group = {
        paperId: row.paper_id,
        paperTitle: context?.paper.title ?? row.paper_id,
        examLabel: context?.paper.exam_label ?? '',
        sessionLabel: context?.paper.session_label ?? '',
        setLabel: context?.paper.set_label ?? '',
        unitId: row.unit_id,
        unitLabel: context?.unit.label ?? row.unit_id,
        partLabel: context?.unit.partLabel ?? '',
        latestCollectedAt: row.collected_at,
        occurrences: []
      }
      groups.set(key, group)
    }
    group.occurrences.push(occurrence)
  }

  const ordered = [...groups.values()]
  ordered.sort(
    (left, right) =>
      right.latestCollectedAt.localeCompare(left.latestCollectedAt) ||
      left.paperTitle.localeCompare(right.paperTitle) ||
      left.unitId.localeCompare(right.unitId)
  )
  for (const group of ordered) {
    const context = contexts.get(`${group.paperId}:${group.unitId}`) ?? null
    group.occurrences.sort(
      (left, right) =>
        orderOf(left, context) - orderOf(right, context) ||
        left.start - right.start ||
        left.id.localeCompare(right.id)
    )
  }
  return ordered
}

/** 词条页「回到原文」用的卷面出处定位；出处不存在时返回 null。 */
export function readEntryPaperTarget(
  database: AppDatabase,
  occurrenceId: string
): { occurrence: EntryPaperOccurrence; unitAvailable: boolean } | null {
  const row = readPaperSourceRow(database, occurrenceId)
  if (!row) return null
  const context = readPaperUnitContext(database, row.paper_id, row.unit_id)
  return {
    occurrence: toEntryPaperOccurrence(database, row, { context }),
    unitAvailable: context !== null
  }
}

/** 收下一条卷面出处的重复判断：同一词条在同一目标只留一条。 */
export function readExistingPaperSource(
  database: AppDatabase,
  entryId: string,
  sourceKey: string
): { id: string } | undefined {
  return database
    .prepare('SELECT id FROM entry_paper_source WHERE entry_id = ? AND source_key = ?')
    .get(entryId, sourceKey) as { id: string } | undefined
}

export { readPaperSourceRow, readEntryPaperRows }
