import { describe, expect, it } from 'vitest'
import {
  paperTargetKey,
  paperTargetOf,
  paperTextParts,
  splitClozeSegments,
  targetKeyOfParts
} from './paper-text'

describe('卷面文字的高亮与选区', () => {
  it('每种卷面目标的身份都用目标类型加稳定 id，不靠题号', () => {
    expect(paperTargetKey({ kind: 'directions' })).toBe('directions:')
    expect(paperTargetKey({ kind: 'given-sentence' })).toBe('given-sentence:')
    expect(paperTargetKey({ kind: 'unit-paragraph', paragraphId: 'p1' })).toBe(
      'unit-paragraph:p1'
    )
    expect(paperTargetKey({ kind: 'group-prompt', groupId: 'g-1' })).toBe(
      'group-prompt:g-1'
    )
    expect(paperTargetKey({ kind: 'question-stem', questionId: 'q-1' })).toBe(
      'question-stem:q-1'
    )
    expect(
      paperTargetKey({ kind: 'option', questionId: 'q-1', optionId: 'q-1:A' })
    ).toBe('option:q-1:A')
    expect(paperTargetKey({ kind: 'word-bank', wordBankItemId: 'wb-L' })).toBe(
      'word-bank:wb-L'
    )
    expect(targetKeyOfParts('option', 'q-1:A')).toBe('option:q-1:A')
  })

  it('从库里的身份还原出收词目标，题干 id 不参与选项身份', () => {
    expect(paperTargetOf('option', 'q-1:A')).toEqual({
      kind: 'option',
      questionId: '',
      optionId: 'q-1:A'
    })
    expect(paperTargetOf('word-bank', 'wb-L')).toEqual({
      kind: 'word-bank',
      wordBankItemId: 'wb-L'
    })
    expect(paperTargetOf('directions', '')).toEqual({ kind: 'directions' })
  })

  it('只切出这一段里的高亮，区间超出本段时裁掉，不串到相邻选项', () => {
    const text = 'They experience harassment online.'
    const parts = paperTextParts(text, 0, text.length, [
      {
        entryId: 'e-1',
        markId: 'm-1',
        label: 'harassment',
        start: 16,
        end: 26,
        selected: false,
        ink: false
      }
    ])
    expect(parts.map((part) => part.text).join('')).toBe(text)
    expect(parts.find((part) => part.highlight !== null)?.text).toBe('harassment')

    // 只渲染后一段（例如填空空缺之后的文字）时，落在别处的高亮不出现。
    const tail = paperTextParts(text, 27, text.length, [
      {
        entryId: 'e-1',
        markId: 'm-1',
        label: 'harassment',
        start: 16,
        end: 26,
        selected: false,
        ink: false
      }
    ])
    expect(tail.every((part) => part.highlight === null)).toBe(true)
    expect(tail.map((part) => part.text).join('')).toBe(text.slice(27))
  })

  it('同一处既有已收又有本次选中时，选中态优先且只留一段', () => {
    const text = 'online harassment'
    const parts = paperTextParts(text, 0, text.length, [
      {
        entryId: 'e-1',
        markId: 'm-1',
        label: 'harassment',
        start: 7,
        end: 17,
        selected: false,
        ink: false
      },
      {
        entryId: 'e-1',
        markId: null,
        label: 'harassment',
        start: 7,
        end: 17,
        selected: true,
        ink: true
      }
    ])
    const highlighted = parts.filter((part) => part.highlight !== null)
    expect(highlighted).toHaveLength(1)
    expect(highlighted[0]?.highlight?.selected).toBe(true)
  })

  it('同一段里两个词条范围重叠时，里层仍然可见、点得开', () => {
    const text = 'online harassment'
    const parts = paperTextParts(text, 0, text.length, [
      {
        entryId: 'e-outer',
        markId: 'm-outer',
        label: 'online harassment',
        start: 0,
        end: 17,
        selected: false,
        ink: false
      },
      {
        entryId: 'e-inner',
        markId: 'm-inner',
        label: 'harassment',
        start: 7,
        end: 17,
        selected: false,
        ink: false
      }
    ])
    const byLabel = new Map(
      parts
        .filter((part) => part.highlight !== null)
        .map((part) => [part.highlight?.label, part.text])
    )
    expect(byLabel.get('online harassment')).toBe('online ')
    expect(byLabel.get('harassment')).toBe('harassment')
  })

  it('填空正文按空缺切开，圈词不能跨过 ___26___', () => {
    const text = 'The proposals ___26___ caps on rent prices, preventing landlords.'
    const segments = splitClozeSegments(text)
    expect(segments.length).toBe(2)
    expect(text.slice(segments[0]!.from, segments[0]!.to)).toBe('The proposals ')
    expect(text.slice(segments[1]!.from, segments[1]!.to)).toBe(
      ' caps on rent prices, preventing landlords.'
    )
  })
})
