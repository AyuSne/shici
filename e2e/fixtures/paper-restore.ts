import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { importCorpus } from '../../src/main/corpus/import'
import { openDatabase } from '../../src/main/db/database'
import { migrate } from '../../src/main/db/migrations'
import { createLearningNote } from '../../src/main/entries/notes'
import { resolveRequestedTarget } from '../../src/main/entries/paper-sources'
import { collectPaperSelection, collectSelection } from '../../src/main/entries/queries'
import {
  deleteArticle,
  readArticleDeletionPreview,
  renameArticle
} from '../../src/main/library/articles'
import { markArticleCompleted } from '../../src/main/library/queries'
import { readPaperUnitPanel, savePaperReadingPoint } from '../../src/main/reading/queries'
import { databasePath } from './database'

/**
 * 备份恢复验收的 A / B 两本资料库：
 * 同一套随包试卷，用改名、删文、人工校对标记、待核对项、正文与卷面收词、学习内容
 * 和阅读位置拉开差别。恢复后逐项回查，才能看出有没有把 A 的状态带进 B。
 */

const BUNDLED_CORPUS = resolve(process.cwd(), 'docs/corpus')

export const PAPER_ID = 'cet6-2026-06-s1'
export const ARTICLE_ID = 'cet6-2026-06-s1-c1'

export type Variant = 'A' | 'B'

export type VariantSeed = {
  /** 这篇被改名，用来验证自定义篇名随备份往返。 */
  renamedTitle: string
  /** 这篇被主动删除，用来验证删除标记不会在恢复后复活。 */
  deletedArticleId: string
  /** 非文章单元的显示名，用来验证人工校对标记随备份往返。 */
  writingLabel: string
  /** 待核对项原因，用来验证进度与核对依据随备份往返。 */
  reviewReason: string
  /** 学习内容正文，用来验证词条与学习关联随备份往返。 */
  note: string
  /** 卷面出处：A 收正文与选项两处，B 只收正文一处。 */
  collectOption: boolean
  /** A 库留一条待重新关联的旧原句快照，验证它随备份恢复且不混进 B。 */
  pendingSnapshot: boolean
}

const VARIANTS: Record<Variant, VariantSeed> = {
  A: {
    renamedTitle: 'A 库精读 · 社交媒体与青少年',
    deletedArticleId: 'cet6-2026-06-s1-c2',
    writingLabel: '写作（A 库人工校对）',
    reviewReason: 'A 库待核对：第 47 题 A 项在原页上缺失，先收可靠部分。',
    note: 'A 库的学习内容：这里的 harassment 指社交媒体上的骚扰。',
    collectOption: true,
    pendingSnapshot: true
  },
  B: {
    renamedTitle: 'B 库精读 · 社交媒体与青少年',
    deletedArticleId: 'cet6-2026-06-s1-b',
    writingLabel: '写作（B 库人工校对）',
    reviewReason: 'B 库待核对：题号顺序与版面不一致。',
    note: 'B 库的学习内容：先记下这个词在原文里的语境。',
    collectOption: false,
    pendingSnapshot: false
  }
}

export function variantSeed(variant: Variant): VariantSeed {
  return VARIANTS[variant]
}

export type SourceFile = {
  filePath: string
  sha256: string
}

/** 在正文里找一处词：先定位它所在的句，再换算成段内区间。 */
function collectArticleWord(
  database: ReturnType<typeof openDatabase>,
  articleId: string,
  needle: string,
  now: string
): string {
  const rows = database
    .prepare(
      `SELECT paragraph_id, ordinal, text, char_start
         FROM sentence WHERE article_id = ? ORDER BY paragraph_id, ordinal`
    )
    .all(articleId) as {
    paragraph_id: string
    ordinal: number
    text: string
    char_start: number
  }[]
  for (const row of rows) {
    const index = row.text.indexOf(needle)
    if (index < 0) continue
    const result = collectSelection(
      database,
      {
        articleId,
        paragraphId: row.paragraph_id,
        sentenceOrdinal: row.ordinal,
        start: row.char_start + index,
        end: row.char_start + index + needle.length
      },
      { now }
    )
    if (result.status === 'rejected') {
      throw new Error(`正文没收下 ${needle}：${result.reason}`)
    }
    return result.entry.id
  }
  throw new Error(`正文里找不到 ${needle}`)
}

/** 在第 47 题 A 项里收一处；文字从真实单元负载里取，不手抄。 */
function collectOptionWord(
  database: ReturnType<typeof openDatabase>,
  needle: string,
  now: string
): void {
  const unit = readPaperUnitPanel(database, { paperId: PAPER_ID, unitId: ARTICLE_ID })
  if (unit === null) throw new Error('没有仔细阅读 Passage One 单元')
  const target = {
    kind: 'option' as const,
    questionId: 'q-2',
    optionId: `${ARTICLE_ID}:q-2:A`
  }
  const resolved = resolveRequestedTarget(unit.content, target)
  if (resolved === null) throw new Error('没有第 47 题 A 项')
  const start = resolved.text.indexOf(needle)
  if (start < 0) throw new Error(`选项里找不到 ${needle}`)
  const result = collectPaperSelection(
    database,
    { paperId: PAPER_ID, unitId: ARTICLE_ID, target, start, end: start + needle.length },
    { now }
  )
  if (result.status === 'rejected') {
    throw new Error(`卷面没收下 ${needle}：${result.reason}`)
  }
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export function sourceHash(filePath: string): string {
  return hashFile(filePath)
}

/**
 * 造一本可备份的资料库。`source` 只把本机 PDF 的路径与指纹记进库，
 * 原始文件仍留在原处，绝不复制进资料库。
 */
export function seedPaperVariant(
  userDataDirectory: string,
  variant: Variant,
  options: { source?: SourceFile; reviewPage?: number } = {}
): VariantSeed {
  const seed = VARIANTS[variant]
  const source = options.source
  const reviewPage = options.reviewPage ?? 7
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    migrate(database)
    importCorpus(database, { directory: BUNDLED_CORPUS })

    // 1. 改名与删除：恢复后要原样回来，已删的正文不复活。
    const renamed = renameArticle(database, {
      articleId: ARTICLE_ID,
      title: seed.renamedTitle
    })
    if (renamed.status !== 'renamed') throw new Error('改名没有成功')
    const deletion = readArticleDeletionPreview(database, seed.deletedArticleId)
    if (deletion === null) throw new Error('没有删除预览')
    const deleted = deleteArticle(database, {
      articleId: seed.deletedArticleId,
      confirmed: deletion
    })
    if (deleted.status !== 'deleted') throw new Error('删除没有成功')

    // 2. 人工校对标记：只写卷内单元显示名，模拟已确认的修正。
    database
      .prepare('UPDATE paper_unit SET label = ?, manual_override = 1 WHERE id = ?')
      .run(seed.writingLabel, `${PAPER_ID}-writing`)

    // 3. 正文一段、选项一处（A 库）与学习内容。
    const entryId = collectArticleWord(
      database,
      ARTICLE_ID,
      'harassment',
      '2026-12-13T00:05:00.000Z'
    )
    if (seed.collectOption) {
      collectOptionWord(database, 'harassment', '2026-12-13T00:06:00.000Z')
    }
    createLearningNote(
      database,
      { entryId, body: seed.note },
      { now: '2026-12-13T00:07:00.000Z' }
    )
    // 已读完状态也随库走；撤回回调迟到时不能把另一本库的已读完清掉。
    markArticleCompleted(database, ARTICLE_ID)
    if (seed.pendingSnapshot) {
      const sourceText = 'More than a third of depressed girls have experienced online harassment.'
      database
        .prepare(
          `INSERT INTO entry_source_pending (
             id, entry_id, kind, surface, char_start, char_end, source_text, source_label,
             source_page, collected_at, reason, message, candidates_json, source_pdf,
             source_sha256, source_version, paper_id, unit_id, article_id, paragraph_id,
             sentence_ordinal, target_kind, target_id, source_key, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `${PAPER_ID}:pending:${variant}`,
          entryId,
          'sentence',
          'harassment',
          0,
          'harassment'.length,
          sourceText,
          '仔细阅读 Passage One · 第 2 段',
          7,
          '2026-12-12T23:00:00.000Z',
          'changed',
          '所选词所在的原文已经变化，旧原句与范围保留，等待人工重新关联。',
          '[]',
          'acceptance-source.pdf',
          '.'.repeat(64),
          1,
          PAPER_ID,
          ARTICLE_ID,
          ARTICLE_ID,
          '2',
          0,
          null,
          null,
          null,
          '2026-12-12T23:01:00.000Z'
        )
    }

    // 4. 整卷阅读位置：恢复后回到同一段、同一句。
    savePaperReadingPoint(
      database,
      { paperId: PAPER_ID, unitId: ARTICLE_ID, paragraphId: '2', sentenceOrdinal: 0 },
      { now: '2026-12-13T00:08:00.000Z' }
    )

    // 5. 待核对项：原因、原页区域与来源随库走，恢复后仍在对应试卷里。
    if (source !== undefined) {
      database
        .prepare(
          `UPDATE exam_paper
              SET source_pdf = ?, source_sha256 = ?, source_path = ?, page_count = ?
            WHERE id = ?`
        )
        .run('acceptance-source.pdf', source.sha256, source.filePath, 5, PAPER_ID)
    }
    database
      .prepare(
        `INSERT INTO paper_review_item (
           id, paper_id, unit_id, unit_label, kind, severity, scope, item_ref,
           reason, excerpt, region_json, source_pdf, source_sha256, source_path, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `${PAPER_ID}:rev:${variant}`,
        PAPER_ID,
        ARTICLE_ID,
        '仔细阅读 Passage One',
        'missing-option',
        'review',
        'question',
        '第 47 题',
        seed.reviewReason,
        'The more frequently they interact on social media, the more they experience harassment.',
        JSON.stringify({ page: reviewPage, x: 0.08, y: 0.2, width: 0.84, height: 0.12 }),
        'acceptance-source.pdf',
        source?.sha256 ?? '.'.repeat(64),
        source?.filePath ?? null,
        '2026-12-13T00:09:00.000Z'
      )

    return seed
  } finally {
    database.close()
  }
}
