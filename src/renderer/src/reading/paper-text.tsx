import type { MouseEvent as ReactMouseEvent } from 'react'
import type { PaperCollectionMark, PaperTextTarget } from '../../../shared/entries'
import { snapWordBounds } from './selection'

/**
 * 卷面文字的高亮与选区。
 *
 * 每一段可收的卷面文字（题干、选项、词库项、考试说明、给定句、非文章正文）单独成一块，
 * 块上记着它在目标文字里的区间。选区只在同一块里成立，跨选项、跨空缺的拖选一律拒收，
 * 因此不会拼出原卷没有的短语。题号、选项字母与段落字母不在块内。
 */

export type PaperTextHighlight = {
  entryId: string | null
  markId: string | null
  label: string
  start: number
  end: number
  selected: boolean
  ink: boolean
}

/** 当前刚圈下、还没落库的一处；落库后由 marks 接管。 */
export type PaperTextActiveSelection = {
  targetKey: string
  entryId: string | null
  label: string
  start: number
  end: number
  ink?: boolean
}

export type PaperTextBinding = {
  /** 本单元里全部卷面已收集标记。 */
  marks: readonly PaperCollectionMark[]
  active: PaperTextActiveSelection | null
  /** 从词条跳过来时正在定位的那一处；只做一次底色提示。 */
  focusedTargetKey?: string | null
  onSelect: (target: PaperTextTarget, range: { start: number; end: number }) => void
  onReject?: (message: string) => void
}

export function paperTargetKey(target: PaperTextTarget): string {
  switch (target.kind) {
    case 'directions':
      return 'directions:'
    case 'given-sentence':
      return 'given-sentence:'
    case 'unit-paragraph':
      return `unit-paragraph:${target.paragraphId}`
    case 'group-prompt':
      return `group-prompt:${target.groupId}`
    case 'question-stem':
      return `question-stem:${target.questionId}`
    case 'option':
      return `option:${target.optionId}`
    case 'word-bank':
      return `word-bank:${target.wordBankItemId}`
  }
}

export function targetKeyOfParts(kind: string, targetId: string): string {
  return `${kind}:${targetId}`
}

/** 从库里的目标身份还原出收词请求用的目标；题号不参与身份，题干 id 可留空。 */
export function paperTargetOf(
  kind: PaperCollectionMark['targetKind'],
  targetId: string
): PaperTextTarget {
  switch (kind) {
    case 'directions':
      return { kind: 'directions' }
    case 'given-sentence':
      return { kind: 'given-sentence' }
    case 'unit-paragraph':
      return { kind: 'unit-paragraph', paragraphId: targetId }
    case 'group-prompt':
      return { kind: 'group-prompt', groupId: targetId }
    case 'question-stem':
      return { kind: 'question-stem', questionId: targetId }
    case 'word-bank':
      return { kind: 'word-bank', wordBankItemId: targetId }
    case 'option':
      return { kind: 'option', questionId: '', optionId: targetId }
  }
}

function sameKey(mark: PaperCollectionMark, key: string): boolean {
  return targetKeyOfParts(mark.targetKind, mark.targetId) === key
}

/** 一段文字按高亮区间切块；重叠时后收的（selected）优先。 */
export function paperTextParts(
  text: string,
  from: number,
  to: number,
  highlights: readonly PaperTextHighlight[]
): Array<{ text: string; highlight: PaperTextHighlight | null }> {
  const local = highlights
    .map((highlight) => ({
      ...highlight,
      start: Math.max(highlight.start, from),
      end: Math.min(highlight.end, to)
    }))
    .filter((highlight) => highlight.end > highlight.start)
    .sort((left, right) => {
      if (left.selected !== right.selected) return left.selected ? -1 : 1
      // 范围重叠时让更小的一段先占位：先收整个短语、后又收其中的词，
      // 里层仍然看得见、点得开，外层剩下的部分照常显示。
      if (left.end - left.start !== right.end - right.start) {
        return left.end - left.start - (right.end - right.start)
      }
      return left.start - right.start || left.end - right.end
    })

  const boundaries = new Set<number>([from, to])
  for (const highlight of local) {
    boundaries.add(highlight.start)
    boundaries.add(highlight.end)
  }
  const points = [...boundaries].sort((left, right) => left - right)
  const parts: Array<{ text: string; highlight: PaperTextHighlight | null }> = []
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index] as number
    const end = points[index + 1] as number
    if (end <= start) continue
    const highlight =
      local.find(
        (candidate) => candidate.start <= start && candidate.end >= end
      ) ?? null
    const piece = text.slice(start, end)
    const previous = parts.at(-1)
    if (previous && previous.highlight?.markId === highlight?.markId && sameHighlight(previous.highlight, highlight)) {
      previous.text += piece
    } else {
      parts.push({ text: piece, highlight })
    }
  }
  return parts
}

function sameHighlight(
  left: PaperTextHighlight | null,
  right: PaperTextHighlight | null
): boolean {
  if (left === null || right === null) return left === right
  return (
    left.entryId === right.entryId &&
    left.markId === right.markId &&
    left.label === right.label &&
    left.selected === right.selected &&
    left.ink === right.ink
  )
}

/**
 * 浏览器选区落在这一块里时的目标内字符区间。选区跨出本块（例如从 A 项拖到 B 项）
 * 或落在空缺标记上时返回 null，由界面说明不能拼接。
 */
export function readPaperTextSelection(
  element: HTMLElement,
  text: string,
  from: number,
  to: number
): { start: number; end: number } | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
    return null
  }

  const prefix = document.createRange()
  prefix.selectNodeContents(element)
  prefix.setEnd(range.startContainer, range.startOffset)
  const localStart = prefix.toString().length
  const localEnd = localStart + range.toString().length
  if (localEnd <= localStart) return null

  const snapped = snapWordBounds(text, from + localStart, from + localEnd, {
    start: from,
    end: to
  })
  return snapped
}

/** 把按空白切开的一段英文按块渲染；每一块都能被圈选。 */
export function PaperTextSpan({
  text,
  target,
  from,
  to,
  binding
}: {
  /** 目标全文，用于偏移换算与吸附。 */
  text: string
  target: PaperTextTarget
  /** 这一段在目标文字里的区间；整段时是 0..text.length。 */
  from: number
  to: number
  binding?: PaperTextBinding
}) {
  const key = paperTargetKey(target)
  const highlights: PaperTextHighlight[] = []
  if (binding) {
    for (const mark of binding.marks) {
      if (!sameKey(mark, key)) continue
      highlights.push({
        entryId: mark.entryId,
        markId: mark.id,
        label: mark.entryMainForm,
        start: mark.start,
        end: mark.end,
        selected: false,
        ink: false
      })
    }
    if (binding.active !== null && binding.active.targetKey === key) {
      highlights.push({
        entryId: binding.active.entryId,
        markId: null,
        label: binding.active.label,
        start: binding.active.start,
        end: binding.active.end,
        selected: true,
        ink: binding.active.ink === true
      })
    }
  }

  function handleMouseUp(event: ReactMouseEvent<HTMLElement>): void {
    if (!binding) return
    const element = event.currentTarget
    const selection = window.getSelection()
    const selectedText = selection?.toString().trim() ?? ''
    if (selectedText.length === 0) return

    const range = readPaperTextSelection(element, text, from, to)
    if (range === null) {
      binding.onReject?.('一次只圈同一段文字里的词或短语，不能跨选项或跨空缺拼接。')
      return
    }
    selection?.removeAllRanges()
    binding.onSelect(target, range)
  }

  const parts = paperTextParts(text, from, to, highlights)
  const focused = binding?.focusedTargetKey === key
  return (
    <span
      className={focused ? 'paper-text is-focused' : 'paper-text'}
      data-paper-target={key}
      data-paper-from={from}
      data-paper-to={to}
      onMouseUp={handleMouseUp}
    >
      {parts.map((part, index) =>
        part.highlight === null ? (
          <span key={index}>{part.text}</span>
        ) : (
          <span
            key={index}
            className={
              part.highlight.selected ? 'paper-text-mark is-selected' : 'paper-text-mark'
            }
            data-entry-id={part.highlight.entryId ?? undefined}
            data-mark-id={part.highlight.markId ?? undefined}
            data-ink={part.highlight.ink ? 'true' : undefined}
            role={part.highlight.entryId === null ? undefined : 'button'}
            tabIndex={part.highlight.entryId === null ? undefined : 0}
            aria-label={
              part.highlight.entryId === null
                ? undefined
                : `查看词条 ${part.highlight.label}`
            }
          >
            {part.text}
          </span>
        )
      )}
    </span>
  )
}

/**
 * 含空缺的填空正文按空缺标记切开，一段空缺两侧各自成块：圈词不能跨过空缺，
 * 也不把 `___26___` 当成英文收进来。
 */
export function splitClozeSegments(text: string): Array<{ from: number; to: number }> {
  const segments: Array<{ from: number; to: number }> = []
  const pattern = /___\d{1,3}___/g
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) {
      segments.push({ from: cursor, to: match.index })
    }
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) {
    segments.push({ from: cursor, to: text.length })
  }
  return segments
}
