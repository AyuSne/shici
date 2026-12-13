import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureArticle, writeCorpusDirectory } from '../../testing/corpus-fixture'
import { importCorpus } from '../corpus/import'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { readPaperDetail } from '../library/queries'
import { createLearningNote, updateLearningNote } from './notes'
import type {
  CollectPaperSelectionRequest,
  CollectPaperSelectionResult,
  CollectSelectionResult
} from '../../shared/entries'
import { collectPaperSelection, collectSelection } from './queries'
import { readWordsView } from './words-view'

const T0 = '2026-11-18T08:00:00.000Z'
const T1 = '2026-11-18T08:05:00.000Z'
const T2 = '2026-11-18T08:10:00.000Z'
const T3 = '2026-11-18T08:15:00.000Z'

const paperId = 'cet6-2026-06-s1'
const readingUnitId = 'cet6-2026-06-s1-c1'
const optionText =
  'The more frequently they interact on social media, the more they experience harassment.'

let directory: string
let database: AppDatabase

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'english-learning-words-view-'))
  database = openDatabase(join(directory, 'test.db'))
  migrate(database)
  importCorpus(database, { directory: resolve(process.cwd(), 'docs/corpus') })
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** 在正文里收一个词：先找到它所在的那一句，再按句内偏移换算成段内区间。 */
function collectBodyWord(
  articleId: string,
  word: string,
  now = T0
): Extract<CollectSelectionResult, { status: 'collected' | 'duplicate' }> {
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
    const index = row.text.indexOf(word)
    if (index < 0) continue
    const result = collectSelection(
      database,
      {
        articleId,
        paragraphId: row.paragraph_id,
        sentenceOrdinal: row.ordinal,
        start: row.char_start + index,
        end: row.char_start + index + word.length
      },
      { now }
    )
    if (result.status === 'rejected') throw new Error(`正文没收下 ${word}：${result.reason}`)
    return result
  }
  throw new Error(`正文里找不到 ${word}`)
}

/** 在卷面文字里收一处；按第一次出现的位置算区间。 */
function collectPaperWord(
  unitId: string,
  target: CollectPaperSelectionRequest['target'],
  text: string,
  word: string,
  now = T0
): Extract<CollectPaperSelectionResult, { status: 'collected' | 'duplicate' }> {
  const start = text.indexOf(word)
  if (start < 0) throw new Error(`卷面文字里找不到 ${word}`)
  const result = collectPaperSelection(
    database,
    {
      paperId,
      unitId,
      target,
      start,
      end: start + word.length
    },
    { now }
  )
  if (result.status === 'rejected') throw new Error(`卷面没收下 ${word}：${result.reason}`)
  return result
}

const harassmentOption: CollectPaperSelectionRequest['target'] = {
  kind: 'option',
  questionId: `${readingUnitId}:q-2`,
  optionId: `${readingUnitId}:q-2:A`
}

function collectHarassmentPair() {
  const body = collectBodyWord(`${readingUnitId}`, 'harassment', T0)
  const option = collectPaperWord(
    readingUnitId,
    harassmentOption,
    optionText,
    'harassment',
    T1
  )
  return { body, option }
}

describe('readWordsView 本卷', () => {
  it('按章节与卷面真实顺序排；正文在题目之前，词条去重、处数不去重', () => {
    const { body, option } = collectHarassmentPair()

    const view = readWordsView(database, { paperId })

    expect(view).not.toBeNull()
    if (view === null) return
    expect(view.paper).toMatchObject({ id: paperId })
    // 从整卷进入也会先认下一篇文章，切到「本篇」时不用再读一次。
    expect(view.article).toMatchObject({ id: readingUnitId })
    expect(view.defaultArticleId).toBe(readingUnitId)
    expect(view.counts.paper).toEqual({ entryCount: 1, occurrenceCount: 2 })
    expect(view.counts.article).toEqual({ entryCount: 1, occurrenceCount: 2 })

    const detail = readPaperDetail(database, paperId)
    expect(detail).not.toBeNull()
    const expectedUnits = (detail?.units ?? [])
      .filter((unit) => unit.unitId === readingUnitId)
      .map((unit) => unit.unitId)
    expect(view.units.map((unit) => unit.unitId)).toEqual(expectedUnits)

    const unit = view.units[0]
    expect(unit?.ordinal).toBe(
      (detail?.units.find((candidate) => candidate.unitId === readingUnitId)?.ordinal ?? 0) + 1
    )
    expect(unit?.articleId).toBe(readingUnitId)
    expect(unit?.occurrences.map((occurrence) => occurrence.kind)).toEqual([
      'sentence',
      'paper'
    ])
    expect(unit?.occurrences[0]).toMatchObject({
      id: body.sentence.id,
      kind: 'sentence',
      surface: 'harassment',
      surfaceOffset: body.sentence.surfaceOffset,
      sourceLabel: '第 2 段 · 第 4 句'
    })
    expect(unit?.occurrences[1]).toMatchObject({
      id: option.paper.id,
      kind: 'paper',
      sourceLabel: '第 47 题 A 项',
      text: optionText,
      missing: false
    })
    // 同一个词条在两处出现：entries 里只留一份完整摘要。
    expect(Object.keys(view.entries)).toEqual([body.entry.id])
    expect(view.entries[body.entry.id]?.mainForm).toBe('harassment')
    expect(view.entries[body.entry.id]?.paperCount).toBe(1)
  })

  it('同一个词条跨单元各收一处，仍算一个词条、两处', () => {
    // people 在长篇匹配与仔细阅读里各出现一次：两个单元、两处，仍是一个词条。
    collectBodyWord('cet6-2026-06-s1-b', 'people', T0)
    collectBodyWord(readingUnitId, 'people', T1)
    const view = readWordsView(database, { paperId })
    expect(view?.counts.paper).toEqual({ entryCount: 1, occurrenceCount: 2 })
    expect(view?.units).toHaveLength(2)
    expect(view?.units.map((unit) => unit.unitId)).toEqual([
      'cet6-2026-06-s1-b',
      readingUnitId
    ])
    const entryId = view?.units[0]?.occurrences[0]?.entryId
    expect(
      view?.units.flatMap((unit) => unit.occurrences.map((occurrence) => occurrence.entryId))
    ).toEqual([entryId, entryId])
  })

  it('没有可独立打开的文章时 defaultArticleId 回落为 null，且范围没有可切换的文章', () => {
    collectPaperWord(
      'cet6-2026-06-s1-cloze',
      { kind: 'word-bank', wordBankItemId: 'cet6-2026-06-s1-cloze:wb-L' },
      'notwithstanding',
      'notwithstanding',
      T0
    )
    const view = readWordsView(database, { paperId })
    expect(view?.units.map((unit) => unit.unitId)).toEqual(['cet6-2026-06-s1-cloze'])
    expect(view?.defaultArticleId).toBeNull()
    expect(view?.counts.paper).toEqual({ entryCount: 1, occurrenceCount: 1 })
    expect(view?.articleGroups).toEqual([])
  })
})

describe('readWordsView 本篇', () => {
  it('单篇包含所属题目：正文段落在前，题目组在后，计数与卷内同一单元一致', () => {
    collectHarassmentPair()

    const view = readWordsView(database, { articleId: readingUnitId })

    expect(view).not.toBeNull()
    if (view === null) return
    expect(view.article).toMatchObject({ id: readingUnitId })
    expect(view.paper).toMatchObject({ id: paperId })
    expect(view.articleUnitId).toBe(readingUnitId)
    expect(view.counts.article).toEqual({ entryCount: 1, occurrenceCount: 2 })
    expect(view.counts.paper).not.toBeNull()

    expect(view.articleGroups.map((group) => group.kind)).toEqual(['paragraph', 'questions'])
    expect(view.articleGroups[0]?.label).toBe('第 2 段')
    expect(view.articleGroups[0]?.occurrences.map((occurrence) => occurrence.kind)).toEqual([
      'sentence'
    ])
    expect(view.articleGroups[1]?.label).toBe('本篇题目')
    expect(view.articleGroups[1]?.occurrences[0]).toMatchObject({
      kind: 'paper',
      sourceLabel: '第 47 题 A 项'
    })

    // 切到本卷时默认打开这一篇；可是整卷里其他文章的单元也在这个视图里。
    expect(view.defaultArticleId).toBe(readingUnitId)
    expect(view.units.length).toBeGreaterThan(0)
  })

  it('本篇选词是只读查询：不写完成时间、阅读位置、最近打开与本篇阅读设置', () => {
    collectHarassmentPair()
    const before = database
      .prepare(
        `SELECT completed_at, last_paragraph_id, last_sentence_index, last_opened_at
           FROM article WHERE id = ?`
      )
      .get(readingUnitId)
    expect((before as { completed_at: string | null }).completed_at).toBeNull()

    readWordsView(database, { articleId: readingUnitId })
    readWordsView(database, { articleId: readingUnitId })

    expect(
      database
        .prepare(
          `SELECT completed_at, last_paragraph_id, last_sentence_index, last_opened_at
             FROM article WHERE id = ?`
        )
        .get(readingUnitId)
    ).toEqual(before)
    expect(viewSettingsRows(database, readingUnitId)).toEqual([])
  })

  function viewSettingsRows(databaseValue: AppDatabase, articleId: string) {
    return databaseValue
      .prepare('SELECT * FROM article_reading_setting WHERE article_id = ?')
      .all(articleId)
  }
})

describe('readWordsView 已整理状态', () => {
  it('旧学习内容不自动让新语境变成已整理；之后写下的内容才算', () => {
    const body = collectBodyWord(readingUnitId, 'harassment', T0)
    const created = createLearningNote(
      database,
      { entryId: body.entry.id, body: 'harassment 是骚扰。' },
      { now: T1 }
    )
    expect(created.status).toBe('saved')

    // 正文那处在写笔记之前收集，笔记之后写下，算已整理。
    const afterNote = readWordsView(database, { paperId })
    const first = afterNote?.units[0]?.occurrences[0]
    expect(first?.organized).toBe(true)

    // 选项这处在旧笔记之后才收：旧内容不算它已整理。
    collectPaperWord(readingUnitId, harassmentOption, optionText, 'harassment', T2)
    const afterOption = readWordsView(database, { paperId })
    const [sentence, option] = afterOption?.units[0]?.occurrences ?? []
    expect(sentence?.organized).toBe(true)
    expect(option?.organized).toBe(false)

    // 为这次新语境再写一次，两处都算整理过。
    if (created.status !== 'saved') return
    updateLearningNote(
      database,
      { noteId: created.note.id, body: 'harassment 是骚扰；这里是社交媒体上的骚扰。' },
      { now: T3 }
    )
    const finalView = readWordsView(database, { paperId })
    expect(finalView?.units[0]?.occurrences.map((occurrence) => occurrence.organized)).toEqual([
      true,
      true
    ])
  })
})

describe('readWordsView 目标失效与单独文章', () => {
  it('目标在这一版卷面对不上时保留旧文字并标记失效，不悄悄改文字也不丢处数', () => {
    collectPaperWord(readingUnitId, harassmentOption, optionText, 'harassment', T0)
    const row = database
      .prepare('SELECT content_json FROM paper_unit WHERE id = ?')
      .get(readingUnitId) as { content_json: string }
    const content = JSON.parse(row.content_json) as {
      questions: { itemId: string; options: { optionId: string; text: string }[] }[]
    }
    const question = content.questions.find((candidate) =>
      candidate.options.some((option) => option.optionId === harassmentOption.optionId)
    )
    const option = question?.options.find(
      (candidate) => candidate.optionId === harassmentOption.optionId
    )
    expect(option).toBeDefined()
    if (option !== undefined) option.text = 'The wording changed after proofreading.'
    database
      .prepare('UPDATE paper_unit SET content_json = ? WHERE id = ?')
      .run(JSON.stringify(content), readingUnitId)

    const view = readWordsView(database, { paperId })
    const occurrence = view?.units[0]?.occurrences[0]
    expect(occurrence).toMatchObject({
      kind: 'paper',
      text: optionText,
      missing: true
    })
    expect(view?.counts.paper).toEqual({ entryCount: 1, occurrenceCount: 1 })
  })

  it('待核对单元里的卷面文字不进入整理、计数与轻问材料', () => {
    collectPaperWord(
      'cet6-2026-06-s1-cloze',
      { kind: 'word-bank', wordBankItemId: 'cet6-2026-06-s1-cloze:wb-L' },
      'notwithstanding',
      'notwithstanding',
      T0
    )
    database
      .prepare("UPDATE paper_unit SET status = 'needs-review' WHERE id = ?")
      .run('cet6-2026-06-s1-cloze')

    const view = readWordsView(database, { paperId })
    expect(view?.units).toEqual([])
    expect(view?.counts.paper).toEqual({ entryCount: 0, occurrenceCount: 0 })
    expect(view?.entries).toEqual({})
  })

  it('不属于任何卷的单独文章：只给本篇，没有可切换的本卷', () => {
    const standalone = fixtureArticle({
      id: 'fixture-generated-words',
      year: 2026,
      month: 6,
      set: 1,
      sentences: [
        ['Approaching a new desk takes patience.'],
        ['Practice keeps the skill alive.']
      ]
    })
    const corpusDirectory = mkdtempSync(join(tmpdir(), 'english-learning-words-standalone-'))
    try {
      writeCorpusDirectory(corpusDirectory, [standalone])
      const standaloneDb = openDatabase(join(corpusDirectory, 'standalone.db'))
      try {
        migrate(standaloneDb)
        importCorpus(standaloneDb, { directory: corpusDirectory })
        // 生成文章与不属于任何卷的独立文章没有卷内单元；这里按同样口径删掉自动补的归属。
        standaloneDb.prepare('DELETE FROM paper_unit WHERE article_id = ?').run(standalone.id)
        standaloneDb.prepare('DELETE FROM exam_paper').run()
        const collected = collectSelection(standaloneDb, {
          articleId: standalone.id,
          paragraphId: '1',
          sentenceOrdinal: 0,
          start: 0,
          end: 'Approaching'.length
        })
        expect(collected.status).not.toBe('rejected')

        const view = readWordsView(standaloneDb, { articleId: standalone.id })
        expect(view).not.toBeNull()
        if (view === null) return
        expect(view.paper).toBeNull()
        expect(view.counts.paper).toBeNull()
        expect(view.units).toEqual([])
        expect(view.articleGroups.map((group) => group.kind)).toEqual(['paragraph'])
        expect(view.articleGroups[0]?.occurrences[0]?.kind).toBe('sentence')
        expect(view.counts.article).toEqual({ entryCount: 1, occurrenceCount: 1 })
      } finally {
        standaloneDb.close()
      }
    } finally {
      rmSync(corpusDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('卷与文章都不存在时返回 null', () => {
    expect(readWordsView(database, { paperId: 'nope' })).toBeNull()
    expect(readWordsView(database, { articleId: 'nope' })).toBeNull()
    expect(readWordsView(database, {})).toBeNull()
  })

  it('地址里的文章已删除但仍指着一卷：退回本卷继续整理，不把学习者赶回文章库', () => {
    collectBodyWord(readingUnitId, 'harassment', T0)
    const view = readWordsView(database, { paperId, articleId: 'deleted-article' })
    expect(view).not.toBeNull()
    expect(view?.paper?.id).toBe(paperId)
    expect(view?.units.map((unit) => unit.unitId)).toEqual([readingUnitId])
    expect(view?.counts.paper).toEqual({ entryCount: 1, occurrenceCount: 1 })
  })
})
