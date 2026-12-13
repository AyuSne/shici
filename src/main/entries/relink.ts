import type {
  EntryRelinkCandidate,
  EntryRelinkReason,
  PaperTextKind
} from '../../shared/entries'

/**
 * 换版重导与安全修订时的出处迁移规则。
 *
 * 一条旧出处能不能自动接到新位置，只按「同一篇 / 同一单元、同一内容角色、原文与选区能唯一
 * 可靠对应」判断：页码、序号、题号或同一个拼写单独出现都不够。能唯一对应时保留原来的
 * 记录 id、词形与收集时间，直接换锚点；对不上时把旧文、词形、范围与候选位置交给待重新关联。
 *
 * 这一层不读写数据库：调用方给出旧快照与新内容，这里只回答「接到哪」或「接不上，为什么」。
 */

/** 句子的新锚点：段内字符区间与所在句。 */
export type SentenceAnchor = {
  paragraphId: string
  sentenceOrdinal: number
  start: number
  end: number
}

/** 卷面目标的新锚点：目标身份与目标文字内的区间。 */
export type PaperAnchor = {
  unitId: string
  targetKind: PaperTextKind
  targetId: string
  start: number
  end: number
  /** 新目标位置的完整文字与出处说明；迁移后卷面出处按这一版显示。 */
  text: string
  label: string
  page: number | null
}

export type SentenceSnapshot = {
  articleId: string
  paragraphId: string
  sentenceOrdinal: number
  surface: string
  /** 段内字符区间。 */
  start: number
  end: number
  /** 收集时那一句的完整文字。 */
  sentenceText: string
  /** 那一句所在段落的完整文字。 */
  paragraphText: string
  page: number | null
}

export type PaperSourceSnapshot = {
  paperId: string
  unitId: string
  targetKind: PaperTextKind
  targetId: string
  surface: string
  /** 目标文字内的字符区间。 */
  start: number
  end: number
  /** 收集时目标的完整文字。 */
  text: string
  label: string
  page: number | null
}

/** 新正文里的一句；`start` / `end` 是段内字符区间。 */
export type RevisedSentence = {
  paragraphId: string
  paragraphOrdinal: number
  paragraphText: string
  sentenceOrdinal: number
  text: string
  start: number
  end: number
  page: number | null
}

/** 新版卷面里的一个目标文字：题干、选项、词库项、说明或非文章单元正文。 */
export type RevisedTarget = {
  unitId: string
  targetKind: PaperTextKind
  targetId: string
  text: string
  label: string
  page: number | null
  /** 卷面顺序，越小越靠前。 */
  order: number
}

export type RelocationPending = {
  status: 'pending'
  reason: EntryRelinkReason
  message: string
  candidates: EntryRelinkCandidate[]
}

export type SentenceRelocationOutcome =
  | {
      status: 'relocated'
      anchor: SentenceAnchor
      /** 新位置上的真实词形；与原词形不同时说明所选词已随新版改正。 */
      surface: string
      page: number | null
    }
  | RelocationPending

export type PaperRelocationOutcome =
  | {
      status: 'relocated'
      anchor: PaperAnchor
      surface: string
      page: number | null
    }
  | RelocationPending

export type RelocationOutcome = SentenceRelocationOutcome | PaperRelocationOutcome

const SPACE = /\s/

function isSpace(char: string): boolean {
  return SPACE.test(char)
}

/**
 * 比较用的归一化：去掉行末断词的连字符与换行，折叠空白。
 * 返回每个归一化字符对应的原文区间，迁移时据此把选区落回真实文字。
 */
export function normalizeForMatch(text: string): {
  text: string
  units: { start: number; end: number }[]
} {
  const units: { start: number; end: number }[] = []
  let out = ''
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === '-' && index + 1 < text.length && isSpace(text[index + 1]!)) {
      // 行末断词：「collab-\noration」按「collaboration」比较，但不改真实文字。
      let next = index + 1
      while (next < text.length && isSpace(text[next]!)) next += 1
      index = next
      continue
    }
    if (isSpace(char)) {
      let next = index
      while (next < text.length && isSpace(text[next]!)) next += 1
      out += ' '
      units.push({ start: index, end: next })
      index = next
      continue
    }
    out += char
    units.push({ start: index, end: index + 1 })
    index += 1
  }
  let start = 0
  let end = units.length
  while (start < end && out[start] === ' ') start += 1
  while (end > start && out[end - 1] === ' ') end -= 1
  return { text: out.slice(start, end), units: units.slice(start, end) }
}

function normalizeText(text: string): string {
  return normalizeForMatch(text).text
}

/** 严格相等或归一化后相等，都算同一段原文。 */
function sameText(left: string, right: string): 'exact' | 'normalized' | 'similar' | 'different' {
  if (left === right) return 'exact'
  const normalizedLeft = normalizeText(left)
  const normalizedRight = normalizeText(right)
  if (normalizedLeft === normalizedRight) return 'normalized'
  if (similarity(normalizedLeft, normalizedRight) >= 0.85) return 'similar'
  return 'different'
}

/** 0–1 的相似度；长度差太大时直接返回 0，避免无意义的比较。 */
export function similarity(left: string, right: string): number {
  if (left === right) return 1
  const longest = Math.max(left.length, right.length)
  if (longest === 0) return 1
  if (Math.abs(left.length - right.length) > longest * 0.6) return 0
  const distance = editDistance(left, right)
  return 1 - distance / longest
}

function editDistance(left: string, right: string): number {
  const previous = new Array<number>(right.length + 1)
  const current = new Array<number>(right.length + 1)
  for (let j = 0; j <= right.length; j += 1) previous[j] = j
  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i
    const leftChar = left[i - 1]!
    for (let j = 1; j <= right.length; j += 1) {
      const cost = leftChar === right[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost)
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j]!
  }
  return previous[right.length]!
}

type SurfaceMatch = {
  start: number
  end: number
  /** exact：逐字一致；normalized：只差断词与空白；similar：字面已改。 */
  mode: 'exact' | 'normalized' | 'similar'
  occurrences: number
}

function countOccurrences(haystack: string, needle: string): number[] {
  const found: number[] = []
  if (needle === '') return found
  let from = 0
  while (from <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) break
    found.push(at)
    from = at + 1
  }
  return found
}

/**
 * 在目标文字里找当时圈下的表达。先逐字找；找不到再按归一化找（断词、空白修正）；
 * 仍然找不到时才给出最接近的一段，并标成「所选词已改变」，等用户自己确认。
 */
export function findSurface(text: string, surface: string): SurfaceMatch | null {
  if (surface === '') return null
  const exact = countOccurrences(text, surface)
  if (exact.length > 0) {
    return {
      start: exact[0]!,
      end: exact[0]! + surface.length,
      mode: 'exact',
      occurrences: exact.length
    }
  }

  const normalizedText = normalizeForMatch(text)
  const normalizedSurface = normalizeText(surface)
  const normalizedHits = countOccurrences(normalizedText.text, normalizedSurface)
  if (normalizedHits.length > 0) {
    const startUnit = normalizedText.units[normalizedHits[0]!]
    const endUnit = normalizedText.units[normalizedHits[0]! + normalizedSurface.length - 1]
    if (startUnit && endUnit) {
      return {
        start: startUnit.start,
        end: endUnit.end,
        mode: 'normalized',
        occurrences: normalizedHits.length
      }
    }
  }

  const similar = findSimilarRange(normalizedText.text, normalizedSurface)
  if (!similar) return null
  const startUnit = normalizedText.units[similar.start]
  const endUnit = normalizedText.units[similar.end - 1]
  if (!startUnit || !endUnit) return null
  return {
    start: startUnit.start,
    end: endUnit.end,
    mode: 'similar',
    occurrences: 1
  }
}

function findSimilarRange(
  text: string,
  target: string
): { start: number; end: number } | null {
  if (text.length === 0 || target.length === 0) return null
  let best: { start: number; end: number; score: number } | null = null
  const minLength = Math.max(1, target.length - 3)
  const maxLength = Math.min(text.length, target.length + 3)
  for (let length = minLength; length <= maxLength; length += 1) {
    for (let start = 0; start + length <= text.length; start += 1) {
      const window = text.slice(start, start + length)
      if (Math.abs(window.length - target.length) > 3) continue
      const score = similarity(window, target)
      if (score < 0.6) continue
      if (best === null || score > best.score) {
        best = { start, end: start + length, score }
      }
    }
  }
  return best === null ? null : { start: best.start, end: best.end }
}

function candidateId(parts: readonly string[]): string {
  return parts.join('|')
}

function sentenceCandidate(
  candidate: RevisedSentence,
  match: SurfaceMatch,
  note: string,
  articleId: string
): EntryRelinkCandidate {
  return {
    id: candidateId([
      'sentence',
      candidate.paragraphId,
      String(candidate.sentenceOrdinal),
      String(match.start),
      String(match.end)
    ]),
    label: `第 ${candidate.paragraphOrdinal + 1} 段第 ${candidate.sentenceOrdinal + 1} 句`,
    text: candidate.text,
    start: match.start,
    end: match.end,
    page: candidate.page,
    note,
    articleId,
    paragraphId: candidate.paragraphId,
    sentenceOrdinal: candidate.sentenceOrdinal,
    paperId: null,
    unitId: null,
    targetKind: null,
    targetId: null
  }
}

/**
 * 正文原句的迁移判断。
 * - 文字一致（含断词 / 空白归一化）且唯一，或同一段同一句仍能对上，才自动接过去；
 * - 同一段文字在两处出现、目标句已消失，或所选词本身改变时，保留待重新关联。
 */
export function planSentenceRelocation(
  snapshot: SentenceSnapshot,
  revised: readonly RevisedSentence[]
): SentenceRelocationOutcome {
  const surface = snapshot.surface
  const oldSentence = snapshot.sentenceText
  const oldNormalized = normalizeText(oldSentence)

  const scored = revised
    .map((candidate) => {
      const textMatch = sameText(candidate.text, oldSentence)
      const rawSimilarity = similarity(oldNormalized, normalizeText(candidate.text))
      const sameParagraph = candidate.paragraphId === snapshot.paragraphId
      const sameOrdinal = sameParagraph && candidate.sentenceOrdinal === snapshot.sentenceOrdinal
      const strongText = textMatch === 'exact' || textMatch === 'normalized'
      const anchoredSimilar = sameOrdinal && rawSimilarity >= 0.5
      const verySimilar = rawSimilarity >= 0.9
      const related = strongText || anchoredSimilar || verySimilar || rawSimilarity >= 0.4
      const textScore = strongText ? 10 : Math.round(rawSimilarity * 8)
      const anchorScore = (sameParagraph ? 2 : 0) + (sameOrdinal ? 3 : 0)
      return {
        candidate,
        score: textScore + anchorScore,
        sameParagraph,
        sameOrdinal,
        strongText,
        anchoredSimilar,
        verySimilar,
        related,
        match: findSurface(candidate.text, surface)
      }
    })
    .filter((entry) => entry.related)

  if (scored.length === 0) {
    return {
      status: 'pending',
      reason: 'missing',
      message: '新版正文里找不到原来那一句，旧文与词形已保留，请手动确认新位置。',
      candidates: []
    }
  }

  const withSurface = scored.filter(
    (entry): entry is typeof entry & { match: SurfaceMatch } =>
      entry.match !== null && entry.match.mode !== 'similar'
  )

  if (withSurface.length === 0) {
    const nearest = scored
      .filter((entry) => entry.match !== null)
      .sort((left, right) => right.score - left.score)
      .slice(0, 3)
    const candidates: EntryRelinkCandidate[] = nearest.map((entry) =>
      sentenceCandidate(
        entry.candidate,
        entry.match!,
        '这一句最接近原来的出处，所选词可能已改正',
        snapshot.articleId
      )
    )
    if (candidates.length === 0) {
      const fallbackEntry = [...scored].sort((left, right) => {
        if (left.sameOrdinal !== right.sameOrdinal) return left.sameOrdinal ? -1 : 1
        return right.score - left.score
      })[0]
      if (fallbackEntry) {
        const text = fallbackEntry.candidate.text
        const oldSentenceStart = Math.max(0, snapshot.paragraphText.indexOf(snapshot.sentenceText))
        const offset = Math.max(0, snapshot.start - oldSentenceStart)
        const length = Math.max(1, snapshot.end - snapshot.start)
        const start = Math.min(offset, Math.max(0, text.length - 1))
        const end = Math.min(text.length, start + length)
        const fallbackMatch: SurfaceMatch = {
          start,
          end,
          mode: 'similar',
          occurrences: 1
        }
        candidates.push(
          sentenceCandidate(
            fallbackEntry.candidate,
            fallbackMatch,
            '原来的词已不在这一句里，请确认新位置',
            snapshot.articleId
          )
        )
      }
    }
    return {
      status: 'pending',
      reason: 'changed',
      message: scored.some((entry) => entry.sameOrdinal)
        ? '原来那一句还在，但所选词已经改变；旧词形与范围已保留，请手动确认新位置。'
        : '新版里找不到原来的表达，旧词形与范围已保留，请手动确认新位置。',
      candidates
    }
  }

  const bestScore = Math.max(...withSurface.map((entry) => entry.score))
  const best = withSurface.filter((entry) => entry.score === bestScore)
  const anchored =
    best.length > 1 ? best.filter((entry) => entry.sameParagraph) : best
  const winnerPool = anchored.length === 1 ? anchored : best

  if (winnerPool.length > 1) {
    return {
      status: 'pending',
      reason: 'ambiguous',
      message: '新版里有多处同样能对上的文字，无法唯一确定原来那一处，请手动确认新位置。',
      candidates: best.slice(0, 5).map((entry) =>
        sentenceCandidate(
          entry.candidate,
          entry.match,
          '多处同文，需人工确认',
          snapshot.articleId
        )
      )
    }
  }

  const winner = winnerPool[0]!
  if (winner.match.occurrences > 1) {
    return {
      status: 'pending',
      reason: 'ambiguous',
      message: `这一句里出现 ${winner.match.occurrences} 次同一个表达，无法确定原来选的是哪一处。`,
      candidates: [
        sentenceCandidate(
          winner.candidate,
          winner.match,
          '同一句里出现多次',
          snapshot.articleId
        )
      ]
    }
  }
  if (!winner.strongText && !winner.anchoredSimilar && !winner.verySimilar) {
    return {
      status: 'pending',
      reason: 'ambiguous',
      message: '新版里只有相近文字，不能仅凭拼写或序号自动重挂，请手动确认新位置。',
      candidates: [
        sentenceCandidate(
          winner.candidate,
          winner.match,
          '文字相近，需人工确认',
          snapshot.articleId
        )
      ]
    }
  }
  return {
    status: 'relocated',
    anchor: {
      paragraphId: winner.candidate.paragraphId,
      sentenceOrdinal: winner.candidate.sentenceOrdinal,
      start: winner.candidate.start + winner.match.start,
      end: winner.candidate.start + winner.match.end
    },
    surface: winner.candidate.text.slice(winner.match.start, winner.match.end),
    page: winner.candidate.page
  }
}

function paperCandidate(
  target: RevisedTarget,
  match: SurfaceMatch,
  note: string,
  paperId: string
): EntryRelinkCandidate {
  return {
    id: candidateId([
      'paper',
      target.targetKind,
      target.targetId,
      String(match.start),
      String(match.end)
    ]),
    label: target.label,
    text: target.text,
    start: match.start,
    end: match.end,
    page: target.page,
    note,
    articleId: null,
    paragraphId: null,
    sentenceOrdinal: null,
    paperId,
    unitId: target.unitId,
    targetKind: target.targetKind,
    targetId: target.targetId
  }
}

/** 同一内容角色的卷面目标才能互相替代：题干只找题干，选项只在选项里找。 */
export function planPaperRelocation(
  snapshot: PaperSourceSnapshot,
  revised: readonly RevisedTarget[]
): PaperRelocationOutcome {
  const sameKind = revised.filter((target) => target.targetKind === snapshot.targetKind)
  if (sameKind.length === 0) {
    return {
      status: 'pending',
      reason: 'missing',
      message: '新版卷面里已经没有这类文字，旧文与词形已保留，请手动确认新位置。',
      candidates: []
    }
  }

  const scored = sameKind.map((target) => {
    const sameTarget = target.targetId === snapshot.targetId
    const sameUnit = target.unitId === snapshot.unitId
    const textMatch = sameText(target.text, snapshot.text)
    const textScore =
      textMatch === 'exact' ? 4 : textMatch === 'normalized' ? 3 : textMatch === 'similar' ? 1 : 0
    const match = findSurface(target.text, snapshot.surface)
    return {
      target,
      sameTarget,
      sameUnit,
      match,
      related: sameTarget || textMatch !== 'different',
      score: textScore + (sameTarget ? 6 : 0) + (sameUnit ? 2 : 0)
    }
  })
  const related = scored.filter((entry) => entry.related)

  if (related.length === 0) {
    return {
      status: 'pending',
      reason: 'missing',
      message: '新版卷面里已经没有这类文字，旧文与词形已保留，请手动确认新位置。',
      candidates: []
    }
  }

  const withSurface = related.filter(
    (entry): entry is typeof entry & { match: SurfaceMatch } =>
      entry.match !== null && entry.match.mode !== 'similar'
  )

  if (withSurface.length === 0) {
    const nearest = [...related]
      .filter((entry) => entry.match !== null)
      .sort((left, right) => right.score - left.score)
      .slice(0, 3)
    const candidates = nearest.map((entry) =>
      paperCandidate(
        entry.target,
        entry.match!,
        '文字最接近原来的出处，所选词可能已改正',
        snapshot.paperId
      )
    )
    if (candidates.length === 0) {
      const fallback = [...related].sort((left, right) => {
        if (left.sameTarget !== right.sameTarget) return left.sameTarget ? -1 : 1
        return right.score - left.score
      })[0]
      if (fallback) {
        const text = fallback.target.text
        const length = Math.max(1, snapshot.end - snapshot.start)
        const start = Math.min(snapshot.start, Math.max(0, text.length - 1))
        const end = Math.min(text.length, start + length)
        candidates.push(
          paperCandidate(
            fallback.target,
            { start, end, mode: 'similar', occurrences: 1 },
            '原来的词已不在这一段里，请确认新位置',
            snapshot.paperId
          )
        )
      }
    }
    return {
      status: 'pending',
      reason: 'changed',
      message: '新版卷面里所选词已经改变，旧词形、范围与旧版出处已保留，请手动确认新位置。',
      candidates
    }
  }

  const bestScore = Math.max(...withSurface.map((entry) => entry.score))
  const best = withSurface.filter((entry) => entry.score === bestScore)
  const sameTargetWinner = best.filter((entry) => entry.sameTarget)
  const winnerPool = sameTargetWinner.length === 1 ? sameTargetWinner : best

  if (winnerPool.length === 1) {
    const winner = winnerPool[0]!
    if (winner.match.occurrences > 1) {
      return {
        status: 'pending',
        reason: 'ambiguous',
        message: `这一段卷面文字里出现 ${winner.match.occurrences} 次同一个表达，无法确定原来选的是哪一处。`,
        candidates: [
          paperCandidate(winner.target, winner.match, '同一处文字里出现多次', snapshot.paperId)
        ]
      }
    }
    return {
      status: 'relocated',
      anchor: {
        unitId: winner.target.unitId,
        targetKind: winner.target.targetKind,
        targetId: winner.target.targetId,
        start: winner.match.start,
        end: winner.match.end,
        text: winner.target.text,
        label: winner.target.label,
        page: winner.target.page
      },
      surface: winner.target.text.slice(winner.match.start, winner.match.end),
      page: winner.target.page
    }
  }

  return {
    status: 'pending',
    reason: 'ambiguous',
    message: '新版卷面里有多处同样能对上的文字，无法唯一确定原来那一处，请手动确认新位置。',
    candidates: best
      .slice(0, 5)
      .map((entry) =>
        paperCandidate(entry.target, entry.match!, '多处同文，需人工确认', snapshot.paperId)
      )
  }
}
