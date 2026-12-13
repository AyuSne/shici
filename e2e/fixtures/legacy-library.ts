import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/db/database'
import { migrate, migrations } from '../../src/main/db/migrations'
import { collectSelection } from '../../src/main/entries/queries'
import { renameArticle } from '../../src/main/library/articles'
import { databasePath } from './database'

/**
 * 一份停在 schema v15 的旧资料库：只有 63 篇正文时代的一篇文章、一次收词与
 * 一个自定义篇名。打包产物首次启动时应原地升到最新 schema、补齐 21 套完整试卷，
 * 同时保留这些学习记录。
 */
export const LEGACY_ARTICLE_ID = 'cet6-2026-06-s1-c1'
export const LEGACY_TITLE = '旧库自定义精读标题'

export function seedLegacyCorpusLibrary(userDataDirectory: string): void {
  mkdirSync(userDataDirectory, { recursive: true })
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    migrate(database, { migrations: migrations.filter((migration) => migration.version <= 15) })
    const corpusDirectory = join(process.cwd(), 'docs', 'corpus')
    const manifest = JSON.parse(
      readFileSync(join(corpusDirectory, 'manifest.json'), 'utf8')
    ) as { articles: Array<{ id: string; file: string }> }
    const entry = manifest.articles.find((article) => article.id === LEGACY_ARTICLE_ID)
    if (entry === undefined) throw new Error(`语料清单里没有 ${LEGACY_ARTICLE_ID}`)
    const raw = JSON.parse(readFileSync(join(corpusDirectory, entry.file), 'utf8')) as {
      id: string
      label: string
      source: {
        year: number
        month: number
        set: number
        kind: string
        pdf: string
        sha256: string
        pages: [number, number]
      }
      paragraphs: Array<{
        id: string
        text: string
        page_start: number
        page_end: number
        sentences: Array<{ text: string; start: number; end: number; page: number }>
      }>
      stats: { words: number }
    }

    const month = String(raw.source.month).padStart(2, '0')
    const kindLabel = raw.label.split(' · ').pop() ?? '仔细阅读'
    database
      .prepare(
        `INSERT INTO article (
           id, title, kind, kind_label, session_key, session_label, set_label,
           exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
           source_sha256, page_start, page_end, ordinal
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        raw.id,
        LEGACY_TITLE,
        raw.source.kind,
        kindLabel,
        `${raw.source.year}-${month}`,
        `${raw.source.year}年${raw.source.month}月`,
        `第${raw.source.set}套`,
        raw.source.year,
        raw.source.month,
        raw.source.set,
        raw.stats.words,
        raw.paragraphs.map((paragraph) => paragraph.text).join('\n\n'),
        raw.source.pdf,
        raw.source.sha256,
        raw.source.pages[0],
        raw.source.pages[1],
        0
      )
    for (const [index, paragraph] of raw.paragraphs.entries()) {
      database
        .prepare(
          `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          raw.id,
          paragraph.id,
          index,
          paragraph.text,
          paragraph.page_start,
          paragraph.page_end
        )
      for (const [ordinal, sentence] of paragraph.sentences.entries()) {
        database
          .prepare(
            `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            raw.id,
            paragraph.id,
            ordinal,
            sentence.text,
            sentence.start,
            sentence.end,
            sentence.page
          )
      }
    }

    // 收下正文里的 harassment：升级与随包补全后仍是一条原句。
    const target = database
      .prepare(
        `SELECT paragraph_id, ordinal, text, char_start
           FROM sentence WHERE article_id = ? AND text LIKE '%harassment%'
           ORDER BY paragraph_id, ordinal LIMIT 1`
      )
      .get(LEGACY_ARTICLE_ID) as
      | { paragraph_id: string; ordinal: number; text: string; char_start: number }
      | undefined
    if (target === undefined) throw new Error('旧库文章里没有 harassment')
    const index = target.text.indexOf('harassment')
    const collected = collectSelection(database, {
      articleId: LEGACY_ARTICLE_ID,
      paragraphId: target.paragraph_id,
      sentenceOrdinal: target.ordinal,
      start: target.char_start + index,
      end: target.char_start + index + 'harassment'.length
    })
    if (collected.status === 'rejected') throw new Error('旧库收词没有成功')
    renameArticle(database, { articleId: LEGACY_ARTICLE_ID, title: LEGACY_TITLE })

    // 夹具先收成单文件，避免 -wal 残留影响打包产物首次打开。
    database.pragma('journal_mode = DELETE')
  } finally {
    database.close()
  }
}
