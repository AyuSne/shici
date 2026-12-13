import type { EntrySummary } from '../../../shared/entries'
import type { WordsOccurrence, WordsScope, WordsView } from '../../../shared/words'
import { draftKeyFor } from './words-drafts'

/**
 * 集中整理的分组规则：本卷按单元、组内按卷面顺序；本篇按正文段落与所属题目。
 * 同一个词条在同一单元（单独文章则是同一篇）里共用一份草稿与展开状态，
 * 所以卡片身份是「单元 + 词条」，不是「组 + 词条」。
 */

export type CardGroup = {
  id: string
  /** 所属单元（单独文章为文章 id）；草稿与「其他语境」按它归组。 */
  unitId: string
  kind: 'unit' | 'paragraph' | 'questions'
  label: string
  /** 组头右侧的计数与补充说明。 */
  meta: string
  cards: EntryCardData[]
}

export type EntryCardData = {
  /** 草稿与展开状态的稳定身份：单元（或文章）+ 词条。 */
  key: string
  entryId: string
  entry: EntrySummary
  occurrences: WordsOccurrence[]
  /** 本范围其他组里同一个词条的已收处。 */
  others: WordsOccurrence[]
}

/** 一个范围里所有组拍平，供「其他语境」与计数共用。 */
export function allOccurrences(groups: readonly { occurrences: WordsOccurrence[] }[]): WordsOccurrence[] {
  return groups.flatMap((group) => group.occurrences)
}

function cardsOf(
  view: WordsView,
  occurrences: readonly WordsOccurrence[],
  everything: readonly WordsOccurrence[],
  keyPrefix: string
): EntryCardData[] {
  const byEntry = new Map<string, WordsOccurrence[]>()
  for (const occurrence of occurrences) {
    const list = byEntry.get(occurrence.entryId) ?? []
    list.push(occurrence)
    byEntry.set(occurrence.entryId, list)
  }
  const cards: EntryCardData[] = []
  for (const [entryId, list] of byEntry) {
    const entry = view.entries[entryId]
    // 词条刚被删掉、关联还没清完时跳过，不在界面上留一张打不开的卡。
    if (entry === undefined) continue
    const shown = new Set(list.map((occurrence) => occurrence.key))
    cards.push({
      key: draftKeyFor(keyPrefix, null, entryId),
      entryId,
      entry,
      occurrences: list,
      others: everything.filter(
        (occurrence) => occurrence.entryId === entryId && !shown.has(occurrence.key)
      )
    })
  }
  return cards
}

function groupWordsCountText(count: number): string {
  return `${count} 个词条`
}

function paperGroups(view: WordsView): CardGroup[] {
  const everything = allOccurrences(view.units)
  return view.units.map((unit): CardGroup => {
    const cards = cardsOf(view, unit.occurrences, everything, unit.unitId)
    return {
      id: unit.unitId,
      unitId: unit.unitId,
      kind: 'unit',
      label: `第 ${unit.ordinal} 单元 · ${unit.partLabel}`,
      meta: groupWordsCountText(cards.length),
      cards
    }
  })
}

function articleGroups(view: WordsView): CardGroup[] {
  // 本篇里对照的是「本卷」其他已收语境：有卷时把整卷收集都算进来，
  // 单独文章才只看这一篇。
  const everything =
    view.paper === null ? allOccurrences(view.articleGroups) : allOccurrences(view.units)
  const keyPrefix = view.articleUnitId ?? view.article?.id ?? 'article'
  return view.articleGroups.map((group): CardGroup => {
    const cards = cardsOf(view, group.occurrences, everything, keyPrefix)
    return {
      id: group.id,
      unitId: view.articleUnitId ?? view.article?.id ?? '',
      kind: group.kind,
      label: group.label,
      meta: groupWordsCountText(cards.length),
      cards
    }
  })
}

export function buildGroups(view: WordsView, scope: WordsScope): CardGroup[] {
  return scope === 'paper' ? paperGroups(view) : articleGroups(view)
}
