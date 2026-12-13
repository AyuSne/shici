import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  fixtureArticle,
  fixtureManifest,
  writeCorpusDirectory,
  type FixtureEntry
} from '../../testing/corpus-fixture'
import { openDatabase, type AppDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { importCorpus } from './import'

let directory: string
let database: AppDatabase

const corpusDirectory = resolve(process.cwd(), 'docs/corpus')

function count(table: 'article' | 'paragraph' | 'sentence' | 'annotation'): number {
  return (database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'english-learning-corpus-'))
  database = openDatabase(join(directory, 'test.db'))
  migrate(database)
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('importCorpus', () => {
  it('导入首批 63 篇，段落、句子与注释逐条落库', () => {
    const manifest = JSON.parse(
      readFileSync(join(corpusDirectory, 'manifest.json'), 'utf8')
    ) as {
      articles: { stats: { paragraphs: number; sentences: number }; annotations: number }[]
    }
    const expected = manifest.articles.reduce(
      (total, article) => ({
        paragraphs: total.paragraphs + article.stats.paragraphs,
        sentences: total.sentences + article.stats.sentences,
        annotations: total.annotations + article.annotations
      }),
      { paragraphs: 0, sentences: 0, annotations: 0 }
    )

    const report = importCorpus(database, { directory: corpusDirectory })

    expect(report).toMatchObject({ total: 63, imported: 63, updated: 0, skipped: 0 })
    expect(report.failed).toEqual([])
    expect(count('article')).toBe(63)
    expect(count('paragraph')).toBe(expected.paragraphs)
    expect(count('sentence')).toBe(expected.sentences)
    expect(count('annotation')).toBe(expected.annotations)
  })

  it('重复导入不新增副本', () => {
    importCorpus(database, { directory: corpusDirectory })

    const report = importCorpus(database, { directory: corpusDirectory })

    expect(report).toMatchObject({ total: 63, imported: 0, updated: 0, skipped: 63 })
    expect(report.failed).toEqual([])
    expect(count('article')).toBe(63)
  })
})

function validEntry(id: string, options: { sha256?: string; sentences?: string[][] } = {}): FixtureEntry {
  return fixtureArticle({
    id,
    sentences: options.sentences ?? [
      ['Reading widely makes hard sentences easier.', 'Context carries most of the meaning.'],
      ['A second paragraph keeps the habit going.']
    ],
    sha256: options.sha256
  })
}

function brokenEntry(id: string): FixtureEntry {
  const entry = validEntry(id)
  const paragraphs = entry.json.paragraphs as {
    sentences: { text: string }[]
  }[]
  const first = paragraphs[0]?.sentences[0]
  if (!first) {
    throw new Error('fixture 没有句子')
  }
  first.text = 'This sentence no longer matches the stored range.'
  return entry
}

describe('importCorpus 的失败与更新', () => {
  it('单篇坏掉时其余篇照常入库，失败项带原因', () => {
    const good = validEntry('fixture-2024-06-s1-c1')
    const broken = brokenEntry('fixture-2024-06-s1-c2')
    const missingFile = validEntry('fixture-2024-06-s2-c1')
    const manifest = fixtureManifest([good, broken, missingFile])
    writeCorpusDirectory(directory, [good, broken], { manifest })

    const report = importCorpus(database, { directory })

    expect(report.total).toBe(3)
    expect(report.imported).toBe(1)
    expect(report.failed.map((failure) => failure.id)).toEqual([
      broken.id,
      missingFile.id
    ])
    expect(report.failed[0]?.reason).toContain('与正文对不上')
    expect(report.failed[1]?.reason).toContain('读不出来')
    expect(count('article')).toBe(1)
    expect(
      (database.prepare('SELECT COUNT(*) AS n FROM sentence').get() as { n: number }).n
    ).toBe(3)
  })

  it('文章清单坏掉时一条也不导入，并报清单的原因', () => {
    writeCorpusDirectory(directory, [], { manifest: '{ 不是 JSON' })

    const report = importCorpus(database, { directory })

    expect(report).toMatchObject({ total: 0, imported: 0, updated: 0, skipped: 0 })
    expect(report.failed).toHaveLength(1)
    expect(report.failed[0]?.id).toBe('manifest')
    expect(count('article')).toBe(0)
  })

  it('清单里单项不合法时只丢那一条，其余照常导入', () => {
    const first = validEntry('fixture-2024-06-s1-c1')
    const second = validEntry('fixture-2024-06-s1-c2')
    const manifest = fixtureManifest([first, second]) as {
      articles: { sha256: string }[]
    }
    const secondEntry = manifest.articles[1]
    if (!secondEntry) {
      throw new Error('fixture 清单没有第二项')
    }
    secondEntry.sha256 = 'not-a-hash'
    writeCorpusDirectory(directory, [first, second], { manifest })

    const report = importCorpus(database, { directory })

    expect(report).toMatchObject({ total: 2, imported: 1, updated: 0, skipped: 0 })
    expect(report.failed).toEqual([
      { id: second.id, reason: 'fixture-2024-06-s1-c2 的源文件哈希不是 64 位十六进制' }
    ])
    expect(count('article')).toBe(1)
  })

  it('源文件哈希变了就按新内容重写这篇，阅读位置保留且不产生副本', () => {
    const original = validEntry('fixture-2024-06-s1-c1')
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })
    database
      .prepare(
        `UPDATE article SET last_opened_at = ?, last_paragraph_id = ?, last_sentence_index = ?
         WHERE id = ?`
      )
      .run('2026-11-17T02:00:00.000Z', '2', 0, original.id)

    const replaced = fixtureArticle({
      id: original.id,
      sha256: 'f'.repeat(64),
      sentences: [
        ['The source PDF was replaced.', 'Only one paragraph is left.'],
        ['A third sentence arrives.']
      ]
    })
    writeCorpusDirectory(directory, [replaced])

    const report = importCorpus(database, { directory })

    expect(report).toMatchObject({ total: 1, imported: 0, updated: 1, skipped: 0 })
    expect(count('article')).toBe(1)
    expect(
      (database.prepare('SELECT COUNT(*) AS n FROM sentence').get() as { n: number }).n
    ).toBe(3)
    expect(
      database.prepare('SELECT body_text, last_paragraph_id FROM article WHERE id = ?').get(original.id)
    ).toEqual({
      body_text: 'The source PDF was replaced. Only one paragraph is left.\n\nA third sentence arrives.',
      last_paragraph_id: '2'
    })
  })

  it('重写后原来的段落没了，就清空阅读位置', () => {
    const original = validEntry('fixture-2024-06-s1-c1')
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })
    database
      .prepare(
        `UPDATE article SET last_opened_at = ?, last_paragraph_id = ?, last_sentence_index = ?
         WHERE id = ?`
      )
      .run('2026-11-17T02:00:00.000Z', '2', 0, original.id)

    const replaced = fixtureArticle({
      id: original.id,
      sha256: 'e'.repeat(64),
      sentences: [['The replaced source now has a single paragraph.']]
    })
    writeCorpusDirectory(directory, [replaced])

    importCorpus(database, { directory })

    expect(
      database
        .prepare('SELECT last_paragraph_id, last_sentence_index FROM article WHERE id = ?')
        .get(original.id)
    ).toEqual({ last_paragraph_id: null, last_sentence_index: null })
  })

  it('导入首批 63 篇同时建立 21 套卷与 175 个单元（含 63 篇阅读单元），不复制正文', () => {
    const report = importCorpus(database, { directory: corpusDirectory })
    expect(report).toMatchObject({ total: 63, imported: 63, failed: [] })
    expect(database.prepare('SELECT COUNT(*) AS n FROM exam_paper').get()).toEqual({ n: 21 })
    expect(database.prepare('SELECT COUNT(*) AS n FROM paper_unit').get()).toEqual({ n: 175 })
    expect(
      database.prepare('SELECT COUNT(*) AS n FROM paper_unit WHERE article_id IS NOT NULL').get()
    ).toEqual({ n: 63 })
  })

  it('源 PDF 哈希未变时也会补入缺失的整卷与单元结构', () => {
    const original = validEntry('cet6-2024-06-s1-c1')
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })
    // 模拟旧库已有文章且哈希相同，但还没有 exam_paper / paper_unit
    database.prepare('DELETE FROM exam_paper').run()
    expect(database.prepare('SELECT COUNT(*) AS n FROM paper_unit').get()).toEqual({ n: 0 })

    const report = importCorpus(database, { directory })
    expect(report).toMatchObject({ total: 1, imported: 0, updated: 0, skipped: 1, failed: [] })
    expect(database.prepare('SELECT COUNT(*) AS n FROM exam_paper').get()).toEqual({ n: 1 })
    expect(database.prepare('SELECT COUNT(*) AS n FROM paper_unit').get()).toEqual({ n: 1 })
  })

  it('源文件哈希变化且兼容已收原句时，原地更新段落与句子，不级联删除原句关联', () => {
    const original = validEntry('cet6-2024-06-s1-c1', {
      sentences: [
        ['Reading widely makes hard sentences easier.', 'Context carries most of the meaning.'],
        ['A second paragraph keeps the habit going.']
      ]
    })
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })

    // 在第一段第一句收下 "widely"
    database
      .prepare(
        `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
         VALUES ('we-widely', 'widely', 'widely', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`
      )
      .run()
    database
      .prepare(
        `INSERT INTO entry_sentence (id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at)
         VALUES ('es-widely', 'we-widely', ?, '1', 0, 'widely', 8, 14, '2026-12-01T10:00:00.000Z')`
      )
      .run(original.id)

    // 换文件：第一句保持原样，第二段更新并新增第三段
    const replaced = fixtureArticle({
      id: original.id,
      sha256: 'c'.repeat(64),
      sentences: [
        ['Reading widely makes hard sentences easier.', 'Context carries most of the meaning.'],
        ['A revised second paragraph keeps the habit going.'],
        ['A brand new third paragraph arrives.']
      ]
    })
    writeCorpusDirectory(directory, [replaced])

    const report = importCorpus(database, { directory })
    expect(report).toMatchObject({ total: 1, imported: 0, updated: 1, skipped: 0, failed: [] })
    expect(
      database.prepare('SELECT id, surface, char_start, char_end FROM entry_sentence WHERE id = ?').get('es-widely')
    ).toEqual({ id: 'es-widely', surface: 'widely', char_start: 8, char_end: 14 })
    expect(count('paragraph')).toBe(3)
  })

  it('已有人工确认的校对时，随包刷新保留本机修正，不覆盖正文', () => {
    const original = validEntry('cet6-2024-06-s1-c1', {
      sentences: [['Reading widely makes hard sentences easier.']]
    })
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })

    const unit = database
      .prepare('SELECT id, paper_id FROM paper_unit WHERE article_id = ?')
      .get(original.id) as { id: string; paper_id: string }
    database
      .prepare('UPDATE paper_unit SET manual_override = 1 WHERE id = ?')
      .run(unit.id)

    const replaced = fixtureArticle({
      id: original.id,
      sha256: 'e'.repeat(64),
      sentences: [['A completely different opening sentence arrives.']]
    })
    writeCorpusDirectory(directory, [replaced])

    const report = importCorpus(database, { directory })
    expect(report.updated).toBe(0)
    expect(report.failed).toHaveLength(1)
    expect(report.failed[0]!.reason).toContain('人工确认的校对')
    expect(
      database.prepare('SELECT body_text FROM article WHERE id = ?').get(original.id)
    ).toEqual({ body_text: 'Reading widely makes hard sentences easier.' })
  })

  it('源文件哈希变化但会破坏已收原句时，保留旧文与原句并给出原因', () => {
    const original = validEntry('cet6-2024-06-s1-c1', {
      sentences: [
        ['Reading widely makes hard sentences easier.', 'Context carries most of the meaning.']
      ]
    })
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })

    database
      .prepare(
        `INSERT INTO word_entry (id, main_form, normalized_key, created_at, last_collected_at)
         VALUES ('we-widely', 'widely', 'widely', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`
      )
      .run()
    database
      .prepare(
        `INSERT INTO entry_sentence (id, entry_id, article_id, paragraph_id, sentence_ordinal, surface, char_start, char_end, collected_at)
         VALUES ('es-widely', 'we-widely', ?, '1', 0, 'widely', 8, 14, '2026-12-01T10:00:00.000Z')`
      )
      .run(original.id)

    // 换文件：第一句被彻底改写，原句区间不再匹配 "widely"
    const incompatible = fixtureArticle({
      id: original.id,
      sha256: 'd'.repeat(64),
      sentences: [['Completely rewritten first sentence without that word.']]
    })
    writeCorpusDirectory(directory, [incompatible])

    const report = importCorpus(database, { directory })
    expect(report).toMatchObject({ total: 1, imported: 0, updated: 0, skipped: 0 })
    expect(report.failed).toHaveLength(1)
    expect(report.failed[0]?.id).toBe(original.id)
    expect(report.failed[0]?.reason).toContain('保留旧文')

    // 旧文与原句关联都完整保留
    expect(database.prepare('SELECT body_text FROM article WHERE id = ?').get(original.id)).toEqual({
      body_text: 'Reading widely makes hard sentences easier. Context carries most of the meaning.'
    })
    expect(database.prepare('SELECT COUNT(*) AS n FROM entry_sentence').get()).toEqual({ n: 1 })
  })

  it('刷新写入中途失败时整笔回滚，旧文与原句不受影响', () => {
    const originalSha = 'a'.repeat(64)
    const original = validEntry('cet6-2024-06-s1-c1', { sha256: originalSha })
    writeCorpusDirectory(directory, [original])
    importCorpus(database, { directory })

    // 用触发器模拟写入 annotation 时中途失败
    database.exec(`
      CREATE TRIGGER fail_on_annotation_insert
      BEFORE INSERT ON annotation
      BEGIN
        SELECT RAISE(ABORT, 'simulated refresh crash');
      END;
    `)

    const replaced = fixtureArticle({
      id: original.id,
      sha256: 'b'.repeat(64),
      sentences: [
        ['Reading widely makes hard sentences easier.', 'Context carries most of the meaning.'],
        ['A second paragraph keeps the habit going.']
      ],
      annotations: [{ surface: 'Context', gloss: '语境', paragraph: 0, sentence: 1 }]
    })
    writeCorpusDirectory(directory, [replaced])

    const report = importCorpus(database, { directory })
    expect(report.failed).toHaveLength(1)
    expect(report.failed[0]?.reason).toContain('simulated refresh crash')
    // 源哈希和正文均已回滚为旧版
    expect(
      database.prepare('SELECT source_sha256 FROM article WHERE id = ?').get(original.id)
    ).toEqual({ source_sha256: originalSha })
  })
})
