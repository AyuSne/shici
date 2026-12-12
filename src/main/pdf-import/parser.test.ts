import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildSampleCetPdf, buildSyntheticPdf } from '../../testing/pdf-fixture'
import { parseCetPdfFile } from './parser'

describe('离线四六级 PDF 识别与安全预览解析', () => {
  let dir: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shici-pdf-parser-'))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('按真实章节与结构识别改名后的四级卷，并标记为仅结构兼容', async () => {
    const filePath = join(dir, 'unrelated-random-name.pdf')
    await writeFile(filePath, buildSampleCetPdf({ examType: 'cet4' }))

    const result = await parseCetPdfFile(filePath)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    const { preview } = result
    expect(preview.examType).toBe('cet4')
    expect(preview.examLabel).toBe('四级')
    expect(preview.sessionKey).toBe('2027-06')
    expect(preview.setLabel).toBe('第1套')
    expect(preview.source.pageCount).toBe(4)
    expect(preview.source.compatibility).toBe('compatible')
    expect(preview.source.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(preview.hasAnomalies).toBe(false)
    expect(preview.statusBanner).toContain('未发现明显异常')
    expect(preview.statusBanner).not.toContain('逐字正确')

    // 保留作文给定句、Answer Sheet 提示与翻译中文原题
    const writing = preview.sections.find((s) => s.kind === 'writing')
    expect(writing?.givenSentence).toContain('Campus robots are changing student life.')
    expect(writing?.directions).toContain('Answer Sheet 1')

    const translation = preview.sections.find((s) => s.kind === 'translation')
    expect(translation?.chinesePassage).toContain('科技进步使中国的医疗事业得到快速发展')
    expect(translation?.directions).toContain('Answer Sheet 2')

    // 三列词库按 A-O 完整解析并保留每项原页位置
    const cloze = preview.sections.find((s) => s.kind === 'banked_cloze')
    expect(cloze?.wordBank).toHaveLength(15)
    expect(cloze?.wordBank.map((w) => w.letter).join('')).toBe('ABCDEFGHIJKLMNO')
    const lItem = cloze?.wordBank.find((w) => w.letter === 'L')
    expect(lItem?.word).toBe('notwithstanding')
    expect(lItem?.region.page).toBe(2)

    // 长篇匹配剥离中文夹注
    const longMatch = preview.sections.find((s) => s.kind === 'long_match')
    expect(longMatch?.paragraphs[0]?.annotations).toEqual([
      { surface: 'nomadically', gloss: '像游牧民那样' }
    ])
  })

  it('识别第三套听力明确省略为 omitted 而非异常', async () => {
    const filePath = join(dir, 'cet6-set3-omitted.pdf')
    await writeFile(
      filePath,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2027 年 6 月大学英语六级考试真题（第 3 套）',
        omitListening: true
      })
    )

    const result = await parseCetPdfFile(filePath)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    const listening = result.preview.sections.find((s) => s.kind === 'listening')
    expect(listening?.status).toBe('omitted')
    expect(listening?.omissionNotice).toContain('本套听力内容与第一二套相同')
    expect(result.preview.counts.omittedSections).toBe(1)
    expect(result.preview.hasAnomalies).toBe(false)
  })

  it('捕获跨页断词、双栏选项、缺失题号与词库遗漏，并提供可直达原页的位置', async () => {
    const filePath = join(dir, 'mixed-anomalies.pdf')
    await writeFile(
      filePath,
      buildSampleCetPdf({
        examType: 'cet6',
        doubleColumnOptions: true,
        crossPageHyphen: true,
        missingQuestion48: true,
        incompleteWordBank: true
      })
    )

    const result = await parseCetPdfFile(filePath)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    const { preview } = result
    expect(preview.hasAnomalies).toBe(true)

    const kinds = preview.anomalies.map((a) => a.kind)
    expect(kinds).toContain('cross-page-hyphen')
    expect(kinds).toContain('incomplete-word-bank')
    expect(kinds).toContain('missing-question')

    // 跨页断词正确拼接并指向原页位置
    const longMatch = preview.sections.find((s) => s.kind === 'long_match')
    expect(longMatch?.paragraphs[1]?.text).toContain('collaboration')
    const crossAnomaly = preview.anomalies.find((a) => a.kind === 'cross-page-hyphen')
    expect(crossAnomaly?.region.page).toBe(2)

    // 双栏选项正确拆成 4 项，每项有原页位置
    const listening = preview.sections.find((s) => s.kind === 'listening')
    expect(listening?.questions[0]?.layout).toBe('double-column')
    expect(listening?.questions[0]?.options.map((o) => o.letter)).toEqual(['A', 'B', 'C', 'D'])
    expect(listening?.questions[0]?.options[1]?.region.x).toBeGreaterThan(
      listening!.questions[0]!.options[0]!.region.x
    )
  })

  it('排除合订本标准答案/解析/范文/参考译文，并隔离题面内疑似混入答案', async () => {
    const filePath = join(dir, 'booklet-with-answers.pdf')
    await writeFile(
      filePath,
      buildSampleCetPdf({
        examType: 'cet6',
        appendAnswerBooklet: true,
        injectInlineAnswerLeak: true
      })
    )

    const result = await parseCetPdfFile(filePath)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return

    const { preview } = result
    // 排除项和隔离项被记录
    const excluded = preview.excludedBlocks.filter((b) => b.disposition === 'excluded')
    const quarantined = preview.excludedBlocks.filter((b) => b.disposition === 'quarantined')
    expect(excluded.length).toBeGreaterThan(0)
    expect(quarantined.length).toBeGreaterThan(0)
    expect(preview.counts.excludedCount).toBe(excluded.length)
    expect(preview.counts.quarantinedCount).toBe(quarantined.length)

    // 疑似答案混入所在章节必须标为 needs-review，不能标成 reliable
    const p1 = preview.sections.find((s) => s.id === 'part-3-section-c-p1')
    expect(p1?.status).toBe('needs-review')

    // 答案、范文、参考译文与疑似泄露绝不进入可收录 sections
    const serializedSections = JSON.stringify(preview.sections)
    expect(serializedSections).not.toContain('First and foremost, this model essay')
    expect(serializedSections).not.toContain('1-5 ABACD')
    expect(serializedSections).not.toContain('Technological progress has enabled rapid development')
    expect(serializedSections).not.toContain('【参考答案】')
    expect(serializedSections).not.toContain('清晰的举报渠道可降低风险')

    // 原题提示、作文给定句、翻译中文原题依然保留可见
    expect(serializedSections).toContain('Answer Sheet 1')
    expect(serializedSections).toContain('With growing globalization, students value cultural confidence.')
    expect(serializedSections).toContain('科技进步使中国的医疗事业得到快速发展')
  })

  it('拒绝损坏文件、不可打开文件、纯图扫描件与非四六级结构文件', async () => {
    // 1. 不可打开（不存在）
    const missing = await parseCetPdfFile(join(dir, 'does-not-exist.pdf'))
    expect(missing.status).toBe('rejected')
    if (missing.status === 'rejected') {
      expect(missing.reason).toBe('unopenable')
    }

    // 2. 损坏文件
    const corruptPath = join(dir, 'corrupt.pdf')
    await writeFile(corruptPath, Buffer.from('NOT-A-VALID-PDF-HEADER-%%%%', 'utf8'))
    const corrupt = await parseCetPdfFile(corruptPath)
    expect(corrupt.status).toBe('rejected')
    if (corrupt.status === 'rejected') {
      expect(corrupt.reason).toBe('corrupted')
    }

    // 3. 扫描件（有页但无可用文字层）
    const scanPath = join(dir, 'scanned.pdf')
    await writeFile(scanPath, buildSyntheticPdf([{ imageOnly: true }, { imageOnly: true }]))
    const scan = await parseCetPdfFile(scanPath)
    expect(scan.status).toBe('rejected')
    if (scan.status === 'rejected') {
      expect(scan.reason).toBe('scanned-image-only')
    }

    // 4. 主要结构不明（普通英文文档，没有四六级试卷结构）
    const plainPath = join(dir, 'plain-article.pdf')
    await writeFile(
      plainPath,
      buildSyntheticPdf([
        {
          items: [
            { x: 40, y: 60, text: 'Quarterly Engineering Report 2027' },
            { x: 40, y: 90, text: 'This document summarizes server latency and throughput.' },
            { x: 40, y: 120, text: 'No exam sections or reading passages appear here.' }
          ]
        }
      ])
    )
    const plain = await parseCetPdfFile(plainPath)
    expect(plain.status).toBe('rejected')
    if (plain.status === 'rejected') {
      expect(plain.reason).toBe('unrecognized-structure')
    }

    // 5. 仅有 Part I / Part II 标题但无真实四六级试题结构的普通文档也必须拒绝
    const fakePartsPath = join(dir, 'fake-parts.pdf')
    await writeFile(
      fakePartsPath,
      buildSyntheticPdf([
        {
          items: [
            { x: 40, y: 60, text: 'Part I Overview' },
            { x: 40, y: 90, text: 'General project notes without exam directions or questions.' },
            { x: 40, y: 130, text: 'Part II Summary' },
            { x: 40, y: 160, text: 'Closing remarks for internal review.' }
          ]
        }
      ])
    )
    const fakeParts = await parseCetPdfFile(fakePartsPath)
    expect(fakeParts.status).toBe('rejected')
    if (fakeParts.status === 'rejected') {
      expect(fakeParts.reason).toBe('unrecognized-structure')
    }
  })
})
