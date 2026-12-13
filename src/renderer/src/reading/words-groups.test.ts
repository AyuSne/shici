import { describe, expect, it } from 'vitest'
import type { EntrySummary } from '../../../shared/entries'
import type { WordsOccurrence, WordsView } from '../../../shared/words'
import { buildGroups } from './words-groups'

function occurrence(overrides: Partial<WordsOccurrence>): WordsOccurrence {
  return {
    key: 'sentence:a',
    id: 'a',
    kind: 'sentence',
    entryId: 'e1',
    surface: 'approach',
    text: 'Employers approach hiring differently.',
    surfaceOffset: 10,
    sourceLabel: '第 1 段 · 第 1 句',
    sourceContext: '文章 · 第 1 段 · 第 1 句',
    page: 1,
    organized: false,
    collectedAt: '2026-11-18T08:00:00.000Z',
    unitId: 'u1',
    paragraphId: '1',
    paragraphOrdinal: 1,
    paragraphLetter: null,
    sentenceOrdinal: 0,
    targetKind: null,
    targetId: null,
    missing: false,
    ...overrides
  }
}

const entry: EntrySummary = {
  id: 'e1',
  mainForm: 'approach',
  variants: [],
  sentenceCount: 2,
  paperCount: 0,
  pendingCount: 0,
  articleCount: 1,
  noteCount: 0,
  lastCollectedAt: '2026-11-18T08:00:00.000Z',
  laterMarkedAt: null
}

function view(paper: boolean): WordsView {
  const first = occurrence({
    key: 'sentence:a',
    id: 'a',
    unitId: 'u1',
    paragraphId: '1',
    text: 'Employers approach hiring differently.'
  })
  const second = occurrence({
    key: 'sentence:b',
    id: 'b',
    unitId: 'u2',
    paragraphId: '1',
    text: 'Approaching a new desk takes patience.',
    surfaceOffset: 0,
    surface: 'Approaching',
    paragraphOrdinal: 1
  })
  return {
    article: null,
    paper: paper
      ? {
          id: 'p1',
          title: '卷',
          examLabel: '六级',
          sessionLabel: '2026年6月',
          setLabel: '第1套',
          sourcePdf: null,
          sourceSha256: null,
          sourcePath: null,
          pageCount: null
        }
      : null,
    articleUnitId: 'u2',
    defaultArticleId: null,
    entries: { e1: entry },
    units: [
      {
        unitId: 'u1',
        ordinal: 1,
        unitKind: 'long_match',
        partLabel: '长篇匹配',
        label: '长篇匹配',
        status: 'reliable',
        articleId: 'a1',
        occurrences: [first]
      },
      {
        unitId: 'u2',
        ordinal: 2,
        unitKind: 'careful_reading',
        partLabel: '仔细阅读 Passage One',
        label: '仔细阅读 Passage One',
        status: 'reliable',
        articleId: 'a2',
        occurrences: [second]
      }
    ],
    articleGroups: [
      {
        id: 'paragraph:1',
        kind: 'paragraph',
        label: '第 1 段',
        paragraphId: '1',
        paragraphOrdinal: 1,
        paragraphLetter: null,
        occurrences: [second]
      }
    ],
    counts: { paper: { entryCount: 1, occurrenceCount: 2 }, article: { entryCount: 1, occurrenceCount: 1 } }
  }
}

describe('buildGroups', () => {
  it('本卷按单元分组，同一个词条在其他单元的处数可对照，总数按整卷算', () => {
    const groups = buildGroups(view(true), 'paper')
    expect(groups.map((group) => group.unitId)).toEqual(['u1', 'u2'])
    const card = groups[0]?.cards[0]
    expect(card?.occurrences.map((item) => item.key)).toEqual(['sentence:a'])
    expect(card?.others.map((item) => item.key)).toEqual(['sentence:b'])
    expect(groups[1]?.cards[0]?.others.map((item) => item.key)).toEqual(['sentence:a'])
  })

  it('本篇也把本卷其他单元算进「其他语境」；组内仍按正文段落与题目分', () => {
    const groups = buildGroups(view(true), 'article')
    expect(groups.map((group) => group.kind)).toEqual(['paragraph'])
    expect(groups[0]?.unitId).toBe('u2')
    expect(groups[0]?.cards[0]?.others.map((item) => item.key)).toEqual(['sentence:a'])
  })

  it('单独文章没有本卷：其他语境只看这一篇', () => {
    const standalone = view(false)
    const groups = buildGroups(standalone, 'article')
    expect(groups[0]?.cards[0]?.others).toEqual([])
  })
})
