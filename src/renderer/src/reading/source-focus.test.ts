import { describe, expect, it } from 'vitest'
import type { PaperUnitContent } from '../../../shared/paper'
import type { PdfPageRegion } from '../../../shared/pdf-preview'
import type { ReadingParagraph } from '../../../shared/reading'
import {
  optionFocusOf,
  questionFocusOf,
  resolveSourceView,
  sameSourceFocus,
  sentenceFocusOf,
  sourceFocusLabel,
  type SourceFocus,
  type SourceUnitBounds
} from './source-focus'

/**
 * 原卷对照的退级规则：
 * - 题目 / 选项 / 单元区域带坐标 → 精确高亮；
 * - 原句只记到物理页 → 回到那一页并说明「没有精确版面坐标」；
 * - 目标超出本单元页范围时不擅自跳到别处，退回本单元可确认的位置并说明。
 */

const questionRegion: PdfPageRegion = {
  page: 7,
  x: 0.05,
  y: 0.03,
  width: 0.47,
  height: 0.09,
  label: '第 7 页 · 第 46 题'
}

const unitRegion: PdfPageRegion = {
  page: 6,
  x: 0.05,
  y: 0.36,
  width: 0.88,
  height: 0.57,
  label: 'Part III Reading · Section C Passage One'
}

const bounds: SourceUnitBounds = { pageStart: 6, pageEnd: 7, region: unitRegion }

const content: PaperUnitContent = {
  directions: null,
  omissionNotice: null,
  givenSentence: null,
  chinesePassage: null,
  passageTitle: null,
  paragraphs: [],
  wordBank: [],
  questionGroups: [],
  questions: [
    {
      itemId: 'q-46',
      number: 46,
      stem: 'What does the author believe?',
      layout: 'single-column',
      status: 'reliable',
      region: questionRegion,
      options: [
        {
          optionId: 'q-46:A',
          letter: 'A',
          text: 'To stop children using it is unrealistic.',
          region: { ...questionRegion, y: 0.06, height: 0.01, label: '第 7 页 · A 项' }
        }
      ]
    }
  ]
}

const paragraphs: ReadingParagraph[] = [
  {
    id: 'A',
    ordinal: 0,
    letter: 'A',
    text: 'Employers approach hiring differently.',
    pageStart: 6,
    pageEnd: 6,
    sentences: [
      {
        ordinal: 0,
        text: 'Employers approach hiring differently.',
        start: 0,
        end: 38,
        page: 6
      },
      { ordinal: 1, text: 'Practice keeps it alive.', start: 39, end: 64, page: 7 }
    ],
    annotations: []
  }
]

describe('题目、选项与单元区域的精确落点', () => {
  it('题目区域带坐标时直接高亮，不退级也不提示', () => {
    const focus: SourceFocus = {
      kind: 'question',
      itemId: 'q-46',
      number: 46,
      region: questionRegion
    }
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 7,
      region: questionRegion,
      label: '第 46 题',
      notice: null
    })
  })

  it('选项按题号与字母说清是哪一项，仍然精确高亮', () => {
    const focus = optionFocusOf(content, 'q-46:A')!
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 7,
      region: content.questions[0]!.options[0]!.region,
      label: '第 46 题 A 项',
      notice: null
    })
  })

  it('单元区域可直接呈现整块版面', () => {
    const focus: SourceFocus = { kind: 'unit', unitId: 'unit-1', region: unitRegion }
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 6,
      region: unitRegion,
      label: 'Part III Reading · Section C Passage One',
      notice: null
    })
  })

  it('没有指定目标时按整块单元呈现', () => {
    expect(resolveSourceView(null, bounds)).toEqual({
      page: 6,
      region: unitRegion,
      label: 'Part III Reading · Section C Passage One',
      notice: null
    })
  })

  it('题目没有自己的坐标时退到本单元区域，并说明为什么', () => {
    const focus: SourceFocus = { kind: 'question', itemId: 'q-47', number: 47, region: null }
    const view = resolveSourceView(focus, bounds)
    expect(view.region).toBe(unitRegion)
    expect(view.page).toBe(6)
    expect(view.label).toContain('Passage One')
    expect(view.notice).toContain('第 47 题没有单独记录原页坐标')
    expect(view.notice).toContain('第 6 页')
  })

  it('单元也没有区域时只回到物理页，不假装精确定位', () => {
    const focus: SourceFocus = { kind: 'question', itemId: 'q-48', number: 48, region: null }
    const view = resolveSourceView(focus, { pageStart: 6, pageEnd: 7, region: null })
    expect(view).toEqual({
      page: 6,
      region: null,
      label: '第 6 页',
      notice: '第 48 题没有记录原页坐标，已回到本单元第 6 页。'
    })
  })
})

describe('原句只退到物理页并说明', () => {
  it('原句有页码时回到那一页，明确说没有精确版面坐标', () => {
    const focus = sentenceFocusOf(paragraphs, 'A', 1)!
    expect(focus).toMatchObject({ kind: 'sentence', page: 7, sentenceOrdinal: 1 })
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 7,
      region: null,
      label: '第 7 页',
      notice: '原句没有精确版面坐标，已回到第 7 页，请对照该页找到这一句。'
    })
  })

  it('原句正好落在本单元区域那一页时，连整块区域一起高亮', () => {
    const focus = sentenceFocusOf(paragraphs, 'A', 0)!
    expect(focus).toMatchObject({ kind: 'sentence', page: 6 })
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 6,
      region: unitRegion,
      label: 'Part III Reading · Section C Passage One',
      notice: '原句没有精确版面坐标，已回到本单元整块区域（第 6 页）。'
    })
  })

  it('原句没有页码时退到本单元首页与整块区域', () => {
    const focus: SourceFocus = {
      kind: 'sentence',
      paragraphId: 'B',
      sentenceOrdinal: 0,
      page: null,
      text: 'No page recorded.'
    }
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 6,
      region: unitRegion,
      label: 'Part III Reading · Section C Passage One',
      notice: '这一句没有记录原页位置，已回到本单元整块区域（第 6 页）。'
    })
  })

  it('页码不在本单元范围内时不跳去别处，退回本单元首页并说明', () => {
    const focus: SourceFocus = {
      kind: 'sentence',
      paragraphId: 'C',
      sentenceOrdinal: 0,
      page: 9,
      text: 'Out of range sentence.'
    }
    expect(resolveSourceView(focus, bounds)).toEqual({
      page: 6,
      region: unitRegion,
      label: 'Part III Reading · Section C Passage One',
      notice: '原句记录的页码不在本单元范围内，已回到本单元第 6 页。'
    })
  })

  it('连页码与单元页都没有时如实说明只能对照已保存正文', () => {
    const focus: SourceFocus = { kind: 'unit', unitId: 'unit-x', region: null }
    expect(
      resolveSourceView(focus, { pageStart: null, pageEnd: null, region: null })
    ).toEqual({
      page: null,
      region: null,
      label: '本单元',
      notice: '本单元没有记录原页位置，只能对照已保存的正文。'
    })
  })
})

describe('目标查找与短标签', () => {
  it('按题目与选项 id 找到精确落点，找不到时为空', () => {
    expect(questionFocusOf(content, 'q-46')).toMatchObject({ kind: 'question', number: 46 })
    expect(questionFocusOf(content, 'q-47')).toBeNull()
    expect(optionFocusOf(content, 'q-46:A')).toMatchObject({ kind: 'option', letter: 'A' })
    expect(optionFocusOf(content, 'q-46:B')).toBeNull()
    expect(questionFocusOf(null, 'q-46')).toBeNull()
    expect(optionFocusOf(null, 'q-46:A')).toBeNull()
  })

  it('句序失效时退回这一段第一句，段落不存在时为空', () => {
    expect(sentenceFocusOf(paragraphs, 'A', 99)).toMatchObject({ sentenceOrdinal: 0 })
    expect(sentenceFocusOf(paragraphs, 'A', null)).toMatchObject({ sentenceOrdinal: 0 })
    expect(sentenceFocusOf(paragraphs, 'missing', 0)).toBeNull()
    expect(sentenceFocusOf(paragraphs, null, 0)).toBeNull()
  })

  it('短标签说得清目标是题目、选项还是正在读的句子', () => {
    expect(
      sourceFocusLabel({ kind: 'question', itemId: 'q', number: 46, region: null })
    ).toBe('第 46 题')
    expect(
      sourceFocusLabel({
        kind: 'option',
        optionId: 'o',
        questionNumber: 46,
        letter: 'B',
        region: null
      })
    ).toBe('第 46 题 B 项')
    expect(sourceFocusLabel({ kind: 'unit', unitId: 'u', region: null })).toBe('本单元')
    expect(
      sourceFocusLabel({
        kind: 'sentence',
        paragraphId: 'A',
        sentenceOrdinal: 0,
        page: 6,
        text: 'Employers approach hiring differently from one another.'
      })
    ).toBe('正在读：Employers approach…')
  })

  it('同一处目标只算一次', () => {
    const a = questionFocusOf(content, 'q-46')!
    const b = questionFocusOf(content, 'q-46')!
    expect(sameSourceFocus(a, b)).toBe(true)
    expect(sameSourceFocus(a, optionFocusOf(content, 'q-46:A')!)).toBe(false)
  })
})
