import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../db/database'
import { migrate, migrations } from '../db/migrations'
import { collectSelection } from '../entries/queries'
import { deleteArticle, readArticleDeletionPreview, renameArticle } from '../library/articles'
import { readLibrary, readPaperDetail } from '../library/queries'
import { openPaperReadingView, readPaperReadingView, readReadingView } from '../reading/queries'
import { importCorpus } from './import'
import { readBundledPaper, readBundledPaperManifest } from './papers'

const ROOT = process.cwd()
const CORPUS_DIR = join(ROOT, 'docs', 'corpus')
const FIRST_BATCH_PATH = join(ROOT, 'docs', 'first-batch-pdfs.json')

describe('首批 21 套随包完整六级试卷离线核验与升级保护', () => {
  it('不依赖原始 PDF，逐卷逐篇逐句核验 21 套试卷、175 单元、770 题、63 篇、2,176 句与 88 条原文注释', () => {
    const firstBatch = JSON.parse(readFileSync(FIRST_BATCH_PATH, 'utf8')) as {
      files: Array<{ year: number; month: number; set: number; path: string; pages: number; sha256: string }>
    }
    const manifest = readBundledPaperManifest(CORPUS_DIR)
    expect(manifest).not.toBeNull()
    expect(manifest!.papers).toHaveLength(21)

    const seenQuestionItemIds = new Set<string>()
    const seenOptionIds = new Set<string>()
    let totalUnits = 0
    let totalQuestions = 0
    let fullListeningPapers = 0
    let omittedListeningPapers = 0

    for (let i = 0; i < firstBatch.files.length; i++) {
      const fb = firstBatch.files[i]!
      const entry = manifest!.papers[i]!
      const paper = readBundledPaper(CORPUS_DIR, entry)

      expect(paper.source.sha256, paper.id).toBe(fb.sha256)
      expect(paper.source.pages, paper.id).toBe(fb.pages)
      expect(paper.examYear, paper.id).toBe(fb.year)
      expect(paper.examMonth, paper.id).toBe(fb.month)
      expect(paper.examSet, paper.id).toBe(fb.set)

      totalUnits += paper.units.length

      // 写作保留说明与 Answer Sheet 提示，不误判为答案
      const writing = paper.units.find((u) => u.unitKind === 'writing')
      expect(writing, `${paper.id} writing`).toBeDefined()
      expect(writing!.articleId).toBeNull()
      expect(writing!.content.directions).toContain('Directions:')

      // 翻译保留说明与中文题文
      const translation = paper.units.find((u) => u.unitKind === 'translation')
      expect(translation, `${paper.id} translation`).toBeDefined()
      expect(translation!.articleId).toBeNull()
      expect(translation!.content.directions).toContain('Answer Sheet 2')
      expect((translation!.content.chinesePassage ?? '').length).toBeGreaterThan(20)

      // 听力：14 套完整 3 节 7 组 25 题（无捏造题干），7 套第 3 套明确省略
      const listeningUnits = paper.units.filter((u) => u.unitKind === 'listening')
      if (fb.set === 3) {
        omittedListeningPapers += 1
        expect(listeningUnits, `${paper.id} omitted listening`).toHaveLength(1)
        expect(listeningUnits[0]!.status).toBe('omitted')
        expect(listeningUnits[0]!.content.omissionNotice).toContain('未重复显示')
        expect(listeningUnits[0]!.content.questions).toHaveLength(0)
        expect(paper.units).toHaveLength(7)
      } else {
        fullListeningPapers += 1
        expect(listeningUnits, `${paper.id} 3 listening sections`).toHaveLength(3)
        expect(listeningUnits.map((u) => u.label)).toEqual([
          '听力 Section A',
          '听力 Section B',
          '听力 Section C'
        ])
        const lQuestions = listeningUnits.flatMap((u) => u.content.questions)
        const lGroups = listeningUnits.flatMap((u) => u.content.questionGroups)
        expect(lQuestions, `${paper.id} 25 listening questions`).toHaveLength(25)
        expect(lGroups, `${paper.id} 7 listening groups`).toHaveLength(7)
        for (const q of lQuestions) {
          expect(q.stem, `${paper.id} Q${q.number} 不得捏造口述题干`).toBe('')
          expect(q.options.map((o) => o.letter), `${paper.id} Q${q.number}`).toEqual([
            'A',
            'B',
            'C',
            'D'
          ])
        }
        expect(paper.units).toHaveLength(9)
      }

      // 选词填空：正文含 10 个明确空缺编号（___26___–___35___）+ 15 词词库 A–O
      const cloze = paper.units.find((u) => u.unitKind === 'banked_cloze')
      expect(cloze, `${paper.id} cloze`).toBeDefined()
      expect(cloze!.articleId).toBeNull()
      expect(cloze!.content.paragraphs.length).toBeGreaterThan(0)
      const clozeBlanks = cloze!.content.paragraphs
        .map((p) => p.text)
        .join(' ')
        .match(/___(\d{1,3})___/g)
      expect(clozeBlanks, `${paper.id} cloze blanks`).toHaveLength(10)
      expect(cloze!.content.wordBank.map((w) => w.letter).join('')).toBe('ABCDEFGHIJKLMNO')

      // 长篇匹配与仔细阅读：挂回既有 articleId，且题目归属完整
      const longMatch = paper.units.find((u) => u.unitKind === 'long_match')
      expect(longMatch?.articleId).toBe(`${paper.id}-b`)
      expect(longMatch?.content.questions).toHaveLength(10)

      const careful = paper.units.filter((u) => u.unitKind === 'careful_reading')
      expect(careful).toHaveLength(2)
      expect(careful[0]!.articleId).toBe(`${paper.id}-c1`)
      expect(careful[1]!.articleId).toBe(`${paper.id}-c2`)
      for (const c of careful) {
        expect(c.content.questions).toHaveLength(5)
        for (const q of c.content.questions) {
          expect(q.options.map((o) => o.letter), `${paper.id} ${c.id} Q${q.number}`).toEqual([
            'A',
            'B',
            'C',
            'D'
          ])
        }
      }

      // 所有单元与题目均保留原页位置，且 itemId / optionId 全局唯一（不靠题号单独辨认）
      for (const unit of paper.units) {
        expect(unit.region.page).toBeGreaterThanOrEqual(1)
        expect(unit.region.page).toBeLessThanOrEqual(paper.source.pages)
        for (const q of unit.content.questions) {
          totalQuestions += 1
          expect(seenQuestionItemIds.has(q.itemId), `重复 itemId: ${q.itemId}`).toBe(false)
          seenQuestionItemIds.add(q.itemId)
          expect(q.region.page).toBeGreaterThanOrEqual(1)
          expect(q.region.page).toBeLessThanOrEqual(paper.source.pages)
          for (const opt of q.options) {
            expect(seenOptionIds.has(opt.optionId), `重复 optionId: ${opt.optionId}`).toBe(false)
            seenOptionIds.add(opt.optionId)
          }
        }
      }
    }

    expect(totalUnits).toBe(175)
    expect(totalQuestions).toBe(770)
    expect(fullListeningPapers).toBe(14)
    expect(omittedListeningPapers).toBe(7)

    // 逐篇比对 63 篇既有正文、段落、2,176 句文本与区间、88 条原文注释及固有缺标点
    const articleManifest = JSON.parse(
      readFileSync(join(CORPUS_DIR, 'manifest.json'), 'utf8')
    ) as { articles: Array<{ id: string; file: string }> }
    expect(articleManifest.articles).toHaveLength(63)

    let sentenceCount = 0
    let annotationCount = 0
    for (const item of articleManifest.articles) {
      const art = JSON.parse(readFileSync(join(CORPUS_DIR, item.file), 'utf8')) as {
        id: string
        source: { pages: [number, number] }
        paragraphs: Array<{
          id: string
          text: string
          page_start: number
          page_end: number
          sentences: Array<{ text: string; start: number; end: number; page: number }>
        }>
        annotations: Array<{
          surface: string
          gloss: string
          start: number
          end: number
          paragraph: string
          sentence: number
        }>
      }
      for (const p of art.paragraphs) {
        for (const s of p.sentences) {
          sentenceCount += 1
          expect(p.text.slice(s.start, s.end), `${art.id} p${p.id}`).toBe(s.text)
          expect(s.page).toBeGreaterThanOrEqual(art.source.pages[0])
          expect(s.page).toBeLessThanOrEqual(art.source.pages[1])
        }
      }
      for (const a of art.annotations) {
        annotationCount += 1
        const p = art.paragraphs.find((para) => para.id === a.paragraph)
        expect(p, `${art.id} ann ${a.surface}`).toBeDefined()
        expect(p!.text.slice(a.start, a.end)).toBe(a.surface)
      }
      // 原卷固有缺标点保持原样（2023-06-s3-c1 第 5 段末无句号）
      if (art.id === 'cet6-2023-06-s3-c1') {
        const p5 = art.paragraphs[4]!
        expect(p5.text.endsWith('.')).toBe(false)
      }
    }
    expect(sentenceCount).toBe(2176)
    expect(annotationCount).toBe(88)
  })

  it('空库离线导入后可直接读整卷与全部独立单元，且单篇阅读干净、题目不计作独立文章', () => {
    const database = openDatabase(':memory:')
    try {
      migrate(database)
      const report = importCorpus(database, { directory: CORPUS_DIR })
      expect(report.failed).toEqual([])
      expect(report.imported).toBe(63)

      const listing = readLibrary(database)
      expect(listing.paperCount).toBe(21)
      expect(listing.unitCount).toBe(175)
      expect(listing.articleCount).toBe(63)

      const detail1 = readPaperDetail(database, 'cet6-2026-06-s1')
      expect(detail1).not.toBeNull()
      expect(detail1!.unitCount).toBe(9)
      expect(detail1!.articleCount).toBe(3)
      expect(detail1!.units.map((u) => u.unitKind)).toEqual([
        'writing',
        'listening',
        'listening',
        'listening',
        'banked_cloze',
        'long_match',
        'careful_reading',
        'careful_reading',
        'translation'
      ])

      const detail3 = readPaperDetail(database, 'cet6-2026-06-s3')
      expect(detail3).not.toBeNull()
      expect(detail3!.unitCount).toBe(7)
      expect(detail3!.units[1]?.status).toBe('omitted')

      const paperView = openPaperReadingView(database, 'cet6-2026-06-s1')
      expect(paperView).not.toBeNull()
      expect(paperView!.units).toHaveLength(9)
      expect(paperView!.units[0]!.article).toBeNull()
      expect(paperView!.units[0]!.content?.givenSentence).toContain('cultural confidence')
      expect(paperView!.units[5]!.article?.id).toBe('cet6-2026-06-s1-b')
      expect(paperView!.units[5]!.content?.questions).toHaveLength(10)

      // 单篇阅读正文依然干净，不混入题目
      const singleView = readReadingView(database, 'cet6-2026-06-s1-c1')
      expect(singleView).not.toBeNull()
      expect(singleView!.paragraphs.length).toBeGreaterThan(0)
      expect('questions' in singleView!).toBe(false)
    } finally {
      database.close()
    }
  })

  it('从已有个人资料的旧库（v15）升级到 v16、反复重导与重启不重复，且保护已收集原句、改名、删文与人工修正', () => {
    const database = openDatabase(':memory:')
    try {
      // 1. 模拟真实老库停在 schema v15：已有 63 篇阅读正文、用户收词、学习内容、改名与删文
      migrate(database, { migrations: migrations.filter((m) => m.version <= 15) })
      // 在 v15 状态下只导入 63 篇旧语料（不含 papers/）：先借 importCorpus 只导文章，或用临时目录仅含 manifest + 63 篇
      const articleManifest = JSON.parse(
        readFileSync(join(CORPUS_DIR, 'manifest.json'), 'utf8')
      ) as { articles: Array<{ id: string; file: string; sha256: string }> }
      expect(articleManifest.articles).toHaveLength(63)

      // 手动写入两篇真实 v15 旧库文章（含段落与句子），并建立个人学习资料
      const seedArticleIds = ['cet6-2026-06-s1-c1', 'cet6-2026-06-s1-b', 'cet6-2023-06-s1-c2']
      for (const [idx, artId] of seedArticleIds.entries()) {
        const entry = articleManifest.articles.find((a) => a.id === artId)!
        const raw = JSON.parse(readFileSync(join(CORPUS_DIR, entry.file), 'utf8')) as {
          id: string
          label: string
          source: { year: number; month: number; set: number; kind: string; pdf: string; sha256: string; pages: [number, number] }
          paragraphs: Array<{ id: string; text: string; page_start: number; page_end: number; sentences: Array<{ text: string; start: number; end: number; page: number }> }>
          stats: { words: number }
        }
        const mm = String(raw.source.month).padStart(2, '0')
        const kindLabel = raw.source.kind === 'long_match' ? '长篇匹配' : raw.label.split(' · ').pop()!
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
            raw.label,
            raw.source.kind,
            kindLabel,
            `${raw.source.year}-${mm}`,
            `${raw.source.year}年${raw.source.month}月`,
            `第${raw.source.set}套`,
            raw.source.year,
            raw.source.month,
            raw.source.set,
            raw.stats.words,
            raw.paragraphs.map((p) => p.text).join('\n\n'),
            raw.source.pdf,
            raw.source.sha256,
            raw.source.pages[0],
            raw.source.pages[1],
            idx
          )
        for (const [pIdx, p] of raw.paragraphs.entries()) {
          database
            .prepare(
              `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(raw.id, p.id, pIdx, p.text, p.page_start, p.page_end)
          for (const [sIdx, s] of p.sentences.entries()) {
            database
              .prepare(
                `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
              .run(raw.id, p.id, sIdx, s.text, s.start, s.end, s.page)
          }
        }
      }

      // 在 v15 升级前制造用户个人资料：收词、学习内容、改名、删一篇随包文章
      const targetArticleId = 'cet6-2026-06-s1-c1'
      const preView = readReadingView(database, targetArticleId)!
      const p0 = preView.paragraphs[0]!
      const wordMatch = p0.sentences[0]!.text.match(/[A-Za-z]{5,}/)!
      const start = p0.sentences[0]!.start + wordMatch.index!
      const end = start + wordMatch[0]!.length
      const collected = collectSelection(database, {
        articleId: targetArticleId,
        paragraphId: p0.id,
        sentenceOrdinal: 0,
        start,
        end
      })
      expect(collected.status).toBe('collected')
      if (collected.status === 'collected') {
        database
          .prepare(
            `INSERT INTO learning_note (id, entry_id, body, pinned, source_kind, created_at, updated_at)
             VALUES ('note-legacy-1', ?, '旧库个人笔记', 1, 'manual', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
          )
          .run(collected.entry.id)
      }

      const renamed = renameArticle(database, {
        articleId: targetArticleId,
        title: '我的自定义精读标题'
      })
      expect(renamed.status).toBe('renamed')

      const deleteId = 'cet6-2023-06-s1-c2'
      const preview = readArticleDeletionPreview(database, deleteId)!
      expect(deleteArticle(database, { articleId: deleteId, confirmed: preview }).status).toBe(
        'deleted'
      )

      // 2. 升级到最新 v16 并首次导入随包完整 21 套试卷
      migrate(database)
      const first = importCorpus(database, { directory: CORPUS_DIR })
      expect(first.failed).toEqual([])

      // 3. 对非文章单元（writing）和阅读单元（long_match）都设置人工修正标记
      database
        .prepare(
          `UPDATE paper_unit
              SET label = '写作（已人工校对）', manual_override = 1
            WHERE id = 'cet6-2026-06-s1-writing'`
        )
        .run()
      database
        .prepare(
          `UPDATE paper_unit
              SET label = '长篇匹配（已人工校对）', manual_override = 1
            WHERE id = 'cet6-2026-06-s1-b'`
        )
        .run()

      // 4. 反复重跑导入（模拟多次升级与重启）
      const second = importCorpus(database, { directory: CORPUS_DIR })
      const third = importCorpus(database, { directory: CORPUS_DIR })
      expect(second.failed).toEqual([])
      expect(third.failed).toEqual([])

      // 不重复、已删文章不复活
      const listing = readLibrary(database)
      expect(listing.paperCount).toBe(21)
      expect(listing.articleCount).toBe(62)
      expect(listing.unitCount).toBe(174)
      expect(readReadingView(database, deleteId)).toBeNull()

      // 改名保留、已收集原句与旧库学习内容完好
      const afterView = readReadingView(database, targetArticleId)!
      expect(afterView.article.title).toBe('我的自定义精读标题')
      expect(afterView.collected).toHaveLength(1)
      expect(
        database.prepare('SELECT body FROM learning_note WHERE id = ?').get('note-legacy-1')
      ).toEqual({ body: '旧库个人笔记' })

      // 写作单元与长篇匹配阅读单元的人工修正均不被覆盖
      const afterPaper = readPaperReadingView(database, 'cet6-2026-06-s1')!
      expect(afterPaper.units.find((u) => u.unitId === 'cet6-2026-06-s1-writing')?.label).toBe(
        '写作（已人工校对）'
      )
      expect(afterPaper.units.find((u) => u.unitId === 'cet6-2026-06-s1-b')?.label).toBe(
        '长篇匹配（已人工校对）'
      )
    } finally {
      database.close()
    }
  })
})
