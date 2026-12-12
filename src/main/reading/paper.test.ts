import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureArticle, writeCorpusDirectory } from '../../testing/corpus-fixture'
import { importCorpus } from '../corpus/import'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { collectSelection } from '../entries/queries'
import { deleteArticle, readArticleDeletionPreview } from '../library/articles'
import {
  markArticleCompleted,
  readArticleDetail,
  readLibrary,
  readPaperDetail
} from '../library/queries'
import {
  openPaperReadingView,
  openReadingView,
  readPaperUnitPanel,
  readPaperReadingView,
  savePaperReadingPoint,
  saveReadingPoint
} from './queries'

let directory: string
let database: AppDatabase

const corpusDirectory = resolve(process.cwd(), 'docs/corpus')

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'english-learning-paper-'))
  database = openDatabase(join(directory, 'test.db'))
  migrate(database)
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('按卷组织与整卷连读查询', () => {
  it('干净库中 7 个场次、21 套卷、63 个单元、63 篇原文各归其位，卷数/单元数/文章数分别表达', () => {
    importCorpus(database, { directory: corpusDirectory })
    // 补一篇 AI 生成文章，确认单列且不计入卷数/单元数
    database
      .prepare(
        `INSERT INTO article (
           id, title, kind, kind_label, session_key, session_label, set_label,
           exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
           source_sha256, ordinal, source_type
         ) VALUES (
           'gen-ai-1', 'AI 生成示例', 'careful_reading', 'AI 生成', '', '', '',
           0, 0, 0, 5, 'Generated sample text.', '', '', 999, 'ai'
         )`
      )
      .run()

    const listing = readLibrary(database)
    expect(listing.sessionCount).toBe(7)
    expect(listing.paperCount).toBe(21)
    expect(listing.unitCount).toBe(175)
    expect(listing.articleCount).toBe(64)
    expect(listing.aiArticles).toHaveLength(1)
    expect(listing.aiArticles[0]?.paperId).toBeNull()

    const firstSet = listing.sessions[0]?.sets[0]
    expect(firstSet).toMatchObject({
      paperId: 'cet6-2026-06-s1',
      examType: 'cet6',
      examLabel: '六级',
      label: '第1套',
      unitCount: 9
    })
    expect(firstSet?.articles.map((article) => article.kindLabel)).toEqual([
      '长篇匹配',
      '仔细阅读 Passage One',
      '仔细阅读 Passage Two'
    ])
  })

  it('同场次同套次的四级与六级分为两套独立试卷', () => {
    const cet4 = fixtureArticle({
      id: 'cet4-2026-06-s1-c1',
      year: 2026,
      month: 6,
      set: 1,
      sentences: [['CET-4 passage one.']]
    })
    const cet6 = fixtureArticle({
      id: 'cet6-2026-06-s1-c1',
      year: 2026,
      month: 6,
      set: 1,
      sentences: [['CET-6 passage one.']]
    })
    writeCorpusDirectory(directory, [cet4, cet6])
    importCorpus(database, { directory })

    const listing = readLibrary(database)
    expect(listing.sessionCount).toBe(1)
    expect(listing.paperCount).toBe(2)
    expect(listing.unitCount).toBe(2)
    expect(listing.sessions[0]?.sets.map((s) => `${s.examLabel} · ${s.label}`)).toEqual([
      '四级 · 第1套',
      '六级 · 第1套'
    ])
  })

  it('整卷与单篇各记阅读位置，共享句锚点与已收记录，且翻到卷末不标已读完', () => {
    const unit1 = fixtureArticle({
      id: 'cet6-2026-06-s1-b',
      year: 2026,
      month: 6,
      set: 1,
      kind: 'long_match',
      sentences: [
        ['Employers value curiosity.', 'Learning continues after graduation.'],
        ['Second paragraph of long match.']
      ]
    })
    const unit2 = fixtureArticle({
      id: 'cet6-2026-06-s1-c1',
      year: 2026,
      month: 6,
      set: 1,
      label: '2026年6月 · 第1套 · 仔细阅读 Passage One',
      sentences: [
        ['Urban planning shapes daily habits.', 'Walkable streets invite conversation.']
      ]
    })
    writeCorpusDirectory(directory, [unit1, unit2])
    importCorpus(database, { directory })

    const paperId = 'cet6-2026-06-s1'
    const openedPaper = openPaperReadingView(database, paperId, {
      now: '2026-12-10T08:00:00.000Z'
    })
    expect(openedPaper).not.toBeNull()
    expect(openedPaper?.units).toHaveLength(2)
    expect(openedPaper?.paper.readingPoint?.unitId).toBe(unit1.id)
    expect(openedPaper?.paper.readingPoint?.sentenceOrdinal).toBe(1)

    // 打开整卷与滚到卷末都不改单篇的阅读位置与完成状态
    expect(
      savePaperReadingPoint(
        database,
        { paperId, unitId: unit2.id, paragraphId: '1', sentenceOrdinal: 1 },
        { now: '2026-12-10T08:05:00.000Z' }
      )
    ).toEqual({ saved: true })
    expect(readArticleDetail(database, unit1.id)?.progress).toEqual({ state: 'unread', percent: 0 })
    expect(readArticleDetail(database, unit2.id)?.progress).toEqual({ state: 'unread', percent: 0 })

    // 单篇独立打开并记下自己的阅读位置，不覆盖整卷位置
    openReadingView(database, unit1.id, { now: '2026-12-10T08:10:00.000Z' })
    const firstParagraphId = openedPaper!.units[0]!.paragraphs[0]!.id
    const secondParagraphId = openedPaper!.units[0]!.paragraphs[1]!.id
    saveReadingPoint(
      database,
      { articleId: unit1.id, paragraphId: secondParagraphId, sentenceOrdinal: 0 },
      { now: '2026-12-10T08:11:00.000Z' }
    )

    // 在单篇收词，整卷视图立刻看到同一条句锚点与高亮
    const collected = collectSelection(database, {
      articleId: unit1.id,
      paragraphId: firstParagraphId,
      sentenceOrdinal: 0,
      start: 16,
      end: 25
    })
    expect(collected.status).toBe('collected')

    const reloadedPaper = readPaperReadingView(database, paperId)
    expect(reloadedPaper?.paper.readingPoint).toMatchObject({
      unitId: unit2.id,
      paragraphId: '1',
      sentenceOrdinal: 2
    })
    expect(reloadedPaper?.units[0]?.collected).toHaveLength(1)
    expect(reloadedPaper?.units[0]?.collected[0]?.surface).toBe('curiosity')

    // 显式读完单篇不影响另一篇，也不破坏整卷位置
    markArticleCompleted(database, unit1.id, { now: '2026-12-10T08:15:00.000Z' })
    expect(readArticleDetail(database, unit1.id)?.progress).toEqual({ state: 'completed', percent: 100 })
    expect(readArticleDetail(database, unit2.id)?.progress).toEqual({ state: 'unread', percent: 0 })
  })

  it('已删正文不从卷内复活；删空整卷后打开返回 null', () => {
    const unit1 = fixtureArticle({
      id: 'cet6-2026-06-s1-b',
      year: 2026,
      month: 6,
      set: 1,
      kind: 'long_match',
      sentences: [['First unit sentence.']]
    })
    const unit2 = fixtureArticle({
      id: 'cet6-2026-06-s1-c1',
      year: 2026,
      month: 6,
      set: 1,
      label: '2026年6月 · 第1套 · 仔细阅读 Passage One',
      sentences: [['Second unit sentence.']]
    })
    writeCorpusDirectory(directory, [unit1, unit2])
    importCorpus(database, { directory })

    const preview1 = readArticleDeletionPreview(database, unit1.id)!
    expect(deleteArticle(database, { articleId: unit1.id, confirmed: preview1 }).status).toBe('deleted')

    // 重跑语料导入，已删正文不复活
    importCorpus(database, { directory })
    const paperView = readPaperReadingView(database, 'cet6-2026-06-s1')
    expect(paperView?.units.map((u) => u.article?.id)).toEqual([unit2.id])

    // 删掉最后一篇后，整卷详情与整卷阅读都返回 null
    const preview2 = readArticleDeletionPreview(database, unit2.id)!
    expect(deleteArticle(database, { articleId: unit2.id, confirmed: preview2 }).status).toBe('deleted')
    expect(readPaperDetail(database, 'cet6-2026-06-s1')).toBeNull()
    expect(openPaperReadingView(database, 'cet6-2026-06-s1')).toBeNull()
  })

  it('独立阅读按需读卷内题面与原卷来源：题目区域逐题带页码坐标，且不写整卷位置', () => {
    importCorpus(database, { directory: corpusDirectory })

    const paperId = 'cet6-2026-06-s1'
    const unitId = `${paperId}-c1`
    const before = readPaperDetail(database, paperId)!

    const panel = readPaperUnitPanel(database, { paperId, unitId })!
    expect(panel.paper).toMatchObject({
      id: paperId,
      title: '六级 · 2026年6月 · 第1套',
      sourcePath: null,
      pageCount: 8
    })
    expect(panel.unit).toMatchObject({
      unitId,
      unitKind: 'careful_reading',
      articleId: unitId,
      questionCount: 5,
      pageStart: 6,
      pageEnd: 7
    })
    expect(panel.unit.region?.page).toBe(6)

    // 题干与选项都带自己的原页区域，供原卷对照精确落点。
    const question = panel.content?.questions[0]!
    expect(question.number).toBe(46)
    expect(question.region.label).toBe('第 7 页 · 第 46 题')
    expect(question.region.page).toBe(7)
    expect(question.options.map((option) => option.region.page)).toEqual([7, 7, 7, 7])
    expect(question.options[0]?.region.label).toBe('第 7 页 · A 项')

    // 只读：不写整卷最近打开，也不改整卷阅读位置。
    const after = readPaperDetail(database, paperId)!
    expect(after.lastOpenedAt).toBe(before.lastOpenedAt)
    expect(after.readingPoint).toEqual(before.readingPoint)

    // 认不出卷或单元时一律 null，不返回半份结构。
    expect(readPaperUnitPanel(database, { paperId, unitId: 'missing-unit' })).toBeNull()
    expect(readPaperUnitPanel(database, { paperId: 'missing-paper', unitId })).toBeNull()
  })
})
