import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importCorpus } from '../corpus/import'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { readEntryList, readEntryPage } from './page'
import {
  collectPaperSelection,
  collectSelection,
  deleteEntryPaperSource,
  readEntryPaperOccurrenceTarget,
  restoreEntryPaperSource
} from './queries'
import { reselectEntryPaperSource } from './curation'
import { readEntryPaperOccurrences, readUnitPaperCollections } from './paper-sources'
import { readPaperUnitPanel } from '../reading/queries'
import { searchEverything } from '../search/global'

let directory: string
let database: AppDatabase

const corpusDirectory = resolve(process.cwd(), 'docs/corpus')
const paperId = 'cet6-2026-06-s1'

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'english-learning-paper-source-'))
  database = openDatabase(join(directory, 'test.db'))
  migrate(database)
  importCorpus(database, { directory: corpusDirectory })
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** 在正文里收一个词：先找到它所在的那一句，再按句内偏移换算成段内区间。 */
function collectBodyWord(articleId: string, word: string) {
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
    return collectSelection(database, {
      articleId,
      paragraphId: row.paragraph_id,
      sentenceOrdinal: row.ordinal,
      start: row.char_start + index,
      end: row.char_start + index + word.length
    })
  }
  throw new Error(`正文里找不到 ${word}`)
}

/** 在卷面文字里收一处；按第一次出现的位置算区间。 */
function collectPaperWord(
  unitId: string,
  target: Parameters<typeof collectPaperSelection>[1]['target'],
  text: string,
  word: string
) {
  const start = text.indexOf(word)
  if (start < 0) throw new Error(`卷面文字里找不到 ${word}`)
  return collectPaperSelection(database, {
    paperId,
    unitId,
    target,
    start,
    end: start + word.length
  })
}

describe('全卷英文选词', () => {
  it('正文 harassment 与第 47 题 A 项归一个词条，两处各自留下真实出处与原文', () => {
    const body = collectBodyWord('cet6-2026-06-s1-c1', 'harassment')
    expect(body.status).toBe('collected')
    if (body.status === 'rejected') throw new Error('正文没收录')

    const optionText =
      'The more frequently they interact on social media, the more they experience harassment.'
    const option = collectPaperWord(
      'cet6-2026-06-s1-c1',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      optionText,
      'harassment'
    )
    expect(option.status).toBe('collected')
    if (option.status === 'rejected') throw new Error('选项没收录')

    // 同一个词条：两处出处分别是正文原句与第 47 题 A 项。
    expect(option.entry.id).toBe(body.entry.id)
    expect(option.paper.text).toBe(optionText)
    expect(option.paper.targetLabel).toBe('第 47 题 A 项')
    expect(option.paper.surface).toBe('harassment')
    expect(option.entry.sentenceCount).toBe(1)
    expect(option.entry.paperCount).toBe(1)

    const page = readEntryPage(database, body.entry.id)
    expect(page?.groups).toHaveLength(1)
    expect(page?.groups[0]?.sentences).toHaveLength(1)
    expect(page?.paperGroups).toHaveLength(1)
    expect(page?.paperGroups[0]?.occurrences[0]).toMatchObject({
      targetKind: 'option',
      targetLabel: '第 47 题 A 项',
      text: optionText,
      surface: 'harassment',
      missing: false
    })

    // 同一处再收一次：同一词条、不新增处数，仍返回原来那条出处。
    const again = collectPaperWord(
      'cet6-2026-06-s1-c1',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      optionText,
      'harassment'
    )
    expect(again.status).toBe('duplicate')
    if (again.status === 'rejected') throw new Error('重复没读回')
    expect(again.paper.id).toBe(option.paper.id)
    expect(again.entry.paperCount).toBe(1)
    expect(again.paperMarks).toHaveLength(1)

    // 从词条回到卷面：目标身份与单元都还在，缺失标记为假。
    const target = readEntryPaperOccurrenceTarget(database, option.paper.id)
    expect(target?.kind).toBe('paper')
    if (target?.kind !== 'paper') throw new Error('没有卷面目标')
    expect(target.occurrence.paperId).toBe(paperId)
    expect(target.occurrence.unitId).toBe('cet6-2026-06-s1-c1')
    expect(target.unitAvailable).toBe(true)
  })

  it('听力第 1 题 B 项与词库 L 项都能收，保留整项原文，不拼句不填空', () => {
    const listeningText = 'How to make progress in one’s career.'
    const listening = collectPaperWord(
      'cet6-2026-06-s1-listening-a',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-listening-a:q-1',
        optionId: 'cet6-2026-06-s1-listening-a:q-1:B'
      },
      listeningText,
      'make progress'
    )
    expect(listening.status).toBe('collected')
    if (listening.status === 'rejected') throw new Error('听力选项没收录')
    expect(listening.paper.text).toBe(listeningText)
    expect(listening.paper.targetLabel).toBe('第 1 题 B 项')
    expect(listening.paper.page).toBeGreaterThan(0)

    const bank = collectPaperWord(
      'cet6-2026-06-s1-cloze',
      { kind: 'word-bank', wordBankItemId: 'cet6-2026-06-s1-cloze:wb-L' },
      'notwithstanding',
      'notwithstanding'
    )
    expect(bank.status).toBe('collected')
    if (bank.status === 'rejected') throw new Error('词库项没收录')
    expect(bank.paper.text).toBe('notwithstanding')
    expect(bank.paper.targetLabel).toBe('词库 L 项')
    // 词库孤立词不虚构例句：出处文字就是这一项本身。
    expect(bank.entry.sentenceCount).toBe(0)
    expect(bank.entry.paperCount).toBe(1)
  })

  it('跨选项、跨空缺与题号字母都不收；原文注释不混进译文', () => {
    const unit = readPaperUnitPanel(database, {
      paperId,
      unitId: 'cet6-2026-06-s1-c1'
    })
    expect(unit?.content).not.toBeNull()
    const optionText =
      'The more frequently they interact on social media, the more they experience harassment.'
    const crossed = collectPaperSelection(database, {
      paperId,
      unitId: 'cet6-2026-06-s1-c1',
      target: {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      start: 0,
      end: optionText.length + 30
    })
    expect(crossed).toMatchObject({ status: 'rejected', reason: 'range' })

    // 选项文字本身不含题号与选项字母：目标原文既不以「A.」开头，也不会把 47 带进来。
    expect(optionText).not.toMatch(/^[A-D]\./)
    expect(unit?.content?.questions.flatMap((q) => q.options).find((o) => o.optionId === 'cet6-2026-06-s1-c1:q-2:A')?.text).toBe(optionText)

    // 填空正文里跨过空缺（___26___）的那一段不能收。
    const cloze = database
      .prepare(
        `SELECT content_json FROM paper_unit WHERE id = 'cet6-2026-06-s1-cloze'`
      )
      .get() as { content_json: string }
    const content = JSON.parse(cloze.content_json) as {
      paragraphs: { id: string; text: string }[]
    }
    const paragraph = content.paragraphs.find((p) => p.text.includes('___26___'))
    expect(paragraph).toBeDefined()
    const blankAt = paragraph!.text.indexOf('___26___')
    const across = collectPaperSelection(database, {
      paperId,
      unitId: 'cet6-2026-06-s1-cloze',
      target: { kind: 'unit-paragraph', paragraphId: paragraph!.id },
      start: blankAt - 8,
      end: blankAt + 8
    })
    // 服务端只认目标文字区间：跨空缺的区间虽在目标内，但含空缺标记，按空内容拒绝。
    expect(across.status).toBe('rejected')

    // 正文段落文字里没有中文夹注，收下的原句逐字是英文。
    const body = collectBodyWord('cet6-2026-06-s1-c1', 'harassment')
    if (body.status === 'rejected') throw new Error('正文没收录')
    expect(body.sentence?.sentenceText).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('搜索与词条页能认出卷面出处：命中片段、类型与定位 id 都属于那一段文字', () => {
    const optionText =
      'The more frequently they interact on social media, the more they experience harassment.'
    const option = collectPaperWord(
      'cet6-2026-06-s1-c1',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      optionText,
      'harassment'
    )
    if (option.status === 'rejected') throw new Error('选项没收录')

    const list = readEntryList(database, { query: 'social media' })
    const hit = list.entries.find((entry) => entry.id === option.entry.id)?.hit
    expect(hit?.match).toBe('paper-source')
    if (hit?.match !== 'paper-source') throw new Error('没有卷面命中')
    expect(hit.entryPaperSourceId).toBe(option.paper.id)
    expect(hit.paperId).toBe(paperId)
    expect(hit.unitId).toBe('cet6-2026-06-s1-c1')

    const search = searchEverything(database, 'social media')
    expect(search.entries.some((entry) => entry.hit.match === 'paper-source')).toBe(true)
  })

  it('重新圈定只改这一段出处里的范围；删除给快照，撤销原样恢复', () => {
    const optionText =
      'The more frequently they interact on social media, the more they experience harassment.'
    const option = collectPaperWord(
      'cet6-2026-06-s1-c1',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      optionText,
      'harassment'
    )
    if (option.status === 'rejected') throw new Error('选项没收录')

    const phraseStart = optionText.indexOf('experience harassment')
    const reselected = reselectEntryPaperSource(database, {
      entryPaperSourceId: option.paper.id,
      start: phraseStart,
      end: phraseStart + 'experience harassment'.length
    })
    expect(reselected.status).toBe('resaved')
    if (reselected.status !== 'resaved') throw new Error('重新圈定失败')
    expect(reselected.paper.surface).toBe('experience harassment')
    expect(reselected.paper.text).toBe(optionText)

    const deleted = deleteEntryPaperSource(database, option.paper.id)
    expect(deleted.status).toBe('deleted')
    if (deleted.status !== 'deleted') throw new Error('删除失败')
    expect(deleted.entryDeleted).toBe(true)
    // 只有这一处时没有撤销：词条与学习内容一起删除，与正文最后一条原句同一规则。
    expect(deleted.snapshot).toBeUndefined()
    expect(readEntryPaperOccurrences(database, option.entry.id)).toHaveLength(0)
  })

  it('同一词条在不同卷面出处各留一条；删非最后一处才给撤销并原样恢复', () => {
    const listeningText = 'How to make progress in one’s career.'
    const listening = collectPaperWord(
      'cet6-2026-06-s1-listening-a',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-listening-a:q-1',
        optionId: 'cet6-2026-06-s1-listening-a:q-1:B'
      },
      listeningText,
      'make progress'
    )
    if (listening.status === 'rejected') throw new Error('听力选项没收录')

    // 另一处同词形（题干）单独留一条，不合并两处。
    const stemText = 'What does the speaker say about how to make progress?'
    database
      .prepare(`UPDATE paper_unit SET content_json = ? WHERE id = 'cet6-2026-06-s1-listening-a'`)
      .run(
        JSON.stringify({
          directions: null,
          omissionNotice: null,
          givenSentence: null,
          chinesePassage: null,
          passageTitle: null,
          paragraphs: [],
          wordBank: [],
          questionGroups: [],
          questions: [
            {
              itemId: 'cet6-2026-06-s1-listening-a:q-1',
              number: 1,
              stem: stemText,
              layout: 'single-column',
              status: 'reliable',
              options: [
                {
                  optionId: 'cet6-2026-06-s1-listening-a:q-1:B',
                  letter: 'B',
                  text: listeningText,
                  region: { page: 1, x: 0, y: 0, width: 1, height: 1, label: '第 1 页' }
                }
              ],
              region: { page: 1, x: 0, y: 0, width: 1, height: 1, label: '第 1 页 · 第 1 题' }
            }
          ]
        })
      )
    const stem = collectPaperWord(
      'cet6-2026-06-s1-listening-a',
      { kind: 'question-stem', questionId: 'cet6-2026-06-s1-listening-a:q-1' },
      stemText,
      'make progress'
    )
    expect(stem.status).toBe('collected')
    if (stem.status === 'rejected') throw new Error('题干没收录')
    expect(stem.entry.id).toBe(listening.entry.id)
    expect(stem.entry.paperCount).toBe(2)

    const deleted = deleteEntryPaperSource(database, stem.paper.id)
    expect(deleted.status).toBe('deleted')
    if (deleted.status !== 'deleted') throw new Error('删除失败')
    expect(deleted.snapshot).toBeDefined()
    if (deleted.snapshot === undefined) throw new Error('没有快照')

    const restored = restoreEntryPaperSource(database, deleted.snapshot)
    expect(restored.status).toBe('restored')
    if (restored.status !== 'restored') throw new Error('撤销失败')
    expect(restored.paper.targetId).toBe('cet6-2026-06-s1-listening-a:q-1')
    expect(restored.paper.surface).toBe('make progress')

    const marks = readUnitPaperCollections(database, paperId, 'cet6-2026-06-s1-listening-a')
    expect(marks.map((mark) => mark.targetKind).sort()).toEqual([
      'option',
      'question-stem'
    ])
  })

  it('整卷与单篇读同一份卷面标记：单元面板返回的 collected 与整卷一致', () => {
    const optionText =
      'The more frequently they interact on social media, the more they experience harassment.'
    const option = collectPaperWord(
      'cet6-2026-06-s1-c1',
      {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      optionText,
      'harassment'
    )
    if (option.status === 'rejected') throw new Error('选项没收录')

    const panel = readPaperUnitPanel(database, {
      paperId,
      unitId: 'cet6-2026-06-s1-c1'
    })
    expect(panel?.collected).toHaveLength(1)
    expect(panel?.collected[0]).toMatchObject({
      entryId: option.entry.id,
      targetKind: 'option',
      start: optionText.indexOf('harassment')
    })

    // 单元题面被换掉、目标对不上时：旧文字仍保留，只把 missing 标出来，不改写历史。
    database
      .prepare(
        `UPDATE paper_unit SET content_json = ? WHERE id = 'cet6-2026-06-s1-c1'`
      )
      .run(
        JSON.stringify({
          directions: null,
          omissionNotice: null,
          givenSentence: null,
          chinesePassage: null,
          passageTitle: null,
          paragraphs: [],
          wordBank: [],
          questionGroups: [],
          questions: []
        })
      )
    const occurrences = readEntryPaperOccurrences(database, option.entry.id)
    expect(occurrences[0]?.missing).toBe(true)
    expect(occurrences[0]?.text).toBe(optionText)
    expect(occurrences[0]?.targetLabel).toBe('第 47 题 A 项')

    const retry = collectPaperSelection(database, {
      paperId,
      unitId: 'cet6-2026-06-s1-c1',
      target: {
        kind: 'option',
        questionId: 'cet6-2026-06-s1-c1:q-2',
        optionId: 'cet6-2026-06-s1-c1:q-2:A'
      },
      start: 0,
      end: 10
    })
    expect(retry).toMatchObject({ status: 'rejected', reason: 'target' })
  })
})
