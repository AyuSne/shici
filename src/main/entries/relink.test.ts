import { describe, expect, it } from 'vitest'
import type { PaperTextKind } from '../../shared/entries'
import {
  findSurface,
  normalizeForMatch,
  planPaperRelocation,
  planSentenceRelocation,
  similarity,
  type PaperSourceSnapshot,
  type RevisedSentence,
  type RevisedTarget,
  type SentenceSnapshot
} from './relink'

/**
 * 迁移判断的公开行为：同一篇 / 同一单元、同一内容角色、原文与选区能唯一可靠对应时自动接上；
 * 两处同文、目标消失与所选词已改变时一律保留待重新关联，不靠页码、序号或拼写猜。
 */

function sentence(
  paragraphId: string,
  paragraphOrdinal: number,
  sentenceOrdinal: number,
  text: string,
  start: number,
  end: number,
  page = 5
): RevisedSentence {
  return {
    paragraphId,
    paragraphOrdinal,
    paragraphText: text,
    sentenceOrdinal,
    text,
    start,
    end,
    page
  }
}

function snapshot(overrides: Partial<SentenceSnapshot> = {}): SentenceSnapshot {
  return {
    articleId: 'paper-c1',
    paragraphId: 'p1',
    sentenceOrdinal: 0,
    surface: 'resilient',
    start: 4,
    end: 13,
    sentenceText: 'The resilient city grew.',
    paragraphText: 'The resilient city grew.',
    page: 5,
    ...overrides
  }
}

describe('normalizeForMatch / findSurface', () => {
  it('归一化只去掉行末断词与多余空白，并保留每个字符的原文位置', () => {
    const normalized = normalizeForMatch('seeking collab-\noration  across  cities')
    expect(normalized.text).toBe('seeking collaboration across cities')
    expect(normalized.text.length).toBe(normalized.units.length)
    const hello = normalized.units[0]!
    expect(hello).toEqual({ start: 0, end: 1 })
  })

  it('逐字找不到时按归一化找，仍能落回真实文字区间', () => {
    const text = 'travellers seek collab-\noration now'
    const match = findSurface(text, 'collaboration')
    expect(match).not.toBeNull()
    expect(match!.mode).toBe('normalized')
    expect(text.slice(match!.start, match!.end)).toBe('collab-\noration')
  })

  it('同一个表达在一段里出现两次时给出次数，交给调用方判为不唯一', () => {
    const match = findSurface('growth and growth again', 'growth')
    expect(match).not.toBeNull()
    expect(match!.occurrences).toBe(2)
  })

  it('相似度只用于给出最接近的一段，不当作唯一对应', () => {
    expect(similarity('resilient city', 'resilient city')).toBe(1)
    expect(similarity('resilient', 'resilience')).toBeGreaterThan(0.6)
    expect(similarity('resilient', 'completely different words')).toBeLessThan(0.3)
  })
})

describe('planSentenceRelocation', () => {
  it('同一段同一句原文不变时原地接上，保留原词形与区间', () => {
    const outcome = planSentenceRelocation(snapshot(), [
      sentence('p1', 0, 0, 'The resilient city grew.', 0, 24)
    ])
    expect(outcome.status).toBe('relocated')
    if (outcome.status !== 'relocated') return
    expect(outcome.anchor).toEqual({ paragraphId: 'p1', sentenceOrdinal: 0, start: 4, end: 13 })
    expect(outcome.surface).toBe('resilient')
  })

  it('修正断词与拆分段落之后，仍按原表达把区间接回新文字', () => {
    const outcome = planSentenceRelocation(
      snapshot({
        paragraphId: 'p1',
        sentenceText: 'Many travellers seek reliable collab- oration in cities.',
        surface: 'reliable',
        start: 22,
        end: 30,
        paragraphText: 'Many travellers seek reliable collab- oration in cities.'
      }),
      [
        sentence('p2', 1, 0, 'Many travellers seek reliable collaboration in cities.', 0, 53),
        sentence('p2', 1, 1, 'They value reliable networks.', 54, 86)
      ]
    )
    expect(outcome.status).toBe('relocated')
    if (outcome.status !== 'relocated') return
    expect(outcome.anchor.paragraphId).toBe('p2')
    expect(outcome.surface).toBe('reliable')
    expect('Many travellers seek reliable collaboration in cities.'.slice(21, 29)).toBe(
      'reliable'
    )
    expect(outcome.anchor.start).toBe(21)
    expect(outcome.anchor.end).toBe(29)
  })

  it('两处同文且都不在原锚点时保留待重新关联，并给出两个候选', () => {
    const outcome = planSentenceRelocation(
      snapshot({
        paragraphId: 'p4',
        sentenceText: 'The policy failed in every county.',
        paragraphText: 'The policy failed in every county.',
        surface: 'policy',
        start: 4,
        end: 10
      }),
      [
        sentence('p1', 0, 0, 'The policy failed in every county.', 0, 33),
        sentence('p2', 1, 0, 'The policy failed in every county.', 0, 33)
      ]
    )
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('ambiguous')
    expect(outcome.candidates).toHaveLength(2)
  })

  it('两处同文但只有一处仍在原段落时，按段落身份唯一接上', () => {
    const outcome = planSentenceRelocation(
      snapshot({
        paragraphId: 'p2',
        sentenceText: 'The policy failed in every county.',
        paragraphText: 'The policy failed in every county.',
        surface: 'policy',
        start: 4,
        end: 10
      }),
      [
        sentence('p1', 0, 0, 'The policy failed in every county.', 0, 33),
        sentence('p2', 1, 0, 'The policy failed in every county.', 0, 33)
      ]
    )
    expect(outcome.status).toBe('relocated')
    if (outcome.status !== 'relocated') return
    expect(outcome.anchor.paragraphId).toBe('p2')
  })

  it('原句消失时保留待重新关联，不拿附近另一句冒充命中', () => {
    const outcome = planSentenceRelocation(snapshot(), [
      sentence('p1', 0, 0, 'A different opening sentence remains.', 0, 34)
    ])
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('missing')
    expect(outcome.candidates).toHaveLength(0)
  })

  it('所选词本身改正时标为「已改变」，并给出同段候选等用户确认', () => {
    const outcome = planSentenceRelocation(
      snapshot({
        surface: 'resilient',
        start: 4,
        end: 13,
        sentenceText: 'The resilient city grew.',
        paragraphText: 'The resilient city grew.'
      }),
      [sentence('p1', 0, 0, 'The resilience of the city grew steadily.', 0, 39)]
    )
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('changed')
    expect(outcome.candidates).toHaveLength(1)
    expect(outcome.candidates[0]!.paragraphId).toBe('p1')
  })
})

function target(
  targetKind: PaperTextKind,
  targetId: string,
  text: string,
  label: string,
  order: number,
  page = 8,
  unitId = 'cet6-2026-06-s1-c1'
): RevisedTarget {
  return { unitId, targetKind, targetId, text, label, page, order }
}

function paperSnapshot(overrides: Partial<PaperSourceSnapshot> = {}): PaperSourceSnapshot {
  return {
    paperId: 'cet6-2026-06-s1',
    unitId: 'cet6-2026-06-s1-c1',
    targetKind: 'option',
    targetId: 'unit:q-1:A',
    surface: 'make',
    start: 9,
    end: 13,
    text: 'Because harassment claims have risen sharply.',
    label: '第 46 题 A 项',
    page: 8,
    ...overrides
  }
}

describe('planPaperRelocation', () => {
  it('同一目标里文字前后改动、表达仍在时接回同一目标并更新区间', () => {
    const outcome = planPaperRelocation(
      paperSnapshot({
        targetId: 'unit:q-1:A',
        surface: 'harassment',
        start: 8,
        end: 18,
        text: 'Because harassment claims have risen sharply.'
      }),
      [
        target(
          'option',
          'unit:q-1:A',
          'Because workplace harassment claims have risen sharply.',
          '第 46 题 A 项',
          0
        )
      ]
    )
    expect(outcome.status).toBe('relocated')
    if (outcome.status !== 'relocated') return
    expect(outcome.anchor.targetId).toBe('unit:q-1:A')
    expect(outcome.anchor.start).toBe(18)
    expect(outcome.anchor.end).toBe(28)
  })

  it('目标身份换了但同一单元的同一类文字只出现一次时，按唯一对应迁过去', () => {
    const outcome = planPaperRelocation(
      paperSnapshot({
        targetId: 'unit:q-1:A',
        surface: 'make progress',
        start: 2,
        end: 14,
        text: 'They make progress quickly.'
      }),
      [
        target('option', 'unit:q-2:B', 'They make progress quickly.', '第 47 题 B 项', 1),
        target('option', 'unit:q-2:C', 'They fall behind slowly.', '第 47 题 C 项', 2)
      ]
    )
    expect(outcome.status).toBe('relocated')
    if (outcome.status !== 'relocated') return
    expect(outcome.anchor.targetId).toBe('unit:q-2:B')
  })

  it('两处选项文字相同且原目标已不在时保留待重新关联', () => {
    const outcome = planPaperRelocation(
      paperSnapshot({
        targetId: 'unit:q-1:A',
        surface: 'make progress',
        start: 2,
        end: 14,
        text: 'They make progress quickly.'
      }),
      [
        target('option', 'unit:q-2:B', 'They make progress quickly.', '第 47 题 B 项', 1),
        target('option', 'unit:q-2:C', 'They make progress quickly.', '第 47 题 C 项', 2)
      ]
    )
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('ambiguous')
    expect(outcome.candidates).toHaveLength(2)
  })

  it('题干不会因为选项里有同一个词就被当成新位置', () => {
    const outcome = planPaperRelocation(
      paperSnapshot({
        targetKind: 'question-stem',
        targetId: 'unit:q-1',
        surface: 'harassment',
        start: 8,
        end: 18,
        text: 'Why does harassment matter?'
      }),
      [
        target('option', 'unit:q-1:A', 'Because harassment increased.', '第 46 题 A 项', 0),
        target('question-stem', 'unit:q-1', 'What did the study show?', '第 46 题题干', 1)
      ]
    )
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('changed')
    for (const candidate of outcome.candidates) {
      expect(candidate.targetKind).toBe('question-stem')
    }
  })

  it('目标与所选词都已消失时保留待重新关联，不新增收集', () => {
    const outcome = planPaperRelocation(
      paperSnapshot({
        targetId: 'unit:q-9:A',
        surface: 'notwithstanding',
        start: 0,
        end: 14,
        text: 'Notwithstanding the delay, work continued.'
      }),
      [target('option', 'unit:q-2:B', 'An entirely different sentence.', '第 47 题 B 项', 0)]
    )
    expect(outcome.status).toBe('pending')
    if (outcome.status !== 'pending') return
    expect(outcome.reason).toBe('missing')
    expect(outcome.candidates).toHaveLength(0)
  })
})
