import type { ImportFailure, ImportReport } from '../../shared/library'
import type { AppDatabase } from '../db/database'
import {
  readArticleTitleOverride,
  readDeletedArticleIds
} from '../library/article-marks'
import { derivePaperIdentity, preferredUnitOrdinal } from './paper-identity'
import { importBundledPapers } from './papers'
import {
  readCorpusArticle,
  readCorpusManifest,
  reasonOf,
  type CorpusArticle,
  type CorpusManifest
} from './source'

export type CorpusImportOptions = {
  /** 语料目录：manifest.json 与每篇 JSON 都在这里。 */
  directory: string
}

type ExistingArticle = {
  source_sha256: string
  last_paragraph_id: string | null
  last_sentence_index: number | null
}

type ExistingEntrySentence = {
  id: string
  paragraph_id: string
  sentence_ordinal: number
  surface: string
  char_start: number
  char_end: number
}

type PersistOutcome =
  | { status: 'imported' | 'updated' | 'skipped' }
  | { status: 'preserved'; reason: string }

/**
 * 把语料导入本机库。幂等：以文章 id 判重，内容哈希没变时仍会补全整卷与单元归属；
 * 哈希变了时先核对已收集原句的锚点，能原地安全更新的绝不先删旧段落导致原句级联消失；
 * 尚不能安全迁移的版本保留旧文并说明原因，任何失败整笔回滚。
 */
export function importCorpus(
  database: AppDatabase,
  options: CorpusImportOptions
): ImportReport {
  let manifest: CorpusManifest
  try {
    manifest = readCorpusManifest(options.directory)
  } catch (error) {
    return {
      total: 0,
      imported: 0,
      updated: 0,
      skipped: 0,
      failed: [{ id: 'manifest', reason: reasonOf(error) }]
    }
  }

  let imported = 0
  let updated = 0
  let skipped = 0
  const failed: ImportFailure[] = [...manifest.failed]
  // 用户在文章库里删掉的随包文章不会再被启动导入带回来；生成文章不走这条导入。
  const deleted = readDeletedArticleIds(database)

  for (const entry of manifest.entries) {
    if (deleted.has(entry.id)) {
      skipped += 1
      continue
    }

    let article: CorpusArticle
    try {
      article = readCorpusArticle(options.directory, entry)
    } catch (error) {
      failed.push({ id: entry.id, reason: reasonOf(error) })
      continue
    }

    try {
      const outcome = persist(database, article, entry.position)
      if (outcome.status === 'imported') {
        imported += 1
      } else if (outcome.status === 'updated') {
        updated += 1
      } else if (outcome.status === 'skipped') {
        skipped += 1
      } else if (outcome.status === 'preserved') {
        failed.push({ id: entry.id, reason: outcome.reason })
      }
    } catch (error) {
      failed.push({ id: entry.id, reason: `写入本机库失败：${reasonOf(error)}` })
    }
  }

  const papersOutcome = importBundledPapers(database, options.directory, deleted)
  failed.push(...papersOutcome.failed)

  return {
    total: manifest.entries.length + manifest.failed.length,
    imported,
    updated,
    skipped,
    failed
  }
}

/**
 * 重写这篇文章的段落之后，原来的阅读位置可能已经不存在了：句子还在就留着，
 * 不在了就清空，等阅读页重新写。
 */
function keptReadingPoint(
  existing: ExistingArticle,
  article: CorpusArticle
): { paragraphId: string; sentenceIndex: number } | null {
  if (existing.last_paragraph_id === null || existing.last_sentence_index === null) {
    return null
  }
  const paragraph = article.paragraphs.find(
    (candidate) => candidate.id === existing.last_paragraph_id
  )
  if (!paragraph || existing.last_sentence_index >= paragraph.sentences.length) {
    return null
  }
  return {
    paragraphId: existing.last_paragraph_id,
    sentenceIndex: existing.last_sentence_index
  }
}

/**
 * 检查新版本文章是否能无损承接这篇已收集的所有原句。
 * 只要有一条原句的段落、句序、字符区间或词形对不上，就拒绝原地覆盖，保留旧文。
 */
function countIncompatibleCollectedSentences(
  database: AppDatabase,
  article: CorpusArticle
): number {
  const rows = database
    .prepare(
      `SELECT id, paragraph_id, sentence_ordinal, surface, char_start, char_end
         FROM entry_sentence
        WHERE article_id = ?`
    )
    .all(article.id) as ExistingEntrySentence[]

  if (rows.length === 0) {
    return 0
  }

  const paragraphsById = new Map(article.paragraphs.map((paragraph) => [paragraph.id, paragraph]))
  let incompatible = 0
  for (const row of rows) {
    const paragraph = paragraphsById.get(row.paragraph_id)
    if (!paragraph) {
      incompatible += 1
      continue
    }
    const sentence = paragraph.sentences[row.sentence_ordinal]
    if (!sentence) {
      incompatible += 1
      continue
    }
    if (
      row.char_start < sentence.start ||
      row.char_end > sentence.end ||
      paragraph.text.slice(row.char_start, row.char_end) !== row.surface
    ) {
      incompatible += 1
    }
  }
  return incompatible
}

/**
 * 确保这篇真题文章在 exam_paper 与 paper_unit 中有稳定归属。
 * 即使源 PDF 哈希未变，也可安全补入整卷与单元结构，不改动文章正文或阅读位置。
 */
function ensurePaperAndUnit(
  database: AppDatabase,
  article: CorpusArticle,
  articleOrdinal: number,
  options: { updatePaperMeta?: boolean } = {}
): void {
  const paper = derivePaperIdentity({
    articleId: article.id,
    sessionKey: article.sessionKey,
    sessionLabel: article.sessionLabel,
    examSet: article.examSet,
    setLabel: article.setLabel
  })

  if (options.updatePaperMeta) {
    database
      .prepare(
        `INSERT INTO exam_paper (
           id, exam_type, exam_label, session_key, session_label,
           exam_year, exam_month, exam_set, set_label, title,
           source_pdf, source_sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           exam_type = excluded.exam_type,
           exam_label = excluded.exam_label,
           session_key = excluded.session_key,
           session_label = excluded.session_label,
           exam_year = excluded.exam_year,
           exam_month = excluded.exam_month,
           exam_set = excluded.exam_set,
           set_label = excluded.set_label,
           title = excluded.title,
           source_pdf = excluded.source_pdf,
           source_sha256 = excluded.source_sha256`
      )
      .run(
        paper.paperId,
        paper.examType,
        paper.examLabel,
        article.sessionKey,
        article.sessionLabel,
        article.examYear,
        article.examMonth,
        article.examSet,
        article.setLabel,
        paper.title,
        article.sourcePdf,
        article.sha256
      )
  } else {
    database
      .prepare(
        `INSERT OR IGNORE INTO exam_paper (
           id, exam_type, exam_label, session_key, session_label,
           exam_year, exam_month, exam_set, set_label, title,
           source_pdf, source_sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        paper.paperId,
        paper.examType,
        paper.examLabel,
        article.sessionKey,
        article.sessionLabel,
        article.examYear,
        article.examMonth,
        article.examSet,
        article.setLabel,
        paper.title,
        article.sourcePdf,
        article.sha256
      )
  }

  const existingUnit = database
    .prepare('SELECT id, ordinal, manual_override FROM paper_unit WHERE id = ?')
    .get(article.id) as { id: string; ordinal: number; manual_override?: number } | undefined

  if (existingUnit) {
    if (existingUnit.manual_override === 1) {
      return
    }
    database
      .prepare(
        `UPDATE paper_unit
            SET paper_id = ?, unit_kind = ?, label = ?, article_id = ?, page_start = ?, page_end = ?
          WHERE id = ?`
      )
      .run(
        paper.paperId,
        article.kind,
        article.kindLabel,
        article.id,
        article.pageStart,
        article.pageEnd,
        article.id
      )
    return
  }

  const usedRows = database
    .prepare('SELECT ordinal FROM paper_unit WHERE paper_id = ?')
    .all(paper.paperId) as { ordinal: number }[]
  const used = new Set(usedRows.map((row) => row.ordinal))
  let unitOrdinal = preferredUnitOrdinal(article.kind, article.kindLabel, articleOrdinal)
  while (used.has(unitOrdinal)) {
    unitOrdinal += 1
  }

  database
    .prepare(
      `INSERT INTO paper_unit (
         id, paper_id, unit_kind, label, ordinal, article_id, page_start, page_end
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      article.id,
      paper.paperId,
      article.kind,
      article.kindLabel,
      unitOrdinal,
      article.id,
      article.pageStart,
      article.pageEnd
    )
}

function persist(
  database: AppDatabase,
  article: CorpusArticle,
  ordinal: number
): PersistOutcome {
  const existing = database
    .prepare(
      `SELECT source_sha256, last_paragraph_id, last_sentence_index FROM article WHERE id = ?`
    )
    .get(article.id) as ExistingArticle | undefined

  if (existing && existing.source_sha256 === article.sha256) {
    // 源 PDF 哈希未变时也要补入缺失的整卷与单元结构，不重写正文、不改阅读状态。
    database.transaction(() => {
      ensurePaperAndUnit(database, article, ordinal)
    })()
    return { status: 'skipped' }
  }

  if (existing) {
    // 已人工确认的修正不能被随包刷新悄悄覆盖：保留旧文，只补齐卷与单元归属。
    const manual = database
      .prepare(
        `SELECT 1 AS ok FROM paper_unit
          WHERE (article_id = ? OR id = ?) AND manual_override = 1
          LIMIT 1`
      )
      .get(article.id, article.id)
    if (manual) {
      database.transaction(() => {
        ensurePaperAndUnit(database, article, ordinal)
      })()
      return {
        status: 'preserved',
        reason: '这一篇已有人工确认的校对，随包刷新保留本机修正，不覆盖正文'
      }
    }

    const incompatible = countIncompatibleCollectedSentences(database, article)
    if (incompatible > 0) {
      // 尚不能安全迁移的版本保留旧文并说明原因，同时确保旧文仍有卷内归属。
      database.transaction(() => {
        ensurePaperAndUnit(database, article, ordinal)
      })()
      return {
        status: 'preserved',
        reason: `新版本正文改动会影响已收集的 ${incompatible} 条原句，已保留旧文，暂不自动覆盖`
      }
    }
  }

  // 用户在文章库里改过显示名时，语料刷新仍沿用那个名字。
  const title = readArticleTitleOverride(database, article.id) ?? article.title

  const write = database.transaction(() => {
    if (existing) {
      const readingPoint = keptReadingPoint(existing, article)
      database
        .prepare(
          `UPDATE article SET
             title = ?, kind = ?, kind_label = ?, session_key = ?, session_label = ?,
             set_label = ?, exam_year = ?, exam_month = ?, exam_set = ?, word_count = ?,
             body_text = ?, source_pdf = ?, source_sha256 = ?, page_start = ?, page_end = ?,
             ordinal = ?, last_paragraph_id = ?, last_sentence_index = ?
           WHERE id = ?`
        )
        .run(
          title,
          article.kind,
          article.kindLabel,
          article.sessionKey,
          article.sessionLabel,
          article.setLabel,
          article.examYear,
          article.examMonth,
          article.examSet,
          article.wordCount,
          article.bodyText,
          article.sourcePdf,
          article.sha256,
          article.pageStart,
          article.pageEnd,
          ordinal,
          readingPoint?.paragraphId ?? null,
          readingPoint?.sentenceIndex ?? null,
          article.id
        )
    } else {
      database
        .prepare(
          `INSERT INTO article (
             id, title, kind, kind_label, session_key, session_label, set_label,
             exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
             source_sha256, page_start, page_end, ordinal
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          article.id,
          title,
          article.kind,
          article.kindLabel,
          article.sessionKey,
          article.sessionLabel,
          article.setLabel,
          article.examYear,
          article.examMonth,
          article.examSet,
          article.wordCount,
          article.bodyText,
          article.sourcePdf,
          article.sha256,
          article.pageStart,
          article.pageEnd,
          ordinal
        )
    }

    // 原地更新段落与句子，绝不先 DELETE FROM paragraph 导致 entry_sentence 级联消失。
    const upsertParagraph = database.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (article_id, id) DO UPDATE SET
         ordinal = excluded.ordinal,
         text = excluded.text,
         page_start = excluded.page_start,
         page_end = excluded.page_end`
    )
    const upsertSentence = database.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (article_id, paragraph_id, ordinal) DO UPDATE SET
         text = excluded.text,
         char_start = excluded.char_start,
         char_end = excluded.char_end,
         page = excluded.page`
    )

    const newParagraphIds = new Set<string>()
    for (const paragraph of article.paragraphs) {
      newParagraphIds.add(paragraph.id)
      upsertParagraph.run(
        article.id,
        paragraph.id,
        paragraph.ordinal,
        paragraph.text,
        paragraph.pageStart,
        paragraph.pageEnd
      )
      for (const sentence of paragraph.sentences) {
        upsertSentence.run(
          article.id,
          paragraph.id,
          sentence.ordinal,
          sentence.text,
          sentence.start,
          sentence.end,
          sentence.page
        )
      }
      if (existing) {
        database
          .prepare(
            'DELETE FROM sentence WHERE article_id = ? AND paragraph_id = ? AND ordinal >= ?'
          )
          .run(article.id, paragraph.id, paragraph.sentences.length)
      }
    }

    if (existing) {
      const existingParagraphs = database
        .prepare('SELECT id FROM paragraph WHERE article_id = ?')
        .all(article.id) as { id: string }[]
      const deleteParagraph = database.prepare(
        'DELETE FROM paragraph WHERE article_id = ? AND id = ?'
      )
      for (const row of existingParagraphs) {
        if (!newParagraphIds.has(row.id)) {
          deleteParagraph.run(article.id, row.id)
        }
      }
      database.prepare('DELETE FROM annotation WHERE article_id = ?').run(article.id)
    }

    const insertAnnotation = database.prepare(
      `INSERT INTO annotation (
         article_id, paragraph_id, sentence_ordinal, ordinal, surface, gloss, char_start, char_end
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const annotation of article.annotations) {
      insertAnnotation.run(
        article.id,
        annotation.paragraphId,
        annotation.sentenceOrdinal,
        annotation.ordinal,
        annotation.surface,
        annotation.gloss,
        annotation.start,
        annotation.end
      )
    }

    ensurePaperAndUnit(database, article, ordinal, { updatePaperMeta: true })
  })

  write()
  return { status: existing ? 'updated' : 'imported' }
}
