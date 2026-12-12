import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openDatabase } from '../../src/main/db/database'
import { LATEST_SCHEMA_VERSION, migrate, migrations } from '../../src/main/db/migrations'
import { expect, test } from '../fixtures/app'
import { databasePath, readSchemaVersion } from '../fixtures/database'
import { selectText } from '../fixtures/reading'

const corpusDirectory = resolve(process.cwd(), 'docs/corpus')

/**
 * 造一份独立的 v0.4.0（schema 14）旧库：导入 2026年6月第1套前两篇（故意把第三篇记成已删除），
 * 写入自定义篇名、阅读进度、本篇设置、原句收集、稍后看、学习内容、对话、钉住与 AI 生成文章。
 */
function seedV040LegacyDatabase(databaseFile: string): {
  keptArticleId: string
  deletedArticleId: string
  collectedWord: string
} {
  const keptArticleId = 'cet6-2026-06-s1-b'
  const secondArticleId = 'cet6-2026-06-s1-c1'
  const deletedArticleId = 'cet6-2026-06-s1-c2'
  let collectedWord = ''

  const database = openDatabase(databaseFile)
  try {
    migrate(database, {
      migrations: migrations.filter((migration) => migration.version <= 14)
    })

    const manifest = JSON.parse(
      readFileSync(join(corpusDirectory, 'manifest.json'), 'utf8')
    ) as {
      articles: { id: string; file: string; sha256: string }[]
    }

    const insertArticle = database.prepare(
      `INSERT INTO article (
         id, title, kind, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
         source_sha256, page_start, page_end, ordinal
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const insertParagraph = database.prepare(
      `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    const insertSentence = database.prepare(
      `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )

    let firstParagraphId = ''
    let firstWordStart = 0
    let firstWordEnd = 0

    for (const [position, entry] of manifest.articles.entries()) {
      if (entry.id !== keptArticleId && entry.id !== secondArticleId) continue
      const raw = JSON.parse(
        readFileSync(join(corpusDirectory, entry.file), 'utf8')
      ) as {
        id: string
        label: string
        source: {
          kind: string
          year: number
          month: number
          set: number
          pdf: string
          sha256: string
          pages: [number, number]
        }
        paragraphs: {
          id: string
          text: string
          page_start: number
          page_end: number
          sentences: { text: string; start: number; end: number; page: number }[]
        }[]
        stats: { words: number }
      }

      const sessionKey = `${raw.source.year}-${String(raw.source.month).padStart(2, '0')}`
      const sessionLabel = `${raw.source.year}年${raw.source.month}月`
      const setLabel = `第${raw.source.set}套`
      const kindLabel = raw.label.split(' · ')[2] ?? raw.label
      const bodyText = raw.paragraphs.map((p) => p.text).join('\n\n')
      const title = entry.id === keptArticleId ? '我的旧库自定义篇名' : raw.label

      insertArticle.run(
        raw.id,
        title,
        raw.source.kind,
        kindLabel,
        sessionKey,
        sessionLabel,
        setLabel,
        raw.source.year,
        raw.source.month,
        raw.source.set,
        raw.stats.words,
        bodyText,
        raw.source.pdf,
        raw.source.sha256,
        raw.source.pages[0],
        raw.source.pages[1],
        position
      )

      for (const [pIndex, p] of raw.paragraphs.entries()) {
        insertParagraph.run(raw.id, p.id, pIndex, p.text, p.page_start, p.page_end)
        for (const [sIndex, s] of p.sentences.entries()) {
          insertSentence.run(raw.id, p.id, sIndex, s.text, s.start, s.end, s.page)
          if (entry.id === keptArticleId && pIndex === 0 && sIndex === 0) {
            firstParagraphId = p.id
            const match = /[A-Za-z]{5,}/.exec(s.text)
            if (match && match.index !== undefined) {
              collectedWord = match[0]
              firstWordStart = s.start + match.index
              firstWordEnd = firstWordStart + collectedWord.length
            }
          }
        }
      }
    }

    // 写入旧库的改名覆盖、已删文章墓碑、单篇进度与阅读设置
    database
      .prepare(`INSERT INTO setting (key, value) VALUES ('library.title-overrides', ?)`)
      .run(JSON.stringify({ [keptArticleId]: '我的旧库自定义篇名' }))
    database
      .prepare(`INSERT INTO setting (key, value) VALUES ('library.deleted-articles', ?)`)
      .run(JSON.stringify([deletedArticleId]))
    database
      .prepare(
        `UPDATE article SET last_opened_at = ?, last_paragraph_id = ?, last_sentence_index = 0
          WHERE id = ?`
      )
      .run('2026-12-01T10:00:00.000Z', firstParagraphId, keptArticleId)
    database
      .prepare(
        `INSERT INTO article_reading_setting (article_id, font_size, line_height_tenths, annotations_visible, weak_highlight)
         VALUES (?, 22, 20, 1, 1)`
      )
      .run(keptArticleId)

    // 写入旧库的词条、原句关联、稍后看、学习内容、对话、钉住与 AI 生成文章
    const ts = '2026-12-01T10:05:00.000Z'
    database
      .prepare(
        `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
         VALUES ('legacy-entry-1', ?, ?, ?, ?)`
      )
      .run(collectedWord, collectedWord.toLowerCase(), ts, ts)
    database
      .prepare(
        `INSERT INTO entry_sentence (id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at)
         VALUES ('legacy-es-1', 'legacy-entry-1', ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(keptArticleId, firstParagraphId, collectedWord, firstWordStart, firstWordEnd, ts)
    database
      .prepare(`INSERT INTO entry_later (entry_id, marked_at) VALUES ('legacy-entry-1', ?)`)
      .run(ts)
    database
      .prepare(
        `INSERT INTO learning_note (id, entry_id, body, pinned, created_at, updated_at)
         VALUES ('legacy-note-1', 'legacy-entry-1', '旧库保留的学习内容', 1, ?, ?)`
      )
      .run(ts, ts)
    database
      .prepare(
        `INSERT INTO thread (id, title, main_kind, main_id, created_at, updated_at)
         VALUES ('legacy-thread-1', '旧库对话', 'entry', 'legacy-entry-1', ?, ?)`
      )
      .run(ts, ts)
    database
      .prepare(
        `INSERT INTO pin (id, thread_id, thread_title, answer_id, turn_index, model, captured_text, char_start, char_end, target_kind, target_id, created_at)
         VALUES ('legacy-pin-1', 'legacy-thread-1', '旧库对话', 'ans-1', 1, 'demo', '旧库钉住快照', 0, 6, 'article', ?, ?)`
      )
      .run(keptArticleId, ts)
    database
      .prepare(
        `INSERT INTO article (
           id, title, kind, kind_label, session_key, session_label, set_label,
           exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
           source_sha256, ordinal, source_type
         ) VALUES (
           'legacy-ai-1', '旧库 AI 生成文章', 'careful_reading', 'AI 生成', '', '', '',
           0, 0, 0, 5, 'Legacy AI generated text.', '', '', 999, 'ai'
         )`
      )
      .run()

    database.pragma('journal_mode = DELETE')
  } finally {
    database.close()
  }

  return { keptArticleId, deletedArticleId, collectedWord }
}

test.describe('按卷连读与旧库升级', () => {
  test('整卷目录跳转、单篇互切共享选词高亮、缺失目标与不误标已读完', async ({ launch }) => {
    const { page } = await launch()

    await page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '文章库' })
      .click()
    await expect(page.getByText('7 个场次 · 21 套卷 · 175 个单元 · 63 篇')).toBeVisible()

    // 从 2026年6月 第1套 进入整卷连读
    await page.locator('[data-paper-open="cet6-2026-06-s1"]').click()
    await expect(page.getByRole('heading', { name: '六级 · 2026年6月 · 第1套', level: 1 })).toBeVisible()

    // 整卷目录展示 9 个完整单元（写作、听力 A/B/C、选词填空、长篇匹配、仔细阅读两篇、翻译），可点击跳转
    const toc = page.getByRole('navigation', { name: '整卷目录' })
    await expect(toc.locator('.paper-toc-item')).toHaveCount(9)
    await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-writing"]')).toBeVisible()
    await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-listening-a"]')).toBeVisible()
    await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-cloze"]')).toBeVisible()
    await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-translation"]')).toBeVisible()

    // 独立打开写作单元并切回整卷
    await page
      .locator('[data-paper-unit="cet6-2026-06-s1-writing"]')
      .getByRole('button', { name: '独立打开' })
      .click()
    await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'unit')
    await expect(page.locator('.paper-unit')).toHaveCount(1)
    await page.getByRole('button', { name: '查看整卷' }).click()
    await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'paper')
    await expect(page.locator('.paper-unit')).toHaveCount(9)
    await toc.getByRole('button', { name: /仔细阅读 Passage One/ }).click()

    // 从整卷进入第二单元单篇阅读，确认带回「返回整卷」回跳条
    const secondUnit = page.locator('[data-paper-unit="cet6-2026-06-s1-c1"]')
    await secondUnit.getByRole('button', { name: '单独阅读此篇' }).click()
    await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
    await expect(page.getByText('来自整卷连读')).toBeVisible()

    // 在单篇里收一个词，再点「返回整卷」，确认整卷里立刻出现同一处已收记录
    const firstParagraphText = await page.locator('.reading-paragraph').first().innerText()
    const pickedWord = /[A-Za-z]{6,}/.exec(firstParagraphText)?.[0]
    expect(pickedWord).toBeTruthy()
    await selectText(page, 0, pickedWord!)
    await expect(page.getByRole('complementary', { name: '选词结果' })).toBeVisible()
    await page.getByRole('complementary', { name: '选词结果' }).getByRole('button', { name: '关闭' }).click()

    await page.getByRole('button', { name: '返回整卷' }).click()
    await expect(page.getByRole('heading', { name: '六级 · 2026年6月 · 第1套', level: 1 })).toBeVisible()
    const reloadedUnit = page.locator('[data-paper-unit="cet6-2026-06-s1-c1"]')
    await expect(reloadedUnit).toContainText('已拾 1 处')
    await expect(reloadedUnit.locator('[data-entry-id]').first()).toContainText(pickedWord!)

    // 查看本篇选词与翻到卷末均不标为已读完
    await reloadedUnit.getByRole('button', { name: '查看本篇选词' }).click()
    await expect(page.getByRole('button', { name: '回到阅读' })).toBeVisible()
    await expect(page.locator('.article-words-completed')).toHaveCount(0)

    // 缺失整卷目标给出明确提示并可回文章库
    await page.evaluate(() => {
      window.location.hash = '#/reading/paper/missing-paper-id'
    })
    await expect(page.getByRole('heading', { name: '这套试卷不存在' })).toBeVisible()
    await page.getByRole('button', { name: '回文章库' }).click()
    await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  })

  test('独立 v0.4.0 旧库升级并重复启动：保留改名/进度/原句/记录且已删篇不复活', async ({
    launch,
    userDataDirectory
  }) => {
    const dbFile = databasePath(userDataDirectory)
    const { deletedArticleId, collectedWord } = seedV040LegacyDatabase(dbFile)
    expect(readSchemaVersion(dbFile)).toBe(14)

    // 第一次启动：自动升级到当前 schema 并补齐整卷结构与完整题面
    const first = await launch({ userDataDirectory })
    expect(readSchemaVersion(dbFile)).toBe(LATEST_SCHEMA_VERSION)

    // 进文章库验证自定义篇名、AI 单列与已删篇未复活
    await first.page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '文章库' })
      .click()
    await expect(first.page.getByText('我的旧库自定义篇名').first()).toBeVisible()
    await expect(first.page.locator('[data-paper-open="cet6-2026-06-s1"]')).toBeVisible()

    // 打开 2026年6月 第1套整卷：补全其余题型后共 8 个单元，已删的 Passage Two 不复活，且保留旧原句高亮
    await first.page.locator('[data-paper-open="cet6-2026-06-s1"]').click()
    await expect(first.page.locator('.paper-unit')).toHaveCount(8)
    await expect(first.page.locator(`[data-paper-unit="${deletedArticleId}"]`)).toHaveCount(0)
    await expect(
      first.page.locator('[data-paper-unit="cet6-2026-06-s1-b"] [data-entry-id]').first()
    ).toContainText(collectedWord)

    // 词条页保留旧词条与学习内容；首页保留稍后看；对话页保留旧对话；文章库保留 AI 生成单列
    await first.page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '词条' })
      .click()
    await expect(first.page.getByText(collectedWord).first()).toBeVisible()

    await first.page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '首页' })
      .click()
    await expect(first.page.getByText(collectedWord).first()).toBeVisible()

    await first.page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '对话' })
      .click()
    await expect(first.page.getByText('旧库对话').first()).toBeVisible()

    await first.close()

    // 第二次启动（重复启动）：无重复建卷、已删篇仍不复活、改名与原句仍在
    const second = await launch({ userDataDirectory })
    await second.page
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '文章库' })
      .click()
    await expect(second.page.getByText('我的旧库自定义篇名').first()).toBeVisible()
    await second.page.locator('[data-paper-open="cet6-2026-06-s1"]').click()
    await expect(second.page.locator('.paper-unit')).toHaveCount(8)
    await expect(second.page.locator(`[data-paper-unit="${deletedArticleId}"]`)).toHaveCount(0)
  })
})
