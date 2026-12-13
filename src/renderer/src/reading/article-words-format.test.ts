import { describe, expect, it } from 'vitest'
import type { WordsOccurrence } from '../../../shared/words'
import {
  articleWordsSummaryText,
  groupWordsCountText,
  splitOccurrenceSurface,
  wordsSummaryText
} from './article-words-format'

describe('wordsSummaryText', () => {
  it('纯正文时写「条原句」，混有卷面出处时写「处」', () => {
    expect(
      wordsSummaryText({ entryCount: 3, occurrenceCount: 5, hasPaperText: false })
    ).toBe('3 个词条 · 5 条原句')
    expect(
      wordsSummaryText({ entryCount: 2, occurrenceCount: 3, hasPaperText: true })
    ).toBe('2 个词条 · 3 处')
  })
})

describe('articleWordsSummaryText', () => {
  it('文章库详情仍按「词条 + 原句」说，不把卷面出处混成原句', () => {
    expect(
      articleWordsSummaryText({ wordEntryCount: 3, collectedSentenceCount: 5 })
    ).toBe('3 个词条 · 5 条原句')
  })
})

describe('groupWordsCountText', () => {
  it('按这一组的词条数写', () => {
    expect(groupWordsCountText(0)).toBe('0 个词条')
    expect(groupWordsCountText(2)).toBe('2 个词条')
  })
})

describe('splitOccurrenceSurface', () => {
  const occurrence = (overrides: Partial<WordsOccurrence> = {}): WordsOccurrence => ({
    key: 'sentence:es-1',
    id: 'es-1',
    kind: 'sentence',
    entryId: 'entry-1',
    surface: 'approach',
    text: 'Employers approach hiring differently.',
    surfaceOffset: 10,
    sourceLabel: '第 1 段 · 第 1 句',
    sourceContext: '篇名 · 第 1 段 · 第 1 句',
    page: 1,
    organized: false,
    collectedAt: '2026-11-18T08:00:00.000Z',
    unitId: 'cet6-2026-06-s1-c1',
    paragraphId: '1',
    paragraphOrdinal: 1,
    paragraphLetter: null,
    sentenceOrdinal: 0,
    targetKind: null,
    targetId: null,
    missing: false,
    ...overrides
  })

  it('把真实文字切成「前 / 圈下的词 / 后」，保留原文逐字', () => {
    expect(splitOccurrenceSurface(occurrence())).toEqual({
      before: 'Employers ',
      surface: 'approach',
      after: ' hiring differently.'
    })
  })

  it('位置对不上时整段不标，不猜也不吞字', () => {
    expect(splitOccurrenceSurface(occurrence({ surfaceOffset: 0 }))).toEqual({
      before: 'Employers approach hiring differently.',
      surface: '',
      after: ''
    })
    expect(splitOccurrenceSurface(occurrence({ surface: '' }))).toEqual({
      before: 'Employers approach hiring differently.',
      surface: '',
      after: ''
    })
  })
})
