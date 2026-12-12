import type {
  ArticleDetail,
  ArticleKind,
  ArticleSourceWord,
  HomeSentenceHighlight,
  HomeSummary,
  LibraryArticle,
  LibraryListing,
  LibrarySearchResults,
  LibrarySession,
  MarkArticleCompletedResult,
  MarkArticleUncompletedResult,
  PaperDetail,
  PaperReadingPoint,
  ReadingPoint,
  ReadingProgress
} from '../../shared/library'
import type {
  PaperReviewItem,
  PaperReviewScope,
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitStatus,
  PaperUnitSummary
} from '../../shared/paper'
import type { PdfAnomalyKind, PdfPageRegion } from '../../shared/pdf-preview'
import type { AppDatabase } from '../db/database'
import { derivePaperIdentity } from '../corpus/paper-identity'
import { readArticleEntryChips, readRecentEntryChips } from '../entries/page'
import { readLaterEntries } from '../entries/later'

type ArticleRow = {
  row_id: number
  id: string
  title: string
  kind: ArticleKind
  source_type: string | null
  source_entry_ids: string | null
  kind_label: string
  session_key: string
  session_label: string
  set_label: string
  exam_set: number
  word_count: number
  body_text: string
  page_start: number | null
  page_end: number | null
  ordinal: number
  last_opened_at: string | null
  last_paragraph_id: string | null
  last_sentence_index: number | null
  completed_at: string | null
  paper_id: string | null
  unit_id: string | null
  unit_ordinal: number | null
  exam_type: string | null
  exam_label: string | null
  paper_title: string | null
  paper_last_opened_at: string | null
}

const ARTICLE_SELECT = `SELECT a.rowid AS row_id, a.id, a.title, a.kind, a.source_type, a.source_entry_ids,
  a.kind_label, a.session_key, a.session_label, a.set_label, a.exam_set,
  a.word_count, a.body_text, a.page_start, a.page_end, a.ordinal,
  a.last_opened_at, a.last_paragraph_id, a.last_sentence_index, a.completed_at,
  ep.id AS paper_id, pu.id AS unit_id, pu.ordinal AS unit_ordinal,
  ep.exam_type AS exam_type, ep.exam_label AS exam_label,
  ep.title AS paper_title, ep.last_opened_at AS paper_last_opened_at
  FROM article a
  LEFT JOIN paper_unit pu ON pu.article_id = a.id
  LEFT JOIN exam_paper ep ON ep.id = pu.paper_id`

/** 生成文章在库里记 `source_type = 'ai'`；旧文章与随包语料这一列是 NULL，按真题读。 */
function sourceTypeOf(row: ArticleRow): LibraryArticle['sourceType'] {
  return row.source_type === 'ai' ? 'ai' : 'exam'
}

/**
 * 打开过的文章才有进度：按最后到的句子在全文里排第几算百分比。
 * 完成时间一旦写下就是第三种状态，固定 100%；读到末句也先停在 99%，
 * 「读完」只由进入「本篇选词」这一条入口写。
 */
function readingProgress(database: AppDatabase, row: ArticleRow): ReadingProgress {
  if (row.completed_at !== null) {
    return { state: 'completed', percent: 100 }
  }

  if (
    row.last_opened_at === null ||
    row.last_paragraph_id === null ||
    row.last_sentence_index === null
  ) {
    return { state: 'unread', percent: 0 }
  }

  const paragraph = database
    .prepare('SELECT ordinal FROM paragraph WHERE article_id = ? AND id = ?')
    .get(row.id, row.last_paragraph_id) as { ordinal: number } | undefined
  if (!paragraph) {
    return { state: 'unread', percent: 0 }
  }

  const counted = database
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM sentence WHERE article_id = ?) AS total,
         (SELECT COUNT(*) FROM sentence s
            JOIN paragraph p ON p.article_id = s.article_id AND p.id = s.paragraph_id
          WHERE s.article_id = ?
            AND (p.ordinal < ? OR (p.ordinal = ? AND s.ordinal <= ?))) AS read`
    )
    .get(row.id, row.id, paragraph.ordinal, paragraph.ordinal, row.last_sentence_index) as {
    total: number
    read: number
  }

  if (counted.total === 0 || counted.read === 0) {
    return { state: 'unread', percent: 0 }
  }
  // 读到末句也先停在 99%：读完是单独的语义，等阅读页显式写。
  const percent = Math.min(99, Math.max(1, Math.round((counted.read / counted.total) * 100)))
  return { state: 'reading', percent }
}

function toArticle(database: AppDatabase, row: ArticleRow): LibraryArticle {
  const sourceType = sourceTypeOf(row)
  const fallbackPaper =
    sourceType === 'exam' && row.paper_id === null
      ? derivePaperIdentity({
          articleId: row.id,
          sessionKey: row.session_key,
          sessionLabel: row.session_label,
          examSet: row.exam_set,
          setLabel: row.set_label
        })
      : null
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    sourceType,
    examType: sourceType === 'ai' ? null : (row.exam_type ?? fallbackPaper?.examType ?? null),
    examLabel: sourceType === 'ai' ? '' : (row.exam_label ?? fallbackPaper?.examLabel ?? ''),
    paperId: sourceType === 'ai' ? null : (row.paper_id ?? fallbackPaper?.paperId ?? null),
    unitId: sourceType === 'ai' ? null : (row.unit_id ?? row.id),
    kindLabel: row.kind_label,
    sessionLabel: row.session_label,
    setLabel: row.set_label,
    wordCount: row.word_count,
    progress: readingProgress(database, row),
    lastOpenedAt: row.last_opened_at
  }
}

function readArticleRow(database: AppDatabase, articleId: string): ArticleRow | undefined {
  return database
    .prepare(`${ARTICLE_SELECT} WHERE a.id = ?`)
    .get(articleId) as ArticleRow | undefined
}

/**
 * 单篇文章的列表行：全局搜索按命中逐篇取它，不额外算详情里的计数。
 * 文章不存在时返回 null。
 */
export function readLibraryArticle(
  database: AppDatabase,
  articleId: string
): LibraryArticle | null {
  const row = readArticleRow(database, articleId)
  return row ? toArticle(database, row) : null
}

/**
 * 文章库：真题按场次、套数和题型固定排序；
 * 生成文章单独一列，按保存顺序从新到旧，不占场次、也不混进真题分组。
 */
export function readLibrary(database: AppDatabase): LibraryListing {
  const rows = database
    .prepare(
      `${ARTICLE_SELECT}
       ORDER BY a.session_key DESC,
         COALESCE(ep.exam_type, 'cet6') ASC,
         a.exam_set ASC,
         CASE WHEN pu.ordinal IS NOT NULL THEN pu.ordinal
              WHEN a.kind = 'long_match' THEN 0 ELSE 1 END ASC,
         a.ordinal ASC`
    )
    .all() as ArticleRow[]

  const unitCountsByPaper = new Map<string, number>()
  const paperUnitCountRows = database
    .prepare('SELECT paper_id, COUNT(*) AS cnt FROM paper_unit GROUP BY paper_id')
    .all() as { paper_id: string; cnt: number }[]
  for (const row of paperUnitCountRows) {
    unitCountsByPaper.set(row.paper_id, row.cnt)
  }

  const reviewCountsByPaper = new Map<string, number>()
  const reviewCountRows = database
    .prepare('SELECT paper_id, COUNT(*) AS cnt FROM paper_review_item GROUP BY paper_id')
    .all() as { paper_id: string; cnt: number }[]
  for (const row of reviewCountRows) {
    reviewCountsByPaper.set(row.paper_id, row.cnt)
  }

  const sessions: LibrarySession[] = []
  let current: LibrarySession | null = null
  let paperCount = 0
  let unitCount = 0
  const seenPaperIds = new Set<string>()
  for (const row of rows) {
    if (sourceTypeOf(row) === 'ai') continue
    const article = toArticle(database, row)
    const fallbackPaper = derivePaperIdentity({
      articleId: row.id,
      sessionKey: row.session_key,
      sessionLabel: row.session_label,
      examSet: row.exam_set,
      setLabel: row.set_label
    })
    const paperId = row.paper_id ?? fallbackPaper.paperId
    const examType = row.exam_type ?? fallbackPaper.examType
    const examLabel = row.exam_label ?? fallbackPaper.examLabel
    const paperTitle = row.paper_title ?? fallbackPaper.title

    if (current === null || current.id !== row.session_key) {
      current = { id: row.session_key, label: row.session_label, sets: [] }
      sessions.push(current)
    }
    let set = current.sets.find((candidate) => candidate.paperId === paperId)
    if (!set) {
      set = {
        paperId,
        examType,
        examLabel,
        title: paperTitle,
        id: row.exam_set,
        label: row.set_label,
        unitCount: 0,
        wordCount: 0,
        lastOpenedAt: row.paper_last_opened_at,
        reviewItemCount: reviewCountsByPaper.get(paperId) ?? 0,
        articles: []
      }
      current.sets.push(set)
      seenPaperIds.add(paperId)
      paperCount += 1
    }
    set.articles.push(article)
    set.wordCount += article.wordCount
  }

  // 部分导入场景下可能某卷仅保留非文章单元（如写作/听力/翻译），同样按场次挂入文章库。
  const extraPaperRows = database
    .prepare(
      `SELECT ep.id, ep.exam_type, ep.exam_label, ep.session_key, ep.session_label,
              ep.exam_set, ep.set_label, ep.title, ep.last_opened_at
         FROM exam_paper ep
        WHERE EXISTS (SELECT 1 FROM paper_unit pu WHERE pu.paper_id = ep.id)
        ORDER BY ep.session_key DESC, ep.exam_type ASC, ep.exam_set ASC`
    )
    .all() as Array<{
    id: string
    exam_type: string
    exam_label: string
    session_key: string
    session_label: string
    exam_set: number
    set_label: string
    title: string
    last_opened_at: string | null
  }>

  for (const ep of extraPaperRows) {
    if (seenPaperIds.has(ep.id)) continue
    let session = sessions.find((s) => s.id === ep.session_key)
    if (!session) {
      session = { id: ep.session_key, label: ep.session_label, sets: [] }
      sessions.push(session)
    }
    session.sets.push({
      paperId: ep.id,
      examType: ep.exam_type,
      examLabel: ep.exam_label,
      title: ep.title,
      id: ep.exam_set,
      label: ep.set_label,
      unitCount: 0,
      wordCount: 0,
      lastOpenedAt: ep.last_opened_at,
      reviewItemCount: reviewCountsByPaper.get(ep.id) ?? 0,
      articles: []
    })
    seenPaperIds.add(ep.id)
    paperCount += 1
  }

  sessions.sort((a, b) => b.id.localeCompare(a.id))
  for (const session of sessions) {
    session.sets.sort((a, b) => {
      const byExam = a.examType.localeCompare(b.examType)
      if (byExam !== 0) return byExam
      return a.id - b.id
    })
    for (const set of session.sets) {
      const actualUnits = unitCountsByPaper.get(set.paperId) ?? set.articles.length
      set.unitCount = actualUnits
      unitCount += actualUnits
    }
  }

  const aiArticles = rows
    .filter((row) => sourceTypeOf(row) === 'ai')
    .sort((left, right) => right.row_id - left.row_id)
    .map((row) => toArticle(database, row))

  return {
    articleCount: rows.length,
    sessionCount: sessions.length,
    paperCount,
    unitCount,
    sessions,
    aiArticles
  }
}

/** 读取整卷上次停下的位置：校验单元与句子都仍然存在，不存在则返回 null。 */
export function readPaperReadingPoint(
  database: AppDatabase,
  paperId: string
): PaperReadingPoint | null {
  const row = database
    .prepare(
      `SELECT last_unit_id, last_paragraph_id, last_sentence_index
         FROM exam_paper
        WHERE id = ?`
    )
    .get(paperId) as
    | {
        last_unit_id: string | null
        last_paragraph_id: string | null
        last_sentence_index: number | null
      }
    | undefined

  if (!row || row.last_unit_id === null) {
    return null
  }

  if (row.last_paragraph_id !== null && row.last_sentence_index !== null) {
    const found = database
      .prepare(
        `SELECT pu.id AS unit_id, pu.article_id, pu.label AS unit_label,
                p.ordinal AS paragraph_ordinal, s.text AS sentence_text
           FROM paper_unit pu
           JOIN paragraph p
             ON p.article_id = pu.article_id AND p.id = ?
           JOIN sentence s
             ON s.article_id = p.article_id AND s.paragraph_id = p.id AND s.ordinal = ?
          WHERE pu.paper_id = ? AND pu.id = ? AND pu.article_id IS NOT NULL`
      )
      .get(row.last_paragraph_id, row.last_sentence_index, paperId, row.last_unit_id) as
      | {
          unit_id: string
          article_id: string
          unit_label: string
          paragraph_ordinal: number
          sentence_text: string
        }
      | undefined

    if (found) {
      return {
        unitId: found.unit_id,
        articleId: found.article_id,
        unitLabel: found.unit_label,
        paragraphId: row.last_paragraph_id,
        paragraphOrdinal: found.paragraph_ordinal + 1,
        sentenceOrdinal: row.last_sentence_index + 1,
        sentenceText: found.sentence_text
      }
    }
  }

  // 非文章单元（如写作、听力、选词填空、翻译）只停驻在单元级位置。
  const unit = database
    .prepare(
      `SELECT id AS unit_id, article_id, label AS unit_label
         FROM paper_unit
        WHERE paper_id = ? AND id = ?`
    )
    .get(paperId, row.last_unit_id) as
    | { unit_id: string; article_id: string | null; unit_label: string }
    | undefined

  if (!unit) {
    return null
  }

  return {
    unitId: unit.unit_id,
    articleId: unit.article_id,
    unitLabel: unit.unit_label,
    paragraphId: '',
    paragraphOrdinal: 1,
    sentenceOrdinal: 1,
    sentenceText: ''
  }
}

function parseUnitSummaryCounts(contentJson: string | null): {
  questionCount: number
  wordBankCount: number
} {
  if (!contentJson) return { questionCount: 0, wordBankCount: 0 }
  try {
    const parsed = JSON.parse(contentJson) as Partial<PaperUnitContent>
    return {
      questionCount: Array.isArray(parsed.questions) ? parsed.questions.length : 0,
      wordBankCount: Array.isArray(parsed.wordBank) ? parsed.wordBank.length : 0
    }
  } catch {
    return { questionCount: 0, wordBankCount: 0 }
  }
}

/** 读取整卷详情；试卷不存在或卷内已无任何单元时返回 null。 */
export function readPaperDetail(database: AppDatabase, paperId: string): PaperDetail | null {
  const paper = database
    .prepare(
      `SELECT id, exam_type, exam_label, session_key, session_label,
              exam_set, set_label, title, last_opened_at,
              source_pdf, source_sha256, source_path, page_count
         FROM exam_paper
        WHERE id = ?`
    )
    .get(paperId) as
    | {
        id: string
        exam_type: string
        exam_label: string
        session_key: string
        session_label: string
        exam_set: number
        set_label: string
        title: string
        last_opened_at: string | null
        source_pdf: string | null
        source_sha256: string | null
        source_path: string | null
        page_count: number | null
      }
    | undefined
  if (!paper) {
    return null
  }

  const unitRows = database
    .prepare(
      `SELECT id, ordinal, unit_kind, part_label, label, status, article_id,
              page_start, page_end, content_json
         FROM paper_unit
        WHERE paper_id = ?
        ORDER BY ordinal ASC, id ASC`
    )
    .all(paperId) as {
    id: string
    ordinal: number
    unit_kind: string
    part_label: string | null
    label: string
    status: string | null
    article_id: string | null
    page_start: number | null
    page_end: number | null
    content_json: string | null
  }[]

  const rows = database
    .prepare(
      `${ARTICLE_SELECT}
       WHERE pu.paper_id = ?
       ORDER BY pu.ordinal ASC, pu.id ASC`
    )
    .all(paperId) as ArticleRow[]

  if (unitRows.length === 0 && rows.length === 0) {
    return null
  }

  const articles = rows.map((row) => toArticle(database, row))
  const units: PaperUnitSummary[] = unitRows.map((u) => {
    const counts = parseUnitSummaryCounts(u.content_json)
    return {
      unitId: u.id,
      ordinal: u.ordinal,
      unitKind: u.unit_kind as PaperUnitKind,
      partLabel: u.part_label ?? u.label,
      label: u.label,
      status: (u.status as PaperUnitStatus) ?? 'reliable',
      articleId: u.article_id,
      pageStart: u.page_start,
      pageEnd: u.page_end,
      questionCount: counts.questionCount,
      wordBankCount: counts.wordBankCount
    }
  })

  const reviewRows = database
    .prepare(
      `SELECT id, paper_id, unit_id, unit_label, kind, severity, scope,
              item_ref, reason, excerpt, region_json, source_pdf, source_sha256,
              source_path, created_at
         FROM paper_review_item
        WHERE paper_id = ?
        ORDER BY id ASC`
    )
    .all(paperId) as Array<{
    id: string
    paper_id: string
    unit_id: string | null
    unit_label: string
    kind: string
    severity: string
    scope: string
    item_ref: string | null
    reason: string
    excerpt: string
    region_json: string
    source_pdf: string
    source_sha256: string
    source_path: string | null
    created_at: string
  }>

  const reviewItems: PaperReviewItem[] = reviewRows.map((r) => {
    let region: PdfPageRegion = { page: 1, x: 0, y: 0, width: 1, height: 0.1 }
    try {
      region = JSON.parse(r.region_json) as PdfPageRegion
    } catch {
      // 保留默认页码区域兜底
    }
    return {
      id: r.id,
      paperId: r.paper_id,
      unitId: r.unit_id,
      unitLabel: r.unit_label,
      kind: r.kind as PdfAnomalyKind | 'excluded',
      severity: r.severity === 'quarantine' ? 'quarantine' : 'review',
      scope: (r.scope as PaperReviewScope) ?? 'unit',
      itemRef: r.item_ref,
      reason: r.reason,
      excerpt: r.excerpt,
      region,
      sourcePdf: r.source_pdf,
      sourceSha256: r.source_sha256,
      sourcePath: r.source_path,
      createdAt: r.created_at
    }
  })

  return {
    id: paper.id,
    examType: paper.exam_type,
    examLabel: paper.exam_label,
    sessionKey: paper.session_key,
    sessionLabel: paper.session_label,
    examSet: paper.exam_set,
    setLabel: paper.set_label,
    title: paper.title,
    unitCount: units.length,
    articleCount: articles.length,
    wordCount: articles.reduce((total, article) => total + article.wordCount, 0),
    lastOpenedAt: paper.last_opened_at,
    readingPoint: readPaperReadingPoint(database, paperId),
    units,
    articles,
    reviewItems,
    reviewItemCount: reviewItems.length,
    sourcePdf: paper.source_pdf,
    sourceSha256: paper.source_sha256,
    sourcePath: paper.source_path,
    pageCount: paper.page_count
  }
}

/** `source_entry_ids` 是保存时的来源词条 id 列表；读详情时按当前词条补主词形。 */
function readSourceWords(database: AppDatabase, raw: string | null): ArticleSourceWord[] {
  if (raw === null) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const value of parsed) {
    if (typeof value !== 'string' || value === '' || seen.has(value)) continue
    seen.add(value)
    ids.push(value)
  }
  return ids.map((entryId) => {
    const entry = database
      .prepare('SELECT main_form FROM word_entry WHERE id = ?')
      .get(entryId) as { main_form: string } | undefined
    return { entryId, mainForm: entry?.main_form ?? null }
  })
}

export function readArticleDetail(
  database: AppDatabase,
  articleId: string
): ArticleDetail | null {
  const row = readArticleRow(database, articleId)
  if (!row) {
    return null
  }

  const counted = database
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM paragraph WHERE article_id = ?) AS paragraphs,
         (SELECT COUNT(*) FROM sentence WHERE article_id = ?) AS sentences,
         (SELECT COUNT(DISTINCT es.entry_id) FROM entry_sentence es
           WHERE es.article_id = ?) AS word_entries,
         (SELECT COUNT(*) FROM entry_sentence es WHERE es.article_id = ?) AS collected_sentences`
    )
    .get(articleId, articleId, articleId, articleId) as {
    paragraphs: number
    sentences: number
    word_entries: number
    collected_sentences: number
  }

  return {
    ...toArticle(database, row),
    paragraphCount: counted.paragraphs,
    sentenceCount: counted.sentences,
    wordEntryCount: counted.word_entries,
    collectedSentenceCount: counted.collected_sentences,
    pages: formatPages(row.page_start, row.page_end),
    sourceWords: readSourceWords(database, row.source_entry_ids)
  }
}

function formatPages(start: number | null, end: number | null): string {
  if (start === null || end === null) {
    return ''
  }
  return start === end ? `第 ${start} 页` : `第 ${start}–${end} 页`
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 命中处前后各取一小段，尽量不切在半个词上。 */
function snippetAround(bodyText: string, pattern: string): string {
  const index = bodyText.toLowerCase().indexOf(pattern)
  if (index < 0) {
    return collapseWhitespace(bodyText.slice(0, 120))
  }
  const context = 48
  let start = Math.max(0, index - context)
  let end = Math.min(bodyText.length, index + pattern.length + context)
  if (start > 0) {
    const space = bodyText.indexOf(' ', start)
    if (space >= 0 && space < index) {
      start = space + 1
    }
  }
  if (end < bodyText.length) {
    const space = bodyText.lastIndexOf(' ', end)
    if (space > index + pattern.length) {
      end = space
    }
  }
  const prefix = start > 0 ? '…' : ''
  const suffix = end < bodyText.length ? '…' : ''
  return `${prefix}${collapseWhitespace(bodyText.slice(start, end))}${suffix}`
}

/**
 * 文章库搜索：同时匹配篇名与正文，返回命中处的一小段。通配符按字面处理。
 */
export function searchLibrary(database: AppDatabase, rawQuery: string): LibrarySearchResults {
  const query = rawQuery.trim()
  if (query === '') {
    return { query, results: [] }
  }
  const pattern = query.toLowerCase()

  const rows = database
    .prepare(
      `${ARTICLE_SELECT}
       WHERE instr(lower(a.title), ?) > 0 OR instr(lower(a.body_text), ?) > 0
       ORDER BY a.session_key DESC, a.ordinal ASC`
    )
    .all(pattern, pattern) as ArticleRow[]

  return {
    query,
    results: rows.map((row) => {
      const titleHit = row.title.toLowerCase().includes(pattern)
      return {
        article: toArticle(database, row),
        matched: titleHit ? 'title' : 'body',
        snippet: titleHit ? row.title : snippetAround(row.body_text, pattern)
      }
    })
  }
}

/**
 * 打开一篇文章：记下「最近打开」，首次打开时把位置停在第一句。
 * 阅读页之后会按真实阅读位置改写这两列。
 */
export function openArticle(
  database: AppDatabase,
  articleId: string,
  options: { now?: string } = {}
): { opened: boolean } {
  const row = database
    .prepare('SELECT id, last_paragraph_id FROM article WHERE id = ?')
    .get(articleId) as { id: string; last_paragraph_id: string | null } | undefined
  if (!row) {
    return { opened: false }
  }

  const now = options.now ?? new Date().toISOString()
  if (row.last_paragraph_id !== null) {
    database.prepare('UPDATE article SET last_opened_at = ? WHERE id = ?').run(now, articleId)
    return { opened: true }
  }

  const firstParagraph = database
    .prepare('SELECT id FROM paragraph WHERE article_id = ? ORDER BY ordinal LIMIT 1')
    .get(articleId) as { id: string } | undefined
  if (!firstParagraph) {
    database.prepare('UPDATE article SET last_opened_at = ? WHERE id = ?').run(now, articleId)
    return { opened: true }
  }

  database
    .prepare(
      `UPDATE article SET last_opened_at = ?, last_paragraph_id = ?, last_sentence_index = 0
       WHERE id = ?`
    )
    .run(now, firstParagraph.id, articleId)
  return { opened: true }
}

/**
 * 进入「本篇选词」即读完：写下完成时间，只写一次。
 * 只碰 completed_at——阅读位置、最近打开与本篇阅读设置都是各自的列，重读、滚动、
 * 改设置都不该被这一笔顺手改掉。文章不存在时什么都不写。
 */
export function markArticleCompleted(
  database: AppDatabase,
  articleId: string,
  options: { now?: string } = {}
): MarkArticleCompletedResult {
  const row = database
    .prepare('SELECT completed_at FROM article WHERE id = ?')
    .get(articleId) as { completed_at: string | null } | undefined
  if (!row) {
    return { status: 'missing' }
  }
  if (row.completed_at !== null) {
    return {
      status: 'completed',
      articleId,
      completedAt: row.completed_at,
      changed: false
    }
  }

  const now = options.now ?? new Date().toISOString()
  const updated = database
    .prepare('UPDATE article SET completed_at = ? WHERE id = ? AND completed_at IS NULL')
    .run(now, articleId)
  if (updated.changes === 0) {
    // 理论上只在并发写入时走到；以库里已经落下的那一份为准，不覆盖。
    const current = database
      .prepare('SELECT completed_at FROM article WHERE id = ?')
      .get(articleId) as { completed_at: string | null }
    if (current.completed_at !== null) {
      return {
        status: 'completed',
        articleId,
        completedAt: current.completed_at,
        changed: false
      }
    }
  }

  return { status: 'completed', articleId, completedAt: now, changed: true }
}

/**
 * 收回「已读完」：只把完成时间清空，阅读位置、最近打开、本篇阅读设置与已收原句
 * 都留在原处。重复调用是幂等的（changed:false），不写任何别的列。
 * 返回清掉之后的真实进度，界面据此回到「读到一半 / 未读」而不是自己猜。
 */
export function unmarkArticleCompleted(
  database: AppDatabase,
  articleId: string
): MarkArticleUncompletedResult {
  const row = database
    .prepare('SELECT completed_at FROM article WHERE id = ?')
    .get(articleId) as { completed_at: string | null } | undefined
  if (!row) {
    return { status: 'missing' }
  }

  const changed = row.completed_at !== null
  if (changed) {
    database
      .prepare('UPDATE article SET completed_at = NULL WHERE id = ? AND completed_at IS NOT NULL')
      .run(articleId)
  }

  const article = readArticleDetail(database, articleId)
  return {
    status: 'uncompleted',
    articleId,
    changed,
    progress: article?.progress ?? { state: 'unread', percent: 0 }
  }
}

/**
 * 上次读到的位置。段与句都用 1 起，句中文字一并带上，首页据此显示「上次停在哪」。
 * 位置指向的句子已经不在了（比如语料更新过）就当作没读过。
 */
export function readReadingPoint(
  database: AppDatabase,
  articleId: string
): ReadingPoint | null {
  const row = database
    .prepare(
      'SELECT last_paragraph_id, last_sentence_index FROM article WHERE id = ?'
    )
    .get(articleId) as
    | { last_paragraph_id: string | null; last_sentence_index: number | null }
    | undefined
  if (
    !row ||
    row.last_paragraph_id === null ||
    row.last_sentence_index === null
  ) {
    return null
  }

  const found = database
    .prepare(
      `SELECT p.ordinal AS paragraph_ordinal, s.text AS sentence_text
         FROM paragraph p
         JOIN sentence s
           ON s.article_id = p.article_id AND s.paragraph_id = p.id AND s.ordinal = ?
        WHERE p.article_id = ? AND p.id = ?`
    )
    .get(row.last_sentence_index, articleId, row.last_paragraph_id) as
    | { paragraph_ordinal: number; sentence_text: string }
    | undefined
  if (!found) {
    return null
  }
  return {
    paragraphId: row.last_paragraph_id,
    paragraphOrdinal: found.paragraph_ordinal + 1,
    sentenceOrdinal: row.last_sentence_index + 1,
    sentenceText: found.sentence_text
  }
}

/**
 * 最近打开过的文章：全局搜索空态与后续「最近」入口共用。
 * 与首页「继续阅读」不同，这里不排除已读完的篇目；按最后打开时间倒序。
 */
export function readRecentlyOpenedArticles(
  database: AppDatabase,
  limit: number
): LibraryArticle[] {
  const rows = database
    .prepare(
      `${ARTICLE_SELECT}
        WHERE a.last_opened_at IS NOT NULL
        ORDER BY a.last_opened_at DESC, a.rowid DESC
        LIMIT ?`
    )
    .all(limit) as ArticleRow[]
  return rows.map((row) => toArticle(database, row))
}

/**
 * 保存句里真实收下的表达。只认这一句的 entry_sentence：主词形与已收变体都不拿去
 * 全文猜，所以同一句里没被收的重复词不会被点亮；原句文字本身一个字都不改。
 */
function readHomeSentenceHighlights(
  database: AppDatabase,
  articleId: string,
  point: ReadingPoint | null
): HomeSentenceHighlight[] {
  if (point === null) return []
  const rows = database
    .prepare(
      `SELECT es.entry_id, we.main_form, es.surface, es.char_start, es.char_end,
              s.char_start AS sentence_start, s.text AS sentence_text
         FROM entry_sentence es
         JOIN word_entry we ON we.id = es.entry_id
         JOIN sentence s
           ON s.article_id = es.article_id
          AND s.paragraph_id = es.paragraph_id
          AND s.ordinal = es.sentence_ordinal
        WHERE es.article_id = ? AND es.paragraph_id = ? AND es.sentence_ordinal = ?
        ORDER BY es.char_start, es.char_end, es.id`
    )
    .all(articleId, point.paragraphId, point.sentenceOrdinal - 1) as {
    entry_id: string
    main_form: string
    surface: string
    char_start: number
    char_end: number
    sentence_start: number
    sentence_text: string
  }[]

  const highlights: HomeSentenceHighlight[] = []
  for (const row of rows) {
    if (row.sentence_text !== point.sentenceText) continue
    const start = row.char_start - row.sentence_start
    const end = row.char_end - row.sentence_start
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > row.sentence_text.length ||
      end <= start
    ) {
      continue
    }
    // 语料改过、区间与词形对不上时不猜，只跳过这一条脏数据。
    if (row.sentence_text.slice(start, end) !== row.surface) continue
    highlights.push({
      entryId: row.entry_id,
      mainForm: row.main_form,
      surface: row.surface,
      start,
      end
    })
  }
  return highlights
}

/**
 * 首页：文章库规模，最近打开、还没读完的那一篇，已读完篇数，以及真实的最近收集。
 * 「继续阅读」只挑没读完的：读完后它让位给更早打开的那一篇，全部读完才是 null。
 */
export function readHomeSummary(database: AppDatabase): HomeSummary {
  const totals = database
    .prepare(
      `SELECT COUNT(*) AS articles,
              COUNT(DISTINCT CASE WHEN source_type = 'ai' THEN NULL ELSE session_key END) AS sessions,
              (SELECT COUNT(DISTINCT pu.paper_id) FROM paper_unit pu WHERE pu.article_id IS NOT NULL) AS papers,
              (SELECT COUNT(*) FROM paper_unit pu WHERE pu.article_id IS NOT NULL) AS units,
              (SELECT COUNT(*) FROM article WHERE completed_at IS NOT NULL) AS completed
         FROM article`
    )
    .get() as { articles: number; sessions: number; papers: number; units: number; completed: number }

  const recent = database
    .prepare(
      `${ARTICLE_SELECT}
       WHERE a.last_opened_at IS NOT NULL AND a.completed_at IS NULL
       ORDER BY a.last_opened_at DESC
       LIMIT 1`
    )
    .get() as ArticleRow | undefined

  const lastReadPoint = recent === undefined ? null : readReadingPoint(database, recent.id)
  return {
    library: {
      articleCount: totals.articles,
      sessionCount: totals.sessions,
      paperCount: totals.papers,
      unitCount: totals.units
    },
    continueReading: recent
      ? {
          article: toArticle(database, recent),
          lastReadPoint,
          lastReadPointHighlights:
            readHomeSentenceHighlights(database, recent.id, lastReadPoint),
          articleEntries: readArticleEntryChips(database, recent.id)
        }
      : null,
    completedArticleCount: totals.completed,
    recentEntries: readRecentEntryChips(database),
    laterEntries: readLaterEntries(database)
  }
}

