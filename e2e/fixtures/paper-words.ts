import { resolve } from 'node:path'
import { importCorpus } from '../../src/main/corpus/import'
import { openDatabase } from '../../src/main/db/database'
import { migrate } from '../../src/main/db/migrations'
import { resolveRequestedTarget } from '../../src/main/entries/paper-sources'
import { collectPaperSelection, collectSelection } from '../../src/main/entries/queries'
import { readPaperUnitPanel } from '../../src/main/reading/queries'
import type { PaperTextTarget } from '../../src/shared/entries'
import { databasePath } from './database'

/**
 * 集中整理的 E2E 前置：先用真实导入路径建好 21 套随包资料，再分别按
 * 「正文某一句里的词」与「卷面某个稳定目标里的词」收下记录。
 * 时间由用例显式给出，用来验证同一词条先后顺序与「旧内容不自动算已整理」。
 */
export type SeedArticleWord = {
  articleId: string
  needle: string
  at?: string
}

export type SeedPaperWord = {
  paperId: string
  unitId: string
  target: PaperTextTarget
  needle: string
  at?: string
}

export type SeedWordsOptions = {
  articleWords?: readonly SeedArticleWord[]
  paperWords?: readonly SeedPaperWord[]
}

const BUNDLED_CORPUS = resolve(process.cwd(), 'docs/corpus')

/** 在正文里找一处词：先定位它所在的句，再换算成段内区间。 */
function collectArticleWord(
  database: ReturnType<typeof openDatabase>,
  pick: SeedArticleWord,
  now: string
): void {
  const rows = database
    .prepare(
      `SELECT paragraph_id, ordinal, text, char_start
         FROM sentence WHERE article_id = ? ORDER BY paragraph_id, ordinal`
    )
    .all(pick.articleId) as {
    paragraph_id: string
    ordinal: number
    text: string
    char_start: number
  }[]
  for (const row of rows) {
    const index = row.text.indexOf(pick.needle)
    if (index < 0) continue
    const result = collectSelection(
      database,
      {
        articleId: pick.articleId,
        paragraphId: row.paragraph_id,
        sentenceOrdinal: row.ordinal,
        start: row.char_start + index,
        end: row.char_start + index + pick.needle.length
      },
      { now }
    )
    if (result.status === 'rejected') {
      throw new Error(`正文没收下 ${pick.needle}：${result.reason}`)
    }
    return
  }
  throw new Error(`正文里找不到 ${pick.needle}`)
}

/** 在卷面一个稳定目标里收一处；文字从真实单元负载里取，不手抄。 */
function collectPaperWord(
  database: ReturnType<typeof openDatabase>,
  pick: SeedPaperWord,
  now: string
): void {
  const unit = readPaperUnitPanel(database, { paperId: pick.paperId, unitId: pick.unitId })
  if (unit === null) throw new Error(`没有单元 ${pick.unitId}`)
  const resolved = resolveRequestedTarget(unit.content, pick.target)
  if (resolved === null) throw new Error(`卷面目标不在 ${pick.unitId}：${pick.needle}`)
  const start = resolved.text.indexOf(pick.needle)
  if (start < 0) throw new Error(`卷面目标里找不到 ${pick.needle}`)
  const result = collectPaperSelection(
    database,
    {
      paperId: pick.paperId,
      unitId: pick.unitId,
      target: pick.target,
      start,
      end: start + pick.needle.length
    },
    { now }
  )
  if (result.status === 'rejected') {
    throw new Error(`卷面没收下 ${pick.needle}：${result.reason}`)
  }
}

export function seedWords(userDataDirectory: string, options: SeedWordsOptions): void {
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    migrate(database)
    importCorpus(database, { directory: BUNDLED_CORPUS })
    let index = 0
    const nextTime = (at: string | undefined): string =>
      at ?? new Date(Date.UTC(2026, 10, 18, 8, index++ * 5)).toISOString()
    for (const pick of options.articleWords ?? []) {
      collectArticleWord(database, pick, nextTime(pick.at))
    }
    for (const pick of options.paperWords ?? []) {
      collectPaperWord(database, pick, nextTime(pick.at))
    }
  } finally {
    database.close()
  }
}
