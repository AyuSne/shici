import { basename } from 'node:path'
import type {
  PdfCrossPageJoin,
  PdfExamPreview,
  PdfExamType,
  PdfExcludedBlock,
  PdfPageRegion,
  PdfPreviewAnnotation,
  PdfPreviewAnomaly,
  PdfPreviewOption,
  PdfPreviewParagraph,
  PdfPreviewQuestion,
  PdfPreviewSection,
  PdfPreviewStartResult,
  PdfPreviewWordBankItem
} from '../../shared/pdf-preview'
import {
  extractPdfDocument,
  PdfExtractCancelledError,
  PdfExtractError,
  type ExtractedPdfDocument,
  type ExtractedPdfPage,
  type ExtractedTextItem
} from './extract'
import {
  matchExcludedSectionHeading,
  matchQuarantinedInlineLeak
} from './safety'
import { loadVerifiedSampleLookup, type VerifiedSampleLookup } from './verified-samples'

type VisualRow = {
  page: number
  pageWidth: number
  pageHeight: number
  x: number
  y: number
  width: number
  height: number
  text: string
  items: ExtractedTextItem[]
}

const CJK_RE = /[\u4e00-\u9fff]/
const GLOSS_RE = /\s*[（(]([^()（）]*[\u4e00-\u9fff][^()（）]*)[）)]/g
const OPEN_QUOTES = new Set(['“', '‘', '«', '「', '『'])
const CLOSE_QUOTES = new Set(['”', '’', '»', '」', '』'])

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function normalizeRegion(
  page: number,
  pageWidth: number,
  pageHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
  label?: string
): PdfPageRegion {
  const safeW = Math.max(1, pageWidth)
  const safeH = Math.max(1, pageHeight)
  return {
    page,
    x: clamp01(x / safeW),
    y: clamp01(y / safeH),
    width: clamp01(Math.max(width, 12) / safeW),
    height: clamp01(Math.max(height, 10) / safeH),
    ...(label ? { label } : {})
  }
}

function regionOfRow(row: VisualRow, label?: string): PdfPageRegion {
  return normalizeRegion(
    row.page,
    row.pageWidth,
    row.pageHeight,
    row.x,
    row.y,
    row.width,
    row.height,
    label
  )
}

function regionOfItems(
  page: number,
  pageWidth: number,
  pageHeight: number,
  items: ExtractedTextItem[],
  label?: string
): PdfPageRegion {
  if (items.length === 0) {
    return { page, x: 0.05, y: 0.05, width: 0.9, height: 0.04, ...(label ? { label } : {}) }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const item of items) {
    minX = Math.min(minX, item.x)
    minY = Math.min(minY, item.y)
    maxX = Math.max(maxX, item.x + item.width)
    maxY = Math.max(maxY, item.y + item.height)
  }
  return normalizeRegion(page, pageWidth, pageHeight, minX, minY, maxX - minX, maxY - minY, label)
}

function mergeRowRegions(rows: VisualRow[], label?: string): PdfPageRegion {
  if (rows.length === 0) {
    return { page: 1, x: 0.05, y: 0.05, width: 0.9, height: 0.08, ...(label ? { label } : {}) }
  }
  const firstPage = rows[0]!.page
  const samePage = rows.filter((r) => r.page === firstPage)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const r of samePage) {
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.width)
    maxY = Math.max(maxY, r.y + r.height)
  }
  return normalizeRegion(
    firstPage,
    samePage[0]!.pageWidth,
    samePage[0]!.pageHeight,
    minX,
    minY,
    maxX - minX,
    maxY - minY,
    label
  )
}

function joinRowItemsText(items: ExtractedTextItem[]): string {
  const parts: string[] = []
  let i = 0
  while (i < items.length) {
    const token = items[i]!.text
    if (OPEN_QUOTES.has(token) && i + 1 < items.length) {
      parts.push(token + items[i + 1]!.text)
      i += 2
      continue
    }
    if (CLOSE_QUOTES.has(token) && parts.length > 0) {
      parts[parts.length - 1] += token
      i += 1
      continue
    }
    parts.push(token)
    i += 1
  }

  let out = ''
  for (const part of parts) {
    if (!out) {
      out = part
    } else if (out.endsWith('-') && /^[A-Za-z]/.test(part)) {
      out += part
    } else if (/^[,.;:?!)\]]/.test(part)) {
      out += part
    } else if (CJK_RE.test(out[out.length - 1]!) && CJK_RE.test(part[0]!)) {
      out += part
    } else {
      out += ` ${part}`
    }
  }
  return out.replace(/[ \t]+/g, ' ').trim()
}

function isPageNoise(row: VisualRow): boolean {
  const text = row.text.trim()
  if (text === '') return true
  if (/^https?:\/\//i.test(text)) return true
  if (/^\d{1,2}$/.test(text) && (row.y < 55 || row.y > row.pageHeight - 55)) return true
  if (/^第\s*\d+\s*页(?:\s*共\s*\d+\s*页)?$/.test(text)) return true
  return false
}

function buildVisualRows(pages: ExtractedPdfPage[]): VisualRow[] {
  const rows: VisualRow[] = []
  for (const page of pages) {
    const sorted = [...page.items].sort((a, b) => {
      if (Math.abs(a.y - b.y) > 3.5) return a.y - b.y
      return a.x - b.x
    })

    const groups: ExtractedTextItem[][] = []
    for (const item of sorted) {
      const last = groups[groups.length - 1]
      if (!last || Math.abs(item.y - last[0]!.y) > 3.5) {
        groups.push([item])
      } else {
        last.push(item)
      }
    }

    for (const group of groups) {
      group.sort((a, b) => a.x - b.x)
      const minX = group[0]!.x
      const minY = Math.min(...group.map((g) => g.y))
      const maxX = Math.max(...group.map((g) => g.x + g.width))
      const maxY = Math.max(...group.map((g) => g.y + g.height))
      const row: VisualRow = {
        page: page.page,
        pageWidth: page.width,
        pageHeight: page.height,
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        text: joinRowItemsText(group),
        items: group
      }
      if (!isPageNoise(row)) {
        rows.push(row)
      }
    }
  }
  return rows
}

function formatPageRange(rows: VisualRow[]): string {
  if (rows.length === 0) return ''
  const minP = Math.min(...rows.map((r) => r.page))
  const maxP = Math.max(...rows.map((r) => r.page))
  return minP === maxP ? `第 ${minP} 页` : `第 ${minP}–${maxP} 页`
}

function extractAnnotations(text: string): {
  cleanText: string
  annotations: PdfPreviewAnnotation[]
} {
  const annotations: PdfPreviewAnnotation[] = []
  const cleanText = text.replace(GLOSS_RE, (match, gloss: string, offset: number) => {
    const before = text.slice(0, offset).trimEnd()
    const wordMatch = before.match(/([A-Za-z][A-Za-z'’-]*)$/)
    if (wordMatch) {
      annotations.push({ surface: wordMatch[1]!, gloss: gloss.trim() })
      return ''
    }
    return match
  })
  return {
    cleanText: cleanText.replace(/\s+([,.;:?!])/g, '$1').replace(/[ \t]+/g, ' ').trim(),
    annotations
  }
}

function detectExamMetadata(rows: VisualRow[]): {
  examType: PdfExamType
  examLabel: string
  sessionKey: string | null
  sessionLabel: string
  examSet: number | null
  setLabel: string
} {
  let examType: PdfExamType = 'unknown'
  let sessionKey: string | null = null
  let sessionLabel = '未知场次'
  let examSet: number | null = null
  let setLabel = '未标套次'

  const firstPageRows = rows.filter((r) => r.page <= 2).slice(0, 35)
  for (const row of firstPageRows) {
    const text = row.text
    const headerMatch = text.match(
      /(\d{4})\s*年\s*(\d{1,2})\s*月.*?(大学英语)?\s*(四级|六级|CET-?4|CET-?6)/i
    )
    if (headerMatch) {
      const year = headerMatch[1]!
      const month = String(Number(headerMatch[2]!)).padStart(2, '0')
      sessionKey = `${year}-${month}`
      sessionLabel = `${year}年${Number(headerMatch[2]!)}月`
      const level = headerMatch[4]!.toLowerCase()
      examType = level.includes('4') || level.includes('四') ? 'cet4' : 'cet6'
    }
    const setMatch = text.match(/[（(]?\s*第\s*(\d+)\s*套\s*[）)]?/)
    if (setMatch && examSet === null) {
      examSet = Number(setMatch[1]!)
      setLabel = `第${examSet}套`
    }
  }

  // 若页眉缺失或被删改，按真实题面结构特征区分四级与六级（不依赖文件名）
  if (examType === 'unknown') {
    const combined = rows.slice(0, 80).map((r) => r.text).join('\n')
    if (
      /three\s+news\s+reports/i.test(combined) ||
      /at\s+least\s+120\s+words/i.test(combined) ||
      /\bCET-?4\b/i.test(combined) ||
      /大学英语四级/.test(combined)
    ) {
      examType = 'cet4'
    } else if (
      /two\s+long\s+conversations/i.test(combined) ||
      /at\s+least\s+150\s+words/i.test(combined) ||
      /\bCET-?6\b/i.test(combined) ||
      /大学英语六级/.test(combined)
    ) {
      examType = 'cet6'
    }
  }

  const examLabel = examType === 'cet4' ? '四级' : examType === 'cet6' ? '六级' : '未识别'
  return { examType, examLabel, sessionKey, sessionLabel, examSet, setLabel }
}

/** 分离主试卷行与合订本后半区的答案/解析/范文/译文排除块。 */
function splitExcludedTail(rows: VisualRow[]): {
  examRows: VisualRow[]
  excludedBlocks: PdfExcludedBlock[]
} {
  const excludedBlocks: PdfExcludedBlock[] = []
  let cutIndex = -1

  for (let i = 0; i < rows.length; i++) {
    const hit = matchExcludedSectionHeading(rows[i]!.text)
    if (hit) {
      cutIndex = i
      break
    }
  }

  if (cutIndex < 0) {
    return { examRows: rows, excludedBlocks }
  }

  const examRows = rows.slice(0, cutIndex)
  const tailRows = rows.slice(cutIndex)

  let currentCategory: PdfExcludedBlock['category'] = 'answer-key'
  let currentReason = '合订本答案/解析区，已自动排除'
  let bucket: VisualRow[] = []

  const flush = (): void => {
    if (bucket.length === 0) return
    const excerpt = bucket
      .map((r) => r.text)
      .join(' ')
      .slice(0, 140)
    excludedBlocks.push({
      id: `excluded-${excludedBlocks.length + 1}`,
      disposition: 'excluded',
      category: currentCategory,
      reason: currentReason,
      excerpt,
      region: mergeRowRegions(bucket, `${formatPageRange(bucket)} · 排除项`)
    })
    bucket = []
  }

  for (const row of tailRows) {
    const heading = matchExcludedSectionHeading(row.text)
    if (heading) {
      flush()
      currentCategory = heading.category
      currentReason = heading.reason
      bucket.push(row)
    } else {
      bucket.push(row)
    }
  }
  flush()

  return { examRows, excludedBlocks }
}

function filterQuarantinedRows(
  rows: VisualRow[],
  sectionId: string,
  sectionLabel: string,
  excludedBlocks: PdfExcludedBlock[],
  anomalies: PdfPreviewAnomaly[]
): VisualRow[] {
  const kept: VisualRow[] = []
  for (const row of rows) {
    const leak = matchQuarantinedInlineLeak(row.text)
    if (leak) {
      const region = regionOfRow(row, `第 ${row.page} 页 · 疑似混入`)
      const id = `quarantine-${excludedBlocks.length + 1}`
      excludedBlocks.push({
        id,
        disposition: 'quarantined',
        category: 'suspected-inline-answer',
        reason: leak.reason,
        excerpt: row.text.slice(0, 140),
        region
      })
      anomalies.push({
        id: `anomaly-${anomalies.length + 1}`,
        kind: 'suspected-answer-leak',
        severity: 'quarantine',
        sectionId,
        sectionLabel,
        message: `${leak.reason}（已隔离，不会进入可收录内容）`,
        excerpt: row.text.slice(0, 120),
        region
      })
    } else {
      kept.push(row)
    }
  }
  return kept
}

function buildParagraphsFromRows(
  rows: VisualRow[],
  sectionId: string,
  sectionLabel: string,
  anomalies: PdfPreviewAnomaly[],
  options?: { lettered?: boolean }
): PdfPreviewParagraph[] {
  if (rows.length === 0) return []
  const lettered = options?.lettered ?? false
  const groups: Array<{ letter: string | null; rows: VisualRow[] }> = []

  for (const row of rows) {
    const letterMatch = lettered ? row.text.match(/^([A-P])\.\s*(.*)$/) : null
    if (letterMatch) {
      groups.push({ letter: letterMatch[1]!, rows: [row] })
      continue
    }
    const prevGroup = groups[groups.length - 1]
    if (!prevGroup) {
      groups.push({ letter: null, rows: [row] })
      continue
    }
    const prevRow = prevGroup.rows[prevGroup.rows.length - 1]!
    const isCrossPage = row.page > prevRow.page
    const isCrossPageHyphen =
      isCrossPage && prevRow.text.endsWith('-') && /^[a-z]/.test(row.text.trim())
    const isIndentedNewParagraph =
      !lettered && !isCrossPage && row.x - prevRow.x > 10 && /[.!?"”’)]$/.test(prevRow.text.trim())
    const isLargeVerticalGap =
      !lettered &&
      !isCrossPage &&
      row.y - (prevRow.y + prevRow.height) > Math.max(10, prevRow.height * 0.9) &&
      /[.!?"”’)]$/.test(prevRow.text.trim())

    if (!isCrossPageHyphen && (isIndentedNewParagraph || isLargeVerticalGap)) {
      groups.push({ letter: null, rows: [row] })
    } else {
      prevGroup.rows.push(row)
    }
  }

  const paragraphs: PdfPreviewParagraph[] = []
  for (let idx = 0; idx < groups.length; idx++) {
    const group = groups[idx]!
    let rawText = ''
    const crossPageJoins: PdfCrossPageJoin[] = []

    for (let k = 0; k < group.rows.length; k++) {
      const row = group.rows[k]!
      let lineText = row.text
      if (k === 0 && group.letter !== null) {
        lineText = lineText.replace(/^[A-P]\.\s*/, '')
      }
      if (!rawText) {
        rawText = lineText
        continue
      }
      const prevRow = group.rows[k - 1]!
      if (rawText.endsWith('-') && /^[a-z]/.test(lineText)) {
        const prefixMatch = rawText.match(/([A-Za-z]+)-$/)
        const suffixMatch = lineText.match(/^([a-z]+)/)
        rawText = rawText.slice(0, -1) + lineText
        if (row.page > prevRow.page) {
          const joinedWord = `${prefixMatch?.[1] ?? ''}${suffixMatch?.[1] ?? ''}`
          const region = regionOfRow(prevRow, `第 ${prevRow.page} 页 · 跨页断词「${joinedWord}」`)
          crossPageJoins.push({ joinedWord, region })
          anomalies.push({
            id: `anomaly-${anomalies.length + 1}`,
            kind: 'cross-page-hyphen',
            severity: 'review',
            sectionId,
            sectionLabel,
            message: `跨页断词拼接「${joinedWord}」（第 ${prevRow.page}→${row.page} 页），请对照原页核对`,
            excerpt: `${prefixMatch?.[1] ?? ''}- / ${suffixMatch?.[1] ?? ''}`,
            region
          })
        }
      } else {
        rawText += ` ${lineText}`
      }
    }

    const { cleanText, annotations } = extractAnnotations(rawText)
    paragraphs.push({
      id: `${sectionId}-p${idx + 1}`,
      letter: group.letter,
      text: cleanText,
      annotations,
      region: mergeRowRegions(
        group.rows,
        group.letter ? `第 ${group.rows[0]!.page} 页 · ${group.letter} 段` : `第 ${group.rows[0]!.page} 页`
      ),
      crossPageJoins
    })
  }
  return paragraphs
}

/**
 * 解析题目与选项，支持单栏与双栏（同一行出现两个选项如 A. ... B. ...）。
 */
function parseQuestions(
  rows: VisualRow[],
  sectionId: string,
  sectionLabel: string,
  anomalies: PdfPreviewAnomaly[],
  options?: { statementOnly?: boolean }
): PdfPreviewQuestion[] {
  const statementOnly = options?.statementOnly ?? false
  const questions: PdfPreviewQuestion[] = []
  let current: {
    number: number
    stem: string
    layout: 'single-column' | 'double-column' | 'statement'
    options: PdfPreviewOption[]
    rows: VisualRow[]
  } | null = null

  const flush = (): void => {
    if (!current) return
    let status: 'reliable' | 'needs-review' = 'reliable'
    if (!statementOnly) {
      const letters = current.options.map((o) => o.letter)
      if (letters.length < 4) {
        status = 'needs-review'
        const missing = ['A', 'B', 'C', 'D'].filter((l) => !letters.includes(l))
        anomalies.push({
          id: `anomaly-${anomalies.length + 1}`,
          kind: 'missing-option',
          severity: 'review',
          sectionId,
          sectionLabel,
          message: `第 ${current.number} 题选项不完整（缺少 ${missing.join(' / ')}）`,
          excerpt: current.stem || `第 ${current.number} 题`,
          region: mergeRowRegions(current.rows, `第 ${current.rows[0]!.page} 页 · 第 ${current.number} 题`)
        })
      }
    }
    questions.push({
      number: current.number,
      stem: current.stem.trim(),
      layout: current.layout,
      options: current.options,
      status,
      region: mergeRowRegions(current.rows, `第 ${current.rows[0]!.page} 页 · 第 ${current.number} 题`)
    })
    current = null
  }

  /** 把一行内可能存在的双栏选项（例如左侧 A. ... 右侧 B. ...）拆开并各自保留原页位置。 */
  const splitRowOptions = (
    row: VisualRow
  ): Array<{ letter: string; text: string; region: PdfPageRegion }> => {
    const markerIndices: number[] = []
    for (let i = 0; i < row.items.length; i++) {
      const token = row.items[i]!.text
    if (
      /^(?:\d{1,2}\.\s*)?[A-D]\.(?:\s|$)/.test(token) ||
      /^[A-D]\.$/.test(token)
    ) {
      markerIndices.push(i)
    }
    }

    if (markerIndices.length >= 2) {
      const out: Array<{ letter: string; text: string; region: PdfPageRegion }> = []
      for (let m = 0; m < markerIndices.length; m++) {
        const start = markerIndices[m]!
        const end = m + 1 < markerIndices.length ? markerIndices[m + 1]! : row.items.length
        const slice = row.items.slice(start, end)
        const joined = joinRowItemsText(slice)
        const optMatch = joined.match(/^(?:\d{1,2}\.\s*)?([A-D])\.\s*(.*)$/)
        if (optMatch) {
          out.push({
            letter: optMatch[1]!,
            text: optMatch[2]!.trim(),
            region: regionOfItems(
              row.page,
              row.pageWidth,
              row.pageHeight,
              slice,
              `第 ${row.page} 页 · ${optMatch[1]!} 项`
            )
          })
        }
      }
      return out
    }

    // 单项整行文本（支持 "1. A. ..." 或 "A. ..."）
    const single = row.text.match(/^(?:\d{1,2}\.\s*)?([A-D])\.\s*(.*)$/)
    if (single) {
      return [
        {
          letter: single[1]!,
          text: single[2]!.trim(),
          region: regionOfRow(row, `第 ${row.page} 页 · ${single[1]!} 项`)
        }
      ]
    }
    return []
  }

  for (const row of rows) {
    const text = row.text.trim()
    if (/^Questions\s+\d+\s+(?:to|and)\s+\d+/i.test(text)) {
      continue
    }

    const qStart = text.match(/^(\d{1,2})\.\s*(.*)$/)
    if (qStart) {
      const num = Number(qStart[1]!)
      if (num >= 1 && num <= 60) {
        flush()
        const rest = qStart[2]!.trim()
        const opts = statementOnly ? [] : splitRowOptions(row)
        current = {
          number: num,
          stem: opts.length > 0 ? '' : rest,
          layout: statementOnly ? 'statement' : opts.length >= 2 ? 'double-column' : 'single-column',
          options: opts,
          rows: [row]
        }
        continue
      }
    }

    if (!current) continue
    current.rows.push(row)

    if (statementOnly) {
      current.stem = `${current.stem} ${text}`.trim()
      continue
    }

    const opts = splitRowOptions(row)
    if (opts.length > 0) {
      if (opts.length >= 2) {
        current.layout = 'double-column'
      }
      current.options.push(...opts)
    } else if (current.options.length > 0) {
      const lastOpt = current.options[current.options.length - 1]!
      lastOpt.text = `${lastOpt.text} ${text}`.trim()
    } else {
      current.stem = `${current.stem} ${text}`.trim()
    }
  }
  flush()

  // 检查连续题号中是否缺失题号
  if (questions.length >= 2) {
    for (let i = 1; i < questions.length; i++) {
      const prev = questions[i - 1]!
      const next = questions[i]!
      if (next.number > prev.number + 1) {
        const missingNums: number[] = []
        for (let n = prev.number + 1; n < next.number; n++) {
          missingNums.push(n)
        }
        anomalies.push({
          id: `anomaly-${anomalies.length + 1}`,
          kind: 'missing-question',
          severity: 'review',
          sectionId,
          sectionLabel,
          message: `题号中断：第 ${prev.number} 题与第 ${next.number} 题之间缺少第 ${missingNums.join('、')} 题`,
          excerpt: `第 ${prev.number} 题 → 第 ${next.number} 题`,
          region: next.region
        })
      }
    }
  }

  return questions
}

/** 按坐标解析选词填空的多列词库（如 3 列 A–E / F–J / K–O），保留每项精确原页位置。 */
function parseWordBank(
  rows: VisualRow[],
  sectionId: string,
  sectionLabel: string,
  anomalies: PdfPreviewAnomaly[]
): PdfPreviewWordBankItem[] {
  const items: Array<PdfPreviewWordBankItem & { rawX: number }> = []

  for (const row of rows) {
    // 一行里可能并排出现多列，如 "A. anywhere   F. enacted   K. maintain"
    const markers: number[] = []
    for (let i = 0; i < row.items.length; i++) {
      const t = row.items[i]!.text
      if (/^[A-O]\.(?:\s|$)/.test(t) || /^[A-O]\.$/.test(t)) {
        markers.push(i)
      }
    }
    if (markers.length === 0) continue

    for (let m = 0; m < markers.length; m++) {
      const start = markers[m]!
      const end = m + 1 < markers.length ? markers[m + 1]! : row.items.length
      const slice = row.items.slice(start, end)
      const joined = joinRowItemsText(slice)
      const match = joined.match(/^([A-O])\.\s*(.+)$/)
      if (match) {
        items.push({
          letter: match[1]!,
          word: match[2]!.trim(),
          column: 1,
          rawX: slice[0]!.x,
          region: regionOfItems(
            row.page,
            row.pageWidth,
            row.pageHeight,
            slice,
            `第 ${row.page} 页 · 词库 ${match[1]!} 项`
          )
        })
      }
    }
  }

  if (items.length > 0) {
    // 按 x 坐标聚类成列号（1-based）
    const xs = [...items].map((it) => it.rawX).sort((a, b) => a - b)
    const colCenters: number[] = []
    for (const x of xs) {
      if (colCenters.length === 0 || x - colCenters[colCenters.length - 1]! > 55) {
        colCenters.push(x)
      }
    }
    for (const it of items) {
      let bestCol = 1
      let bestDist = Infinity
      for (let c = 0; c < colCenters.length; c++) {
        const dist = Math.abs(it.rawX - colCenters[c]!)
        if (dist < bestDist) {
          bestDist = dist
          bestCol = c + 1
        }
      }
      it.column = bestCol
    }
  }

  // 按字母 A-O 排序去重
  const byLetter = new Map<string, PdfPreviewWordBankItem>()
  for (const it of items) {
    if (!byLetter.has(it.letter)) {
      byLetter.set(it.letter, {
        letter: it.letter,
        word: it.word,
        column: it.column,
        region: it.region
      })
    }
  }
  const sorted = [...byLetter.values()].sort((a, b) => a.letter.localeCompare(b.letter))

  if (sorted.length < 15) {
    const allLetters = 'ABCDEFGHIJKLMNO'.split('')
    const missing = allLetters.filter((l) => !byLetter.has(l))
    const fallbackRegion =
      sorted[sorted.length - 1]?.region ??
      (rows[0] ? regionOfRow(rows[0], `第 ${rows[0].page} 页 · 词库`) : { page: 1, x: 0.1, y: 0.1, width: 0.8, height: 0.1 })
    anomalies.push({
      id: `anomaly-${anomalies.length + 1}`,
      kind: 'incomplete-word-bank',
      severity: 'review',
      sectionId,
      sectionLabel,
      message: `选词填空词库不完整：仅识别到 ${sorted.length}/15 项（缺少 ${missing.join('、')}）`,
      excerpt: `缺少 ${missing.join('、')}`,
      region: fallbackRegion
    })
  }

  return sorted
}

function findRowIndex(rows: VisualRow[], predicate: (row: VisualRow) => boolean, start = 0): number {
  for (let i = start; i < rows.length; i++) {
    if (predicate(rows[i]!)) return i
  }
  return -1
}

function collectDirections(rows: VisualRow[]): { directions: string | null; rest: VisualRow[] } {
  const dirStart = findRowIndex(rows, (r) => /^Directions\s*:/i.test(r.text))
  if (dirStart < 0) return { directions: null, rest: rows }

  const dirRows: VisualRow[] = [rows[dirStart]!]
  let idx = dirStart + 1
  while (idx < rows.length) {
    const text = rows[idx]!.text.trim()
    if (
      /^(?:Questions\s+\d+|Passage\s+(?:One|Two)|Section\s+[ABC]|Part\s+[IVX]+|[A-P]\.\s|\d{1,2}\.\s)/i.test(
        text
      )
    ) {
      break
    }
    // 翻译题的中文段落不是 Directions
    if (CJK_RE.test(text) && !/^提示[:：]/.test(text)) {
      break
    }
    // 标题或正文首段判断
    if (dirRows.length >= 1) {
      const prev = dirRows[dirRows.length - 1]!.text.trim()
      const endsSentence = /[.!?"”’]$/.test(prev)
      if (
        endsSentence &&
        /(?:Answer\s+Sheet|more\s+than\s+once|given\s+in\s+quotes|no\s+more\s+than\s+\d+\s+words|spoken\s+only\s+once)/i.test(
          prev
        ) &&
        !/^You\s+should/i.test(text)
      ) {
        break
      }
    }
    dirRows.push(rows[idx]!)
    idx += 1
  }

  return {
    directions: dirRows.map((r) => r.text).join(' ').replace(/[ \t]+/g, ' ').trim(),
    rest: [...rows.slice(0, dirStart), ...rows.slice(idx)]
  }
}

function parseExamStructure(
  doc: ExtractedPdfDocument,
  filePath: string,
  verifiedLookup: VerifiedSampleLookup
): PdfExamPreview | { rejectedReason: 'unrecognized-structure'; message: string } {
  const allRows = buildVisualRows(doc.pages)
  const { examRows, excludedBlocks } = splitExcludedTail(allRows)

  const part1Idx = findRowIndex(examRows, (r) => /^Part\s+I\b(?!I|V)/i.test(r.text))
  const part2Idx = findRowIndex(examRows, (r) => /^Part\s+II\b(?!I)/i.test(r.text))
  const part3Idx = findRowIndex(examRows, (r) => /^Part\s+III\b/i.test(r.text))
  const part4Idx = findRowIndex(examRows, (r) => /^Part\s+IV\b/i.test(r.text))

  const recognizedParts = [part1Idx, part2Idx, part3Idx, part4Idx].filter((i) => i >= 0).length
  const hasReadingSections =
    findRowIndex(examRows, (r) => /^Section\s+[ABC]\b/i.test(r.text)) >= 0

  if (recognizedParts < 2 && !hasReadingSections) {
    return {
      rejectedReason: 'unrecognized-structure',
      message:
        '未能识别出四六级真题的主要章节结构（Part I–IV / Reading Section A–C）。当前版本仅支持同版式四六级文字层试卷。'
    }
  }

  const meta = detectExamMetadata(examRows)
  const sections: PdfPreviewSection[] = []
  const anomalies: PdfPreviewAnomaly[] = []

  const boundaryIndices = [part1Idx, part2Idx, part3Idx, part4Idx]
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)

  const sliceForPart = (startIdx: number): VisualRow[] => {
    if (startIdx < 0) return []
    const nextIdx = boundaryIndices.find((b) => b > startIdx) ?? examRows.length
    return examRows.slice(startIdx + 1, nextIdx)
  }

  // 1. Part I Writing
  if (part1Idx >= 0) {
    const beforeCount = anomalies.length
    const rawRows = sliceForPart(part1Idx)
    const cleanRows = filterQuarantinedRows(
      rawRows,
      'part-1-writing',
      'Part I Writing',
      excludedBlocks,
      anomalies
    )
    const fullText = cleanRows.map((r) => r.text).join(' ').replace(/[ \t]+/g, ' ').trim()
    const quoteMatch = fullText.match(/[“"]([^”"]{12,260})[”"]/)
    const hasNewAnomaly = anomalies.length > beforeCount
    sections.push({
      id: 'part-1-writing',
      kind: 'writing',
      partLabel: 'Part I Writing',
      title: '写作 · Part I Writing',
      status: hasNewAnomaly ? 'needs-review' : 'reliable',
      itemCount: 1,
      itemCountLabel: '1 题',
      pageRange: formatPageRange(cleanRows.length > 0 ? cleanRows : [examRows[part1Idx]!]),
      region: mergeRowRegions(cleanRows.length > 0 ? cleanRows : [examRows[part1Idx]!], 'Part I Writing'),
      directions: fullText || null,
      omissionNotice: null,
      givenSentence: quoteMatch ? quoteMatch[1]!.trim() : null,
      chinesePassage: null,
      passageTitle: null,
      paragraphs: [],
      wordBank: [],
      questions: []
    })
  }

  // 2. Part II Listening Comprehension
  if (part2Idx >= 0) {
    const beforeCount = anomalies.length
    const rawRows = sliceForPart(part2Idx)
    const cleanRows = filterQuarantinedRows(
      rawRows,
      'part-2-listening',
      'Part II Listening Comprehension',
      excludedBlocks,
      anomalies
    )
    const omissionRow = cleanRows.find(
      (r) =>
        /提示[:：].*听力/.test(r.text) ||
        /本套听力内容与.*相同/.test(r.text) ||
        /未重复显示/.test(r.text)
    )
    if (omissionRow) {
      sections.push({
        id: 'part-2-listening',
        kind: 'listening',
        partLabel: 'Part II Listening Comprehension',
        title: '听力 · Part II Listening',
        status: 'omitted',
        itemCount: 0,
        itemCountLabel: '原卷省略',
        pageRange: formatPageRange([omissionRow]),
        region: regionOfRow(omissionRow, `第 ${omissionRow.page} 页 · 听力省略说明`),
        directions: null,
        omissionNotice: omissionRow.text,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questions: []
      })
    } else {
      const { directions, rest } = collectDirections(cleanRows)
      const questions = parseQuestions(
        rest,
        'part-2-listening',
        'Part II Listening Comprehension',
        anomalies
      )
      if (questions.length === 0) {
        anomalies.push({
          id: `anomaly-${anomalies.length + 1}`,
          kind: 'structure-warning',
          severity: 'review',
          sectionId: 'part-2-listening',
          sectionLabel: 'Part II Listening Comprehension',
          message: '听力部分未识别出选项题，也未检测到原卷省略说明，请核对原页',
          excerpt: cleanRows[0]?.text.slice(0, 100) ?? 'Part II Listening',
          region: mergeRowRegions(
            cleanRows.length > 0 ? cleanRows : [examRows[part2Idx]!],
            'Part II Listening'
          )
        })
      }
      const hasNewAnomaly = anomalies.length > beforeCount
      sections.push({
        id: 'part-2-listening',
        kind: 'listening',
        partLabel: 'Part II Listening Comprehension',
        title: '听力 · Part II Listening',
        status: hasNewAnomaly ? 'needs-review' : 'reliable',
        itemCount: questions.length,
        itemCountLabel: `${questions.length} 题`,
        pageRange: formatPageRange(cleanRows.length > 0 ? cleanRows : [examRows[part2Idx]!]),
        region: mergeRowRegions(
          cleanRows.length > 0 ? cleanRows : [examRows[part2Idx]!],
          'Part II Listening'
        ),
        directions,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs: [],
        wordBank: [],
        questions
      })
    }
  }

  // 3. Part III Reading Comprehension (Section A / B / C)
  if (part3Idx >= 0) {
    const part3Rows = sliceForPart(part3Idx)
    const secAIdx = findRowIndex(part3Rows, (r) => /^Section\s+A\b/i.test(r.text))
    const secBIdx = findRowIndex(part3Rows, (r) => /^Section\s+B\b/i.test(r.text))
    const secCIdx = findRowIndex(part3Rows, (r) => /^Section\s+C\b/i.test(r.text))

    const secBoundaries = [secAIdx, secBIdx, secCIdx]
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)

    const sliceSec = (startIdx: number): VisualRow[] => {
      if (startIdx < 0) return []
      const nextIdx = secBoundaries.find((b) => b > startIdx) ?? part3Rows.length
      return part3Rows.slice(startIdx + 1, nextIdx)
    }

    // Section A: Banked Cloze (选词填空)
    if (secAIdx >= 0) {
      const beforeCount = anomalies.length
      const cleanRows = filterQuarantinedRows(
        sliceSec(secAIdx),
        'part-3-section-a',
        'Part III Section A 选词填空',
        excludedBlocks,
        anomalies
      )
      const { directions, rest } = collectDirections(cleanRows)
      const bankStart = findRowIndex(rest, (r) => /^A\.\s+[A-Za-z]/.test(r.text))
      const passageRows = bankStart >= 0 ? rest.slice(0, bankStart) : rest
      const bankRows = bankStart >= 0 ? rest.slice(bankStart) : []
      const paragraphs = buildParagraphsFromRows(
        passageRows,
        'part-3-section-a',
        'Part III Section A 选词填空',
        anomalies
      )
      const wordBank = parseWordBank(
        bankRows,
        'part-3-section-a',
        'Part III Section A 选词填空',
        anomalies
      )
      const hasNewAnomaly = anomalies.length > beforeCount
      sections.push({
        id: 'part-3-section-a',
        kind: 'banked_cloze',
        partLabel: 'Part III Reading · Section A',
        title: '选词填空 · Section A',
        status: hasNewAnomaly ? 'needs-review' : 'reliable',
        itemCount: wordBank.length,
        itemCountLabel: `10 空 · ${wordBank.length} 词`,
        pageRange: formatPageRange(cleanRows),
        region: mergeRowRegions(cleanRows, 'Part III Section A'),
        directions,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: null,
        paragraphs,
        wordBank,
        questions: []
      })
    }

    // Section B: Long Match (长篇匹配)
    if (secBIdx >= 0) {
      const beforeCount = anomalies.length
      const cleanRows = filterQuarantinedRows(
        sliceSec(secBIdx),
        'part-3-section-b',
        'Part III Section B 长篇匹配',
        excludedBlocks,
        anomalies
      )
      const { directions, rest } = collectDirections(cleanRows)
      const firstParaIdx = findRowIndex(rest, (r) => /^A\.\s+/.test(r.text))
      const firstStmtIdx = findRowIndex(
        rest,
        (r) => /^(?:3[6-9]|4[0-5])\.\s+/.test(r.text),
        Math.max(0, firstParaIdx)
      )
      const titleRows = firstParaIdx > 0 ? rest.slice(0, firstParaIdx) : []
      const paraRows =
        firstParaIdx >= 0
          ? rest.slice(firstParaIdx, firstStmtIdx >= 0 ? firstStmtIdx : rest.length)
          : []
      const stmtRows = firstStmtIdx >= 0 ? rest.slice(firstStmtIdx) : []
      const paragraphs = buildParagraphsFromRows(
        paraRows,
        'part-3-section-b',
        'Part III Section B 长篇匹配',
        anomalies,
        { lettered: true }
      )
      const questions = parseQuestions(
        stmtRows,
        'part-3-section-b',
        'Part III Section B 长篇匹配',
        anomalies,
        { statementOnly: true }
      )
      const hasNewAnomaly = anomalies.length > beforeCount
      sections.push({
        id: 'part-3-section-b',
        kind: 'long_match',
        partLabel: 'Part III Reading · Section B',
        title: '长篇匹配 · Section B',
        status: hasNewAnomaly ? 'needs-review' : 'reliable',
        itemCount: questions.length,
        itemCountLabel: `${paragraphs.length} 段 · ${questions.length} 题`,
        pageRange: formatPageRange(cleanRows),
        region: mergeRowRegions(cleanRows, 'Part III Section B'),
        directions,
        omissionNotice: null,
        givenSentence: null,
        chinesePassage: null,
        passageTitle: titleRows.map((r) => r.text).join(' ').trim() || null,
        paragraphs,
        wordBank: [],
        questions
      })
    }

    // Section C: Careful Reading (Passage One & Passage Two)
    if (secCIdx >= 0) {
      const secCRows = sliceSec(secCIdx)
      const p1Idx = findRowIndex(secCRows, (r) => /^Passage\s+One\b/i.test(r.text))
      const p2Idx = findRowIndex(secCRows, (r) => /^Passage\s+Two\b/i.test(r.text))
      const dirRows = p1Idx > 0 ? secCRows.slice(0, p1Idx) : []
      const { directions: secCDirections } = collectDirections(dirRows)

      const parsePassage = (
        id: string,
        label: string,
        title: string,
        rows: VisualRow[],
        directions: string | null
      ): void => {
        const beforeCount = anomalies.length
        const cleanRows = filterQuarantinedRows(rows, id, label, excludedBlocks, anomalies)
        const qStart = findRowIndex(cleanRows, (r) => /^(?:4[6-9]|5[0-5])\.\s+/.test(r.text))
        const bodyRows = (qStart >= 0 ? cleanRows.slice(0, qStart) : cleanRows).filter(
          (r) => !/^Questions\s+\d+\s+to\s+\d+/i.test(r.text)
        )
        const qRows = qStart >= 0 ? cleanRows.slice(qStart) : []
        const paragraphs = buildParagraphsFromRows(bodyRows, id, label, anomalies)
        const questions = parseQuestions(qRows, id, label, anomalies)
        if (paragraphs.length === 0 || questions.length === 0) {
          anomalies.push({
            id: `anomaly-${anomalies.length + 1}`,
            kind: 'structure-warning',
            severity: 'review',
            sectionId: id,
            sectionLabel: label,
            message: `${title} 未能完整识别正文或题目，请核对原页`,
            excerpt: cleanRows[0]?.text.slice(0, 100) ?? title,
            region: mergeRowRegions(cleanRows, label)
          })
        }
        const hasNewAnomaly = anomalies.length > beforeCount

        sections.push({
          id,
          kind: 'careful_reading',
          partLabel: label,
          title,
          status: hasNewAnomaly ? 'needs-review' : 'reliable',
          itemCount: questions.length,
          itemCountLabel: `${paragraphs.length} 段 · ${questions.length} 题`,
          pageRange: formatPageRange(cleanRows),
          region: mergeRowRegions(cleanRows, label),
          directions,
          omissionNotice: null,
          givenSentence: null,
          chinesePassage: null,
          passageTitle: null,
          paragraphs,
          wordBank: [],
          questions
        })
      }

      if (p1Idx >= 0) {
        const p1Rows = secCRows.slice(p1Idx + 1, p2Idx >= 0 ? p2Idx : secCRows.length)
        parsePassage(
          'part-3-section-c-p1',
          'Part III Reading · Section C Passage One',
          '仔细阅读 Passage One',
          p1Rows,
          secCDirections
        )
      }
      if (p2Idx >= 0) {
        const p2Rows = secCRows.slice(p2Idx + 1)
        parsePassage(
          'part-3-section-c-p2',
          'Part III Reading · Section C Passage Two',
          '仔细阅读 Passage Two',
          p2Rows,
          null
        )
      }
    }
  }

  // 4. Part IV Translation
  if (part4Idx >= 0) {
    const beforeCount = anomalies.length
    const cleanRows = filterQuarantinedRows(
      sliceForPart(part4Idx),
      'part-4-translation',
      'Part IV Translation',
      excludedBlocks,
      anomalies
    )
    const { directions, rest } = collectDirections(cleanRows)
    const chinesePassage = rest
      .map((r) => r.text)
      .join('')
      .replace(/[ \t]+/g, ' ')
      .trim()
    if (!chinesePassage) {
      anomalies.push({
        id: `anomaly-${anomalies.length + 1}`,
        kind: 'structure-warning',
        severity: 'review',
        sectionId: 'part-4-translation',
        sectionLabel: 'Part IV Translation',
        message: '翻译部分未识别出中文原题正文，请核对原页',
        excerpt: directions?.slice(0, 100) ?? 'Part IV Translation',
        region: mergeRowRegions(
          cleanRows.length > 0 ? cleanRows : [examRows[part4Idx]!],
          'Part IV Translation'
        )
      })
    }
    const hasNewAnomaly = anomalies.length > beforeCount
    sections.push({
      id: 'part-4-translation',
      kind: 'translation',
      partLabel: 'Part IV Translation',
      title: '翻译 · Part IV Translation',
      status: hasNewAnomaly ? 'needs-review' : 'reliable',
      itemCount: 1,
      itemCountLabel: '1 题',
      pageRange: formatPageRange(cleanRows.length > 0 ? cleanRows : [examRows[part4Idx]!]),
      region: mergeRowRegions(
        cleanRows.length > 0 ? cleanRows : [examRows[part4Idx]!],
        'Part IV Translation'
      ),
      directions,
      omissionNotice: null,
      givenSentence: null,
      chinesePassage: chinesePassage || null,
      passageTitle: null,
      paragraphs: [],
      wordBank: [],
      questions: []
    })
  }

  const hasSubstantiveExamContent = sections.some(
    (s) =>
      s.questions.length > 0 ||
      s.wordBank.length > 0 ||
      s.paragraphs.length > 0 ||
      s.omissionNotice !== null ||
      (s.kind === 'translation' && s.chinesePassage !== null && CJK_RE.test(s.chinesePassage))
  )
  if (sections.length === 0 || !hasSubstantiveExamContent) {
    return {
      rejectedReason: 'unrecognized-structure',
      message: '未能从该 PDF 中识别出有效的四六级试题内容与编号结构。'
    }
  }

  const verifiedSampleKey = verifiedLookup.get(doc.sha256.toLowerCase()) ?? null
  const excludedCount = excludedBlocks.filter((b) => b.disposition === 'excluded').length
  const quarantinedCount = excludedBlocks.filter((b) => b.disposition === 'quarantined').length
  const reliableSections = sections.filter((s) => s.status === 'reliable').length
  const omittedSections = sections.filter((s) => s.status === 'omitted').length
  const needsReviewSections = sections.filter((s) => s.status === 'needs-review').length
  const questionCount = sections.reduce((sum, s) => sum + s.questions.length, 0)
  const hasAnomalies = anomalies.length > 0 || quarantinedCount > 0

  const statusBanner = hasAnomalies
    ? `发现 ${anomalies.length} 处待核对项${quarantinedCount > 0 ? `（含 ${quarantinedCount} 处疑似答案混入，已自动隔离）` : ''}，请点击异常直达原页核对。`
    : '未发现明显异常（仅核查结构与常见排版问题，建议按需对照原页确认细节）。'

  const paperTitle = [meta.examLabel, meta.sessionLabel, meta.setLabel]
    .filter((part) => part !== '' && part !== '未识别')
    .join(' · ')

  return {
    source: {
      sha256: doc.sha256,
      fileName: basename(filePath),
      filePath,
      fileSize: doc.fileSize,
      mtimeMs: doc.mtimeMs,
      pageCount: doc.pageCount,
      compatibility: verifiedSampleKey !== null ? 'verified-sample' : 'compatible',
      verifiedSampleKey
    },
    examType: meta.examType,
    examLabel: meta.examLabel,
    sessionKey: meta.sessionKey,
    sessionLabel: meta.sessionLabel,
    examSet: meta.examSet,
    setLabel: meta.setLabel,
    paperTitle: paperTitle || basename(filePath),
    statusBanner,
    hasAnomalies,
    counts: {
      reliableSections,
      omittedSections,
      needsReviewSections,
      anomalyCount: anomalies.length,
      excludedCount,
      quarantinedCount,
      questionCount
    },
    sections,
    anomalies,
    excludedBlocks
  }
}

export async function parseCetPdfFile(
  filePath: string,
  options?: {
    requestId?: string
    signal?: AbortSignal
    verifiedLookup?: VerifiedSampleLookup
  }
): Promise<PdfPreviewStartResult> {
  const requestId = options?.requestId ?? 'local'
  try {
    const doc = await extractPdfDocument(filePath, { signal: options?.signal })
    if (options?.signal?.aborted) {
      return { status: 'cancelled', requestId }
    }
    const lookup = options?.verifiedLookup ?? loadVerifiedSampleLookup()
    const parsed = parseExamStructure(doc, filePath, lookup)
    if (options?.signal?.aborted) {
      return { status: 'cancelled', requestId }
    }
    if ('rejectedReason' in parsed) {
      return {
        status: 'rejected',
        requestId,
        fileName: basename(filePath),
        filePath,
        reason: parsed.rejectedReason,
        message: parsed.message
      }
    }
    return { status: 'ready', requestId, preview: parsed }
  } catch (error) {
    if (error instanceof PdfExtractCancelledError || options?.signal?.aborted) {
      return { status: 'cancelled', requestId }
    }
    if (error instanceof PdfExtractError) {
      return {
        status: 'rejected',
        requestId,
        fileName: basename(filePath),
        filePath,
        reason: error.reason,
        message: error.message,
        ...(error.detail ? { detail: error.detail } : {})
      }
    }
    return {
      status: 'rejected',
      requestId,
      fileName: basename(filePath),
      filePath,
      reason: 'corrupted',
      message: '读取或解析 PDF 时发生意外错误。',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}
