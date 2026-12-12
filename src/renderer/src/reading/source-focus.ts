import type { PaperUnitContent } from '../../../shared/paper'
import type { PdfPageRegion } from '../../../shared/pdf-preview'
import type { ReadingParagraph } from '../../../shared/reading'

/**
 * 原卷对照的落点与退级规则。
 *
 * 目标按「实际原句、题目或选项区域」优先：题目、选项与单元区域带归一化坐标，能直接高亮；
 * 原句在我们的数据里只记到物理页，没有版面坐标，所以只能回到那一页并说明。
 * 退级顺序严格是「目标区域 → 所属单元区域 → 物理页」，任何一层都要说清现在落到哪，
 * 不能把附近的另一题当成命中。
 */
export type SourceFocus =
  | { kind: 'question'; itemId: string; number: number; region: PdfPageRegion | null }
  | {
      kind: 'option'
      optionId: string
      questionNumber: number
      letter: string
      region: PdfPageRegion | null
    }
  | {
      kind: 'sentence'
      paragraphId: string
      sentenceOrdinal: number
      page: number | null
      text: string
    }
  | { kind: 'unit'; unitId: string; region: PdfPageRegion | null }

/** 解析出来的一次原卷对照呈现。 */
export type SourceView = {
  /** 要打开的物理页；null 表示这条内容连页码都没记录。 */
  page: number | null
  /** 精确高亮区域；只有区域级目标才有，原句退级到页时为 null。 */
  region: PdfPageRegion | null
  /** 「已定位：…」里的那一段。 */
  label: string
  /** 退级说明；精确命中时为 null。 */
  notice: string | null
}

/** 单元可确认的页范围与整块区域，用于区域/页退级。 */
export type SourceUnitBounds = {
  pageStart: number | null
  pageEnd: number | null
  region: PdfPageRegion | null
}

function clampPage(
  page: number | null,
  bounds: SourceUnitBounds
): { page: number | null; outside: boolean } {
  if (page === null) return { page: null, outside: false }
  const start = bounds.pageStart
  const end = bounds.pageEnd ?? bounds.pageStart
  if (start === null || end === null) return { page, outside: false }
  if (page >= start && page <= end) return { page, outside: false }
  return { page: start, outside: true }
}

function unitFallback(bounds: SourceUnitBounds, what: string): SourceView | null {
  const start = bounds.pageStart
  if (bounds.region !== null) {
    return {
      page: bounds.region.page,
      region: bounds.region,
      label: bounds.region.label ?? `本单元 · 第 ${bounds.region.page} 页`,
      notice: `${what}没有单独记录原页坐标，已回到本单元整块区域（第 ${bounds.region.page} 页）。`
    }
  }
  if (start !== null) {
    return {
      page: start,
      region: null,
      label: `第 ${start} 页`,
      notice: `${what}没有记录原页坐标，已回到本单元第 ${start} 页。`
    }
  }
  return null
}

/** 把目标解析成页码、可高亮区域与要说清的话。`focus` 为空表示整块单元。 */
export function resolveSourceView(
  focus: SourceFocus | null,
  bounds: SourceUnitBounds
): SourceView {
  if (focus === null || focus.kind === 'unit') {
    const region = focus?.kind === 'unit' ? focus.region : bounds.region
    if (region !== null) {
      return {
        page: region.page,
        region,
        label: region.label ?? `本单元 · 第 ${region.page} 页`,
        notice: null
      }
    }
    return (
      unitFallback({ ...bounds, region: null }, '本单元') ?? {
        page: null,
        region: null,
        label: '本单元',
        notice: '本单元没有记录原页位置，只能对照已保存的正文。'
      }
    )
  }

  if (focus.kind === 'question') {
    const clamped = clampPage(focus.region?.page ?? null, bounds)
    if (focus.region !== null && !clamped.outside) {
      return {
        page: focus.region.page,
        region: focus.region,
        label: `第 ${focus.number} 题`,
        notice: null
      }
    }
    return (
      unitFallback(bounds, `第 ${focus.number} 题`) ?? {
        page: clamped.page,
        region: null,
        label: `第 ${focus.number} 题`,
        notice: `第 ${focus.number} 题没有记录原页位置，只能对照已保存的题面。`
      }
    )
  }

  if (focus.kind === 'option') {
    const what = `第 ${focus.questionNumber} 题 ${focus.letter} 项`
    const clamped = clampPage(focus.region?.page ?? null, bounds)
    if (focus.region !== null && !clamped.outside) {
      return {
        page: focus.region.page,
        region: focus.region,
        label: what,
        notice: null
      }
    }
    return (
      unitFallback(bounds, what) ?? {
        page: clamped.page,
        region: null,
        label: what,
        notice: `${what}没有记录原页位置，只能对照已保存的题面。`
      }
    )
  }

  // 原句：数据里只有页码，没有版面坐标。落点仍是「先区域、后物理页」：
  // 本单元区域正好在这一页时连区域一起高亮，否则只回到那一页并说明这是退级。
  const clamped = clampPage(focus.page, bounds)
  const page = clamped.page ?? bounds.pageStart ?? bounds.region?.page ?? null
  const region =
    bounds.region !== null && page !== null && bounds.region.page === page
      ? bounds.region
      : null
  const label = region?.label ?? `第 ${page} 页`
  if (page === null) {
    return {
      page: null,
      region: null,
      label: '原句',
      notice: '这一句没有记录原页位置，只能对照已保存的正文。'
    }
  }
  if (clamped.outside) {
    return {
      page,
      region,
      label,
      notice: `原句记录的页码不在本单元范围内，已回到本单元第 ${page} 页。`
    }
  }
  if (focus.page === null) {
    return {
      page,
      region,
      label,
      notice: region
        ? `这一句没有记录原页位置，已回到本单元整块区域（第 ${page} 页）。`
        : `这一句没有记录原页位置，已回到本单元第 ${page} 页。`
    }
  }
  return {
    page,
    region,
    label,
    notice: region
      ? `原句没有精确版面坐标，已回到本单元整块区域（第 ${page} 页）。`
      : `原句没有精确版面坐标，已回到第 ${page} 页，请对照该页找到这一句。`
  }
}

/** 面板上切换落点的短标签。 */
export function sourceFocusLabel(focus: SourceFocus): string {
  switch (focus.kind) {
    case 'question':
      return `第 ${focus.number} 题`
    case 'option':
      return `第 ${focus.questionNumber} 题 ${focus.letter} 项`
    case 'unit':
      return '本单元'
    case 'sentence': {
      const text = focus.text.trim()
      const snippet = text.length > 18 ? `${text.slice(0, 18).trim()}…` : text
      return snippet === '' ? '正在读的句子' : `正在读：${snippet}`
    }
  }
}

/** 两个目标是否指向同一处；用于避免重复的定位 chip。 */
export function sameSourceFocus(a: SourceFocus, b: SourceFocus): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'question':
      return a.itemId === (b as typeof a).itemId
    case 'option':
      return a.optionId === (b as typeof a).optionId
    case 'unit':
      return a.unitId === (b as typeof a).unitId
    case 'sentence':
      return (
        a.paragraphId === (b as typeof a).paragraphId &&
        a.sentenceOrdinal === (b as typeof a).sentenceOrdinal
      )
  }
}

/** 按题目 id 从单元题面里取出精确落点；找不到时返回 null。 */
export function questionFocusOf(
  content: PaperUnitContent | null,
  itemId: string
): SourceFocus | null {
  const question = content?.questions.find((candidate) => candidate.itemId === itemId)
  if (!question) return null
  return {
    kind: 'question',
    itemId: question.itemId,
    number: question.number,
    region: question.region
  }
}

/** 按选项 id 取出选项区域；找不到时返回 null。 */
export function optionFocusOf(
  content: PaperUnitContent | null,
  optionId: string
): SourceFocus | null {
  for (const question of content?.questions ?? []) {
    const option = question.options.find((candidate) => candidate.optionId === optionId)
    if (option) {
      return {
        kind: 'option',
        optionId: option.optionId,
        questionNumber: question.number,
        letter: option.letter,
        region: option.region
      }
    }
  }
  return null
}

/**
 * 正在读的那一句对应的原卷落点；句序从 0 起（与正文渲染一致）。
 * 句序失效时退回这一段的第一句，退无可退时返回 null。
 */
export function sentenceFocusOf(
  paragraphs: readonly ReadingParagraph[],
  paragraphId: string | null,
  sentenceOrdinal: number | null
): SourceFocus | null {
  if (paragraphId === null) return null
  const paragraph = paragraphs.find((candidate) => candidate.id === paragraphId)
  if (!paragraph) return null
  const ordinal =
    sentenceOrdinal !== null && Number.isInteger(sentenceOrdinal) && sentenceOrdinal >= 0
      ? sentenceOrdinal
      : 0
  const sentence =
    paragraph.sentences.find((candidate) => candidate.ordinal === ordinal) ??
    paragraph.sentences[0]
  if (!sentence) return null
  return {
    kind: 'sentence',
    paragraphId,
    sentenceOrdinal: sentence.ordinal,
    page: sentence.page,
    text: sentence.text
  }
}
