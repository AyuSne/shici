import type { WordsOccurrence } from '../../../shared/words'

/**
 * 集中整理的文案与切片：范围名、计数、组头，以及把原句 / 选项原文切成
 * 「前 / 圈下的词 / 后」。都是纯函数，界面不自己拼字符串。
 */

export type WordsSummaryInput = {
  entryCount: number
  occurrenceCount: number
  /** 这个范围里是否混有卷面文字（题干、选项、词库项等非整句出处）。 */
  hasPaperText: boolean
}

/** 「3 个词条 · 5 处」；纯正文时仍说「条原句」，不把卷面出处叫成原句。 */
export function wordsSummaryText(summary: WordsSummaryInput): string {
  const unit = summary.hasPaperText ? '处' : '条原句'
  return `${summary.entryCount} 个词条 · ${summary.occurrenceCount} ${unit}`
}

/** 组头计数：这一组里有几个词条。 */
export function groupWordsCountText(count: number): string {
  return `${count} 个词条`
}

/** 文章库详情里的「本篇收过」仍按词条数与原句数说，不把卷面出处混成原句。 */
export function articleWordsSummaryText(summary: {
  wordEntryCount: number
  collectedSentenceCount: number
}): string {
  return `${summary.wordEntryCount} 个词条 · ${summary.collectedSentenceCount} 条原句`
}

export type SurfaceParts = {
  before: string
  surface: string
  after: string
}

/**
 * 按存下的出处内偏移把真实文字切三段，界面把中间那段标成当时圈下的词。
 * 偏移与原文对不上时整段不标——宁可少一个高亮，也不吞字或错位。
 */
export function splitOccurrenceSurface(
  occurrence: Pick<WordsOccurrence, 'text' | 'surface' | 'surfaceOffset'>
): SurfaceParts {
  const { text, surface, surfaceOffset } = occurrence
  const start = surfaceOffset
  const aligned =
    surface !== '' &&
    start >= 0 &&
    start + surface.length <= text.length &&
    text.slice(start, start + surface.length) === surface
  if (!aligned) {
    return { before: text, surface: '', after: '' }
  }
  return {
    before: text.slice(0, start),
    surface,
    after: text.slice(start + surface.length)
  }
}
