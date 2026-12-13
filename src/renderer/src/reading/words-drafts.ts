/**
 * 集中整理的草稿规则（纯函数）。
 *
 * 草稿按「单元（或文章）+ 词条」保存：同一个词在不同单元各写各的，切范围回来
 * 还能接着写。每次编辑推进 `revision`；保存返回时只有版本没变才清空，后来输入的
 * 新稿、或者保存失败，都原样留着——旧响应迟到不能覆盖新稿。
 */

export type DraftRecord = {
  text: string
  /** 每次编辑 +1。 */
  revision: number
  selectionStart: number
  selectionEnd: number
}

/** 草稿身份：单元优先，单独文章退回文章 id。跨单元同词不串。 */
export function draftKeyFor(unitId: string | null, articleId: string | null, entryId: string): string {
  return `${unitId ?? articleId ?? 'article'}:${entryId}`
}

/**
 * 新输入产生新版本。选区优先用输入框这一拍的真实光标（切换范围后能回到同一处）；
 * 起草填充这类没有光标的情况才落到末尾。
 */
export function nextDraft(
  previous: DraftRecord | null,
  text: string,
  selection?: { start: number; end: number }
): DraftRecord {
  const max = text.length
  const start = selection === undefined ? max : Math.min(Math.max(0, selection.start), max)
  const end = selection === undefined ? max : Math.min(Math.max(0, selection.end), max)
  return {
    text,
    revision: (previous?.revision ?? 0) + 1,
    selectionStart: start,
    selectionEnd: end
  }
}

/**
 * 保存成功后要怎么处理草稿：版本仍是保存时那一版才清空；
 * 期间改过（rev 更新）就保留新稿，绝不拿旧响应盖掉它。
 */
export function draftAfterSave(
  current: DraftRecord | null,
  savedRevision: number
): DraftRecord | null {
  if (current === null || current.revision !== savedRevision) return null
  return {
    text: '',
    revision: savedRevision + 1,
    selectionStart: 0,
    selectionEnd: 0
  }
}
