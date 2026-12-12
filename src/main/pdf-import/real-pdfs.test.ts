import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseCetPdfFile } from './parser'

const ROOT = process.cwd()
const FIRST_BATCH_PATH = join(ROOT, 'docs', 'first-batch-pdfs.json')
const HAS_REAL_PDFS =
  existsSync(FIRST_BATCH_PATH) &&
  existsSync(join(ROOT, '真题PDF', '六级', '2026年6月英语六级真题(第1套).pdf'))

describe.skipIf(!HAS_REAL_PDFS)('首批 21 份真实六级 PDF 与真实四级 PDF 离线复验', () => {
  it('首批 21 份六级 PDF 全部识别为已验证样本，结构完整且第 3 套识别听力省略', async () => {
    const manifest = JSON.parse(readFileSync(FIRST_BATCH_PATH, 'utf8')) as {
      files: Array<{ year: number; month: number; set: number; path: string; pages: number; sha256: string }>
    }
    expect(manifest.files).toHaveLength(21)

    for (const entry of manifest.files) {
      const fullPath = join(ROOT, entry.path)
      const res = await parseCetPdfFile(fullPath)
      expect(res.status, `${entry.path} 应该解析成功`).toBe('ready')
      if (res.status !== 'ready') continue

      const { preview } = res
      expect(preview.source.compatibility, entry.path).toBe('verified-sample')
      expect(preview.source.sha256, entry.path).toBe(entry.sha256)
      expect(preview.source.pageCount, entry.path).toBe(entry.pages)
      expect(preview.examType, entry.path).toBe('cet6')
      expect(preview.examSet, entry.path).toBe(entry.set)

      // 必须识别出核心四个部分（写作、听力、阅读 A/B/C、翻译）
      const kinds = new Set(preview.sections.map((s) => s.kind))
      expect(kinds.has('writing'), `${entry.path} writing`).toBe(true)
      expect(kinds.has('listening'), `${entry.path} listening`).toBe(true)
      expect(kinds.has('banked_cloze'), `${entry.path} banked_cloze`).toBe(true)
      expect(kinds.has('long_match'), `${entry.path} long_match`).toBe(true)
      expect(kinds.has('careful_reading'), `${entry.path} careful_reading`).toBe(true)
      expect(kinds.has('translation'), `${entry.path} translation`).toBe(true)

      // 选词填空词库应为 15 词 A-O
      const cloze = preview.sections.find((s) => s.kind === 'banked_cloze')
      expect(cloze?.wordBank.length, `${entry.path} wordBank`).toBe(15)

      // 翻译中文原题必须保留
      const translation = preview.sections.find((s) => s.kind === 'translation')
      expect((translation?.chinesePassage ?? '').length, `${entry.path} translation`).toBeGreaterThan(20)

      // 第 3 套的听力明确省略
      if (entry.set === 3) {
        const listening = preview.sections.find((s) => s.kind === 'listening')
        expect(listening?.status, `${entry.path} set3 listening omitted`).toBe('omitted')
      }
    }
  }, 30_000)

  it('同版式真实四级 PDF 识别为仅结构兼容的四级卷', async () => {
    const cet4Samples = [
      join(ROOT, '真题PDF', '四级', '2026年6月英语四级真题(第1套).pdf'),
      join(ROOT, '真题PDF', '四级', '2026年6月英语四级真题(第3套).pdf')
    ].filter((p) => existsSync(p))

    expect(cet4Samples.length).toBeGreaterThan(0)
    for (const filePath of cet4Samples) {
      const res = await parseCetPdfFile(filePath)
      expect(res.status, filePath).toBe('ready')
      if (res.status !== 'ready') continue
      expect(res.preview.examType, filePath).toBe('cet4')
      expect(res.preview.examLabel, filePath).toBe('四级')
      expect(res.preview.source.compatibility, filePath).toBe('compatible')
      expect(res.preview.sections.length, filePath).toBeGreaterThanOrEqual(6)
    }
  }, 15_000)
})
