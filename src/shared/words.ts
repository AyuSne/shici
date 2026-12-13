import type { EntrySummary, PaperTextKind } from './entries'
import type { ArticleDetail } from './library'
import type { PaperUnitKind, PaperUnitStatus, PaperSourceRef } from './paper'

/**
 * 集中整理的跨层类型：同一页里可以按「本卷」或「本篇」看实际收下的词。
 *
 * 范围只改筛选，不改身份：一处正文原句仍是一条 entry_sentence，一处题干 / 选项 /
 * 词库项 / 说明 / 给定句仍是一条 entry_paper_source。词条数按词条去重，处数按收集
 * 关联去重——同一个词条在正文和选项各收一次，是一个词条、两处。
 *
 * 视图本身只读：查看、切换范围、展开其他语境都不写库；学习内容只在显式保存时写。
 */

export type WordsScope = 'paper' | 'article'

/**
 * 一处真实收集。`kind` 说明它是完整原句还是卷面上的非整句文字；
 * `text` 与 `surfaceOffset` 让界面原样标出当时圈下的词形，不重新解析选区。
 */
export type WordsOccurrence = {
  /** 稳定身份：`sentence:<entry_sentence id>` 或 `paper:<entry_paper_source id>`。 */
  key: string
  /** entry_sentence 或 entry_paper_source 的 id。 */
  id: string
  kind: 'sentence' | 'paper'
  entryId: string
  /** 当时圈下的词形，原样保留。 */
  surface: string
  /** 出处目标的完整真实文字：原句，或选项 / 题干 / 词库项 / 说明的原文。 */
  text: string
  /** 圈下的词形在 text 里的起始位置。 */
  surfaceOffset: number
  /** 「第 2 段 · 第 1 句」「第 47 题 A 项」「词库 L 项」这类出处说明。 */
  sourceLabel: string
  /** 带篇名 / 卷名的完整出处：「文章 · 第 2 段 · 第 1 句」或「卷 · 单元 · 第 47 题 A 项」。 */
  sourceContext: string
  /** 原 PDF 页码；卷面没给时为 null。 */
  page: number | null
  /** 收集之后才写下的学习内容才算这一处已整理；旧内容不自动算新语境已整理。 */
  organized: boolean
  collectedAt: string
  /** 所属卷内单元；单独文章（不属于任何卷）为空串。 */
  unitId: string
  /** 正文原句的段落与句序；卷面文字为 null。 */
  paragraphId: string | null
  paragraphOrdinal: number | null
  paragraphLetter: string | null
  sentenceOrdinal: number | null
  /** 卷面文字的稳定目标身份；正文原句为 null。 */
  targetKind: PaperTextKind | null
  targetId: string | null
  /** 这一版卷面里已经对不上这个位置（旧文字快照仍然保留）。 */
  missing: boolean
}

/** 本卷某单元里实际收下的全部处，按章与卷面顺序排好。 */
export type WordsUnitGroup = {
  unitId: string
  /** 单元序号，1 起，直接可写进界面。 */
  ordinal: number
  unitKind: PaperUnitKind
  partLabel: string
  label: string
  status: PaperUnitStatus
  /** 仅长篇匹配与仔细阅读指向既有独立文章。 */
  articleId: string | null
  occurrences: WordsOccurrence[]
}

/**
 * 本篇的一组：正文段落按段序，最后补一组本单元的题目 / 词库等卷面文字。
 * `kind === 'questions'` 时不带段落身份，组头写「本篇题目」。
 */
export type WordsOccurrenceGroup = {
  id: string
  kind: 'paragraph' | 'questions'
  label: string
  paragraphId: string | null
  paragraphOrdinal: number | null
  paragraphLetter: string | null
  occurrences: WordsOccurrence[]
}

/** 一个范围的真实计数：词条按词条去重，处数按收集关联去重。 */
export type WordsCounts = {
  entryCount: number
  occurrenceCount: number
}

export type WordsView = {
  /** 从单篇进入时这一篇文章；只从整卷进入且没指定文章时为 null。 */
  article: ArticleDetail | null
  /** 这篇文章所属的卷；单独文章（AI 生成等）为 null。 */
  paper: PaperSourceRef | null
  /** 这一篇在卷内的单元；不在卷内时为 null。 */
  articleUnitId: string | null
  /** 从整卷切到「本篇」时优先打开的文章；整卷里没有可独立打开的文章时为 null。 */
  defaultArticleId: string | null
  /** 这一份视图里出现的词条，按 id 去重后只带一份完整摘要。 */
  entries: Record<string, EntrySummary>
  /** 本卷的全部收集，按章节与卷面真实顺序分组。 */
  units: WordsUnitGroup[]
  /** 本篇的分组：正文段落（按段序）与所属题目。 */
  articleGroups: WordsOccurrenceGroup[]
  /** 两个范围各自的真实计数；文章不属于任何卷时 `paper` 为 null。 */
  counts: {
    paper: WordsCounts | null
    article: WordsCounts | null
  }
}
