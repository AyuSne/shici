import { randomUUID } from 'node:crypto'
import type {
  PaperReviewItem,
  PaperReviewScope,
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitOption,
  PaperUnitQuestion,
  PaperUnitQuestionGroup
} from '../../shared/paper'
import type {
  PaperProofreadLogEntry,
  PaperReviewApplyResult,
  PaperReviewPreviewResult,
  PaperReviewProofreadContext,
  PaperUnitProofreadContext,
  ProofreadCandidate,
  ProofreadDiffEntry,
  ProofreadImpactReport,
  ProofreadParagraphDraft,
  ProofreadQuestionDraft,
  ProofreadUnitChoice,
  ProofreadValidationIssue
} from '../../shared/pdf-proofread'
import type {
  PdfExamPreview,
  PdfPageRegion,
  PdfPreviewAnomaly,
  PdfPreviewQuestion,
  PdfPreviewSection,
  PdfSourceIdentity
} from '../../shared/pdf-preview'
import type { AppDatabase } from '../db/database'
import {
  applyPaperUnitRevisions,
  emptyRevisionPlan,
  emptyUnitContent,
  paperRevisionHash,
  planPaperUnitRevisions,
  toProofreadRelocations,
  type RevisionParagraph,
  type RevisionPlan,
  type UnitRevision
} from './revision'
import { matchExcludedSectionHeading, matchQuarantinedInlineLeak } from './safety'

function containsAnswerLeak(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const heading = matchExcludedSectionHeading(line)
    if (heading) return heading.reason
    const inline = matchQuarantinedInlineLeak(line)
    if (inline) return inline.reason
  }
  return null
}

function validateQuestion(
  question: ProofreadQuestionDraft,
  unitKind: PaperUnitKind,
  units: readonly ProofreadUnitChoice[],
  issues: ProofreadValidationIssue[],
  existingNumbersByUnit?: ReadonlyMap<string, ReadonlyMap<number, string>>
): void {
  if (!Number.isInteger(question.number) || question.number <= 0) {
    issues.push({
      code: 'invalid-question-number',
      message: '题号必须为正整数。'
    })
  }

  const targetUnit = units.find((u) => u.unitId === question.targetUnitId)
  if (!targetUnit) {
    issues.push({
      code: 'invalid-target-unit',
      message: `未找到题目归属的目标单元（${question.targetUnitId}）。`
    })
  }
  const existingOwner = existingNumbersByUnit?.get(question.targetUnitId)?.get(question.number)
  if (existingOwner && existingOwner !== question.itemId) {
    issues.push({
      code: 'invalid-question-number',
      message: `目标单元「${targetUnit?.label ?? question.targetUnitId}」已存在第 ${question.number} 题，不能覆盖已有题目。`
    })
  }
  const effectiveKind = targetUnit?.unitKind ?? unitKind

  const stemLeak = containsAnswerLeak(question.stem)
  if (stemLeak) {
    issues.push({
      code: 'answer-leak',
      message: `第 ${question.number} 题题干包含疑似答案或解析内容：${stemLeak}`
    })
  }

  if (
    (effectiveKind === 'careful_reading' || effectiveKind === 'long_match') &&
    question.stem.trim() === ''
  ) {
    issues.push({
      code: 'empty-stem',
      message: `第 ${question.number} 题缺少题干内容。`
    })
  }

  const requiresFourOptions =
    effectiveKind === 'listening' || effectiveKind === 'careful_reading'
  if (requiresFourOptions && question.options.length < 4) {
    issues.push({
      code: 'missing-options',
      message: `第 ${question.number} 题目前只有 ${question.options.length} 个选项，须补足至少 4 个选项（A–D）后才能结束待核对。`
    })
  }

  const seenLetters = new Set<string>()
  for (const opt of question.options) {
    const letter = opt.letter.trim().toUpperCase()
    if (!/^[A-Z]$/.test(letter)) {
      issues.push({
        code: 'duplicate-option-letter',
        message: `第 ${question.number} 题存在无效选项标签「${opt.letter}」。`
      })
    } else if (seenLetters.has(letter)) {
      issues.push({
        code: 'duplicate-option-letter',
        message: `第 ${question.number} 题存在重复选项标签 ${letter}。`
      })
    } else {
      seenLetters.add(letter)
    }

    if (opt.text.trim() === '') {
      issues.push({
        code: 'empty-option-text',
        message: `第 ${question.number} 题选项 ${letter || '?'} 内容为空。`
      })
    }

    const optLeak = containsAnswerLeak(opt.text)
    if (optLeak) {
      issues.push({
        code: 'answer-leak',
        message: `第 ${question.number} 题选项 ${letter} 包含疑似答案或解析内容：${optLeak}`
      })
    }
  }
}

function validateParagraphs(
  paragraphs: readonly ProofreadParagraphDraft[],
  issues: ProofreadValidationIssue[]
): void {
  const nonEmpty = paragraphs.filter((p) => p.text.trim().length > 0)
  if (nonEmpty.length === 0) {
    issues.push({
      code: 'empty-passage',
      message: '正文至少需保留一个非空段落。'
    })
    return
  }
  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i]!
    if (para.text.trim() === '') {
      issues.push({
        code: 'empty-passage',
        message: `第 ${i + 1} 段内容为空，请补全或删除该空段。`
      })
      continue
    }
    const leak = containsAnswerLeak(para.text)
    if (leak) {
      issues.push({
        code: 'answer-leak',
        message: `第 ${i + 1} 段包含疑似答案或解析内容：${leak}`
      })
    }
  }
}

function validateWordBank(
  wordBank: readonly { letter: string; word: string }[],
  issues: ProofreadValidationIssue[]
): void {
  if (wordBank.length < 15) {
    issues.push({
      code: 'invalid-word-bank',
      message: `选词填空词库目前仅 ${wordBank.length} 词，需补足 15 词（A–O）后才能结束待核对。`
    })
  }
  const seen = new Set<string>()
  for (const item of wordBank) {
    const letter = item.letter.trim().toUpperCase()
    if (!/^[A-O]$/.test(letter) || seen.has(letter)) {
      issues.push({
        code: 'invalid-word-bank',
        message: `词库标签「${item.letter}」无效或重复（应为 A–O）。`
      })
    } else {
      seen.add(letter)
    }
    if (item.word.trim() === '') {
      issues.push({
        code: 'invalid-word-bank',
        message: `词库 ${letter || '?'} 项单词为空。`
      })
    }
    const leak = containsAnswerLeak(item.word)
    if (leak) {
      issues.push({
        code: 'answer-leak',
        message: `词库 ${letter} 项包含疑似答案内容：${leak}`
      })
    }
  }
}

/** 对校对候选执行结构再校验与答案泄露拦截；任何不通过项都必须继续保持待核对。 */
export function validateProofreadCandidate(
  candidate: ProofreadCandidate,
  units: readonly ProofreadUnitChoice[],
  existingNumbersByUnit?: ReadonlyMap<string, ReadonlyMap<number, string>>
): ProofreadValidationIssue[] {
  const issues: ProofreadValidationIssue[] = []

  if (candidate.kind === 'question') {
    validateQuestion(candidate.question, candidate.unitKind, units, issues, existingNumbersByUnit)
  } else if (candidate.kind === 'question-group') {
    if (candidate.questions.length === 0) {
      issues.push({
        code: 'empty-unit',
        message: '题组内至少需包含一道题。'
      })
    }
    const promptLeak = containsAnswerLeak(candidate.group.prompt)
    if (promptLeak) {
      issues.push({
        code: 'answer-leak',
        message: `题组说明包含疑似答案内容：${promptLeak}`
      })
    }
    for (const q of candidate.questions) {
      validateQuestion(q, candidate.unitKind, units, issues, existingNumbersByUnit)
    }
  } else if (candidate.kind === 'passage') {
    validateParagraphs(candidate.paragraphs, issues)
  } else if (candidate.kind === 'word-bank') {
    validateWordBank(candidate.wordBank, issues)
  } else if (candidate.kind === 'unit') {
    const hasReadingBody =
      candidate.unitKind === 'long_match' || candidate.unitKind === 'careful_reading'
    if (hasReadingBody || candidate.paragraphs.length > 0) {
      validateParagraphs(candidate.paragraphs, issues)
    }
    if (candidate.unitKind === 'banked_cloze' && candidate.wordBank.length > 0) {
      validateWordBank(candidate.wordBank, issues)
    }
    if (candidate.unitKind === 'translation' && !(candidate.chinesePassage?.trim() || candidate.directions?.trim())) {
      issues.push({ code: 'empty-unit', message: '翻译单元缺少中文原题或说明。' })
    }
    if (
      candidate.unitKind === 'writing' &&
      !(candidate.directions?.trim() || candidate.givenSentence?.trim() || candidate.paragraphs.length > 0)
    ) {
      issues.push({ code: 'empty-unit', message: '写作单元缺少题面要求。' })
    }
    for (const text of [
      candidate.directions,
      candidate.omissionNotice,
      candidate.givenSentence,
      candidate.chinesePassage,
      candidate.passageTitle
    ]) {
      if (!text) continue
      const leak = containsAnswerLeak(text)
      if (leak) {
        issues.push({ code: 'answer-leak', message: `单元文本包含疑似答案或解析内容：${leak}` })
      }
    }
    for (const q of candidate.questions) {
      validateQuestion(q, candidate.unitKind, units, issues, existingNumbersByUnit)
    }
  }

  return issues
}

function summarizeQuestion(q: ProofreadQuestionDraft): string {
  const opts = q.options.map((o) => `${o.letter}. ${o.text}`).join(' | ')
  return `Q${q.number}${q.stem ? ` ${q.stem}` : ''}${opts ? ` [${opts}]` : ''}`
}

function diffQuestions(
  before: ProofreadQuestionDraft | undefined,
  after: ProofreadQuestionDraft,
  units: readonly ProofreadUnitChoice[],
  diffs: ProofreadDiffEntry[]
): void {
  if (!before) {
    diffs.push({
      kind: 'added',
      label: `补回第 ${after.number} 题`,
      after: summarizeQuestion(after)
    })
    return
  }
  if (before.targetUnitId !== after.targetUnitId) {
    const fromLabel = units.find((u) => u.unitId === before.targetUnitId)?.label ?? before.targetUnitId
    const toLabel = units.find((u) => u.unitId === after.targetUnitId)?.label ?? after.targetUnitId
    diffs.push({
      kind: 'moved',
      label: `第 ${after.number} 题调整归属`,
      before: fromLabel,
      after: toLabel
    })
  }
  if (before.number !== after.number) {
    diffs.push({
      kind: 'changed',
      label: '题号修正',
      before: `第 ${before.number} 题`,
      after: `第 ${after.number} 题`
    })
  }
  if (before.stem !== after.stem) {
    diffs.push({
      kind: 'changed',
      label: `第 ${after.number} 题题干`,
      before: before.stem || '（空）',
      after: after.stem || '（空）'
    })
  }
  const beforeOrder = before.options.map((o) => `${o.letter}:${o.text}`).join('\n')
  const afterOrder = after.options.map((o) => `${o.letter}:${o.text}`).join('\n')
  if (beforeOrder !== afterOrder) {
    diffs.push({
      kind: before.options.length < after.options.length ? 'added' : 'changed',
      label: `第 ${after.number} 题选项（${before.options.length} → ${after.options.length} 项）`,
      before: before.options.map((o) => `${o.letter}. ${o.text}`).join(' / '),
      after: after.options.map((o) => `${o.letter}. ${o.text}`).join(' / ')
    })
  }
}

function diffParagraphs(
  before: readonly ProofreadParagraphDraft[],
  after: readonly ProofreadParagraphDraft[],
  diffs: ProofreadDiffEntry[]
): void {
  const maxLen = Math.max(before.length, after.length)
  if (before.length !== after.length) {
    diffs.push({
      kind: after.length > before.length ? 'added' : 'removed',
      label: `段落结构调整（${before.length} 段 → ${after.length} 段）`,
      before: `${before.length} 段`,
      after: `${after.length} 段`
    })
  }
  for (let i = 0; i < maxLen; i++) {
    const b = before[i]
    const a = after[i]
    if (!b && a) {
      diffs.push({
        kind: 'added',
        label: `新增第 ${i + 1} 段${a.letter ? `（${a.letter}）` : ''}`,
        after: a.text
      })
    } else if (b && !a) {
      diffs.push({
        kind: 'removed',
        label: `移除第 ${i + 1} 段${b.letter ? `（${b.letter}）` : ''}`,
        before: b.text
      })
    } else if (b && a && (b.text !== a.text || b.letter !== a.letter)) {
      diffs.push({
        kind: 'changed',
        label: `修正第 ${i + 1} 段${a.letter ? `（${a.letter}）` : ''}`,
        before: b.text,
        after: a.text
      })
    }
  }
}

export function computeProofreadDiff(
  original: ProofreadCandidate,
  revised: ProofreadCandidate,
  units: readonly ProofreadUnitChoice[]
): ProofreadDiffEntry[] {
  const diffs: ProofreadDiffEntry[] = []

  if (original.kind === 'question' && revised.kind === 'question') {
    diffQuestions(original.question, revised.question, units, diffs)
  } else if (original.kind === 'question-group' && revised.kind === 'question-group') {
    if (original.group.prompt !== revised.group.prompt) {
      diffs.push({
        kind: 'changed',
        label: '题组说明',
        before: original.group.prompt,
        after: revised.group.prompt
      })
    }
    const origMap = new Map(original.questions.map((q) => [q.itemId, q]))
    for (const q of revised.questions) {
      diffQuestions(origMap.get(q.itemId), q, units, diffs)
    }
  } else if (original.kind === 'passage' && revised.kind === 'passage') {
    diffParagraphs(original.paragraphs, revised.paragraphs, diffs)
  } else if (original.kind === 'word-bank' && revised.kind === 'word-bank') {
    const beforeText = original.wordBank.map((w) => `${w.letter}:${w.word}`).join(', ')
    const afterText = revised.wordBank.map((w) => `${w.letter}:${w.word}`).join(', ')
    if (beforeText !== afterText) {
      diffs.push({
        kind: 'changed',
        label: `选词填空词库（${original.wordBank.length} → ${revised.wordBank.length} 词）`,
        before: beforeText,
        after: afterText
      })
    }
  } else if (original.kind === 'unit' && revised.kind === 'unit') {
    if ((original.directions ?? '') !== (revised.directions ?? '')) {
      diffs.push({
        kind: 'changed',
        label: '考试说明',
        before: original.directions ?? '（空）',
        after: revised.directions ?? '（空）'
      })
    }
    if ((original.givenSentence ?? '') !== (revised.givenSentence ?? '')) {
      diffs.push({
        kind: 'changed',
        label: '给定首句',
        before: original.givenSentence ?? '（空）',
        after: revised.givenSentence ?? '（空）'
      })
    }
    if ((original.chinesePassage ?? '') !== (revised.chinesePassage ?? '')) {
      diffs.push({
        kind: 'changed',
        label: '翻译题文',
        before: original.chinesePassage ?? '（空）',
        after: revised.chinesePassage ?? '（空）'
      })
    }
    diffParagraphs(original.paragraphs, revised.paragraphs, diffs)
    const origQ = new Map(original.questions.map((q) => [q.itemId, q]))
    for (const q of revised.questions) {
      diffQuestions(origQ.get(q.itemId), q, units, diffs)
    }
  }

  return diffs
}

function previewUnitsFromExam(preview: PdfExamPreview): ProofreadUnitChoice[] {
  return preview.sections.map((sec) => ({
    unitId: sec.id,
    unitKind: sec.kind,
    label: sec.title,
    groups: (sec.questionGroups ?? []).map((g) => ({
      groupId: g.id,
      prompt: g.prompt,
      questionNumbers: [...g.questionNumbers]
    }))
  }))
}

function candidateFromPreviewSection(
  section: PdfPreviewSection,
  candidate: ProofreadCandidate
): ProofreadCandidate {
  if (candidate.kind === 'question') {
    const existing = section.questions.find(
      (q) =>
        (q.itemId && q.itemId === candidate.question.itemId) ||
        q.number === candidate.question.number
    )
    if (!existing) {
      return {
        kind: 'question',
        unitId: section.id,
        unitKind: section.kind,
        question: {
          ...candidate.question,
          stem: '',
          options: []
        }
      }
    }
    const group = (section.questionGroups ?? []).find((g) =>
      g.questionNumbers.includes(existing.number)
    )
    return {
      kind: 'question',
      unitId: section.id,
      unitKind: section.kind,
      question: {
        itemId: existing.itemId ?? `${section.id}:q-${existing.number}`,
        number: existing.number,
        stem: existing.stem,
        layout: existing.layout,
        targetUnitId: section.id,
        targetGroupId: group?.id ?? null,
        region: existing.region,
        options: existing.options.map((o, idx) => ({
          optionId: o.optionId ?? `${section.id}:q-${existing.number}:opt-${idx}`,
          letter: o.letter,
          text: o.text,
          region: o.region
        }))
      }
    }
  }

  if (candidate.kind === 'passage') {
    return {
      kind: 'passage',
      unitId: section.id,
      unitKind: section.kind,
      articleId: null,
      paragraphs: section.paragraphs.map((p) => ({
        id: p.id,
        letter: p.letter,
        text: p.text,
        region: p.region
      }))
    }
  }

  if (candidate.kind === 'word-bank') {
    return {
      kind: 'word-bank',
      unitId: section.id,
      unitKind: section.kind,
      wordBank: section.wordBank.map((w, idx) => ({
        itemId: `${section.id}:wb-${idx}`,
        letter: w.letter,
        word: w.word,
        column: w.column,
        region: w.region
      }))
    }
  }

  return candidate
}

function questionMentionedInAnomaly(anomaly: PdfPreviewAnomaly, questionNumber: number): boolean {
  const re = new RegExp(`第\\s*${questionNumber}\\s*题|\\bQ?${questionNumber}\\b`, 'i')
  return re.test(anomaly.message) || re.test(anomaly.excerpt)
}

function recomputePreviewSummary(preview: PdfExamPreview): PdfExamPreview {
  const sections = preview.sections.map((sec) => {
    if (sec.status === 'omitted') return sec
    const secAnomalies = preview.anomalies.filter((a) => a.sectionId === sec.id)
    const hasBadQuestion = sec.questions.some((q) => q.status === 'needs-review')
    const status: PdfPreviewSection['status'] =
      secAnomalies.length > 0 || hasBadQuestion ? 'needs-review' : 'reliable'
    const itemCount =
      sec.questions.length > 0
        ? sec.questions.length
        : sec.wordBank.length > 0
          ? sec.wordBank.length
          : sec.paragraphs.length
    const itemCountLabel =
      sec.questions.length > 0
        ? `${sec.questions.length} 题`
        : sec.wordBank.length > 0
          ? `${sec.wordBank.length} 词`
          : sec.itemCountLabel
    return { ...sec, status, itemCount, itemCountLabel }
  })

  const reliableSections = sections.filter((s) => s.status === 'reliable').length
  const omittedSections = sections.filter((s) => s.status === 'omitted').length
  const needsReviewSections = sections.filter((s) => s.status === 'needs-review').length
  const excludedCount = preview.excludedBlocks.filter((b) => b.disposition === 'excluded').length
  const quarantinedCount = preview.excludedBlocks.filter((b) => b.disposition === 'quarantined').length
  const questionCount = sections.reduce((sum, s) => sum + s.questions.length, 0)
  const hasAnomalies = preview.anomalies.length > 0 || needsReviewSections > 0
  const statusBanner = hasAnomalies
    ? `检测到 ${preview.anomalies.length} 项待核对异常，请核对原页后再确认。`
    : '已检查项目未发现明显异常（请按需展开核对细节）。'

  return {
    ...preview,
    sections,
    hasAnomalies,
    statusBanner,
    counts: {
      reliableSections,
      omittedSections,
      needsReviewSections,
      anomalyCount: preview.anomalies.length,
      excludedCount,
      quarantinedCount,
      questionCount
    }
  }
}

function previewQuestionNumbersByUnit(
  preview: PdfExamPreview
): Map<string, Map<number, string>> {
  const map = new Map<string, Map<number, string>>()
  for (const sec of preview.sections) {
    const qMap = new Map<number, string>()
    for (const q of sec.questions) {
      qMap.set(q.number, q.itemId ?? `${sec.id}:q-${q.number}`)
    }
    map.set(sec.id, qMap)
  }
  return map
}

/** 确认导入前：对安全预览中的校对改动做结构再校验与差异预览。 */
export function previewPreviewProofread(
  preview: PdfExamPreview,
  sectionId: string,
  candidate: ProofreadCandidate
): ProofreadImpactReport {
  const units = previewUnitsFromExam(preview)
  const section = preview.sections.find((s) => s.id === sectionId)
  const issues = validateProofreadCandidate(
    candidate,
    units,
    previewQuestionNumbersByUnit(preview)
  )
  const original = section ? candidateFromPreviewSection(section, candidate) : candidate
  const diffs = computeProofreadDiff(original, candidate, units)
  const targetUnitId =
    candidate.kind === 'question' ? candidate.question.targetUnitId : candidate.unitId
  const targetUnitLabel =
    units.find((u) => u.unitId === targetUnitId)?.label ?? section?.title ?? targetUnitId

  return {
    valid: issues.length === 0,
    validationIssues: issues,
    diffs,
    affectedSentenceCount: 0,
    affectedPaperCount: 0,
    affectedEntries: [],
    requiresSafeRevision: false,
    safeRevisionReason: null,
    revisionHash: null,
    relocations: [],
    relocatedCount: 0,
    pendingCount: 0,
    targetUnitId,
    targetUnitLabel,
    canApply: issues.length === 0
  }
}

/** 确认导入前：把通过结构校验的校对结果写回内存预览对象，不触碰原 PDF，也不放行已排除答案。 */
export function applyPreviewProofread(
  preview: PdfExamPreview,
  sectionId: string,
  candidate: ProofreadCandidate
):
  | { status: 'applied'; preview: PdfExamPreview; impact: ProofreadImpactReport }
  | { status: 'blocked'; message: string; impact: ProofreadImpactReport } {
  const impact = previewPreviewProofread(preview, sectionId, candidate)
  if (!impact.canApply) {
    return {
      status: 'blocked',
      message: impact.validationIssues[0]?.message ?? '结构再校验未通过，继续保持待核对。',
      impact
    }
  }

  let sections = preview.sections.map((s) => ({
    ...s,
    paragraphs: [...s.paragraphs],
    wordBank: [...s.wordBank],
    questionGroups: (s.questionGroups ?? []).map((g) => ({
      ...g,
      questionNumbers: [...g.questionNumbers]
    })),
    questions: [...s.questions]
  }))
  let anomalies = [...preview.anomalies]

  if (candidate.kind === 'question') {
    const q = candidate.question
    const nextQuestion: PdfPreviewQuestion = {
      itemId: q.itemId,
      number: q.number,
      stem: q.stem.trim(),
      layout: q.layout,
      status: 'reliable',
      region: q.region,
      options: q.options.map((o) => ({
        optionId: o.optionId,
        letter: o.letter.trim().toUpperCase(),
        text: o.text.trim(),
        region: o.region
      }))
    }

    // 先从原章节与目标章节移除旧记录，确保移动或补回后只出现一次
    sections = sections.map((sec) => {
      if (sec.id !== sectionId && sec.id !== q.targetUnitId) return sec
      const filteredQuestions = sec.questions.filter(
        (item) => item.itemId !== q.itemId && item.number !== q.number
      )
      const filteredGroups = (sec.questionGroups ?? []).map((g) => ({
        ...g,
        questionNumbers: g.questionNumbers.filter((n) => n !== q.number)
      }))
      if (sec.id !== q.targetUnitId) {
        return { ...sec, questions: filteredQuestions, questionGroups: filteredGroups }
      }
      const mergedQuestions = [...filteredQuestions, nextQuestion].sort((a, b) => a.number - b.number)
      const mergedGroups = filteredGroups.map((g) =>
        q.targetGroupId && g.id === q.targetGroupId
          ? {
              ...g,
              questionNumbers: [...new Set([...g.questionNumbers, q.number])].sort((a, b) => a - b)
            }
          : g
      )
      return { ...sec, questions: mergedQuestions, questionGroups: mergedGroups }
    })

    anomalies = anomalies.filter(
      (a) =>
        !(
          (a.sectionId === sectionId || a.sectionId === q.targetUnitId) &&
          (a.kind === 'missing-option' || a.kind === 'missing-question' || a.kind === 'suspected-answer-leak') &&
          questionMentionedInAnomaly(a, q.number)
        )
    )
  } else if (candidate.kind === 'passage') {
    sections = sections.map((sec) => {
      if (sec.id !== sectionId) return sec
      return {
        ...sec,
        paragraphs: candidate.paragraphs.map((p, idx) => ({
          id: p.id || `p${idx + 1}`,
          letter: p.letter ? p.letter.trim().toUpperCase() : null,
          text: p.text.trim(),
          annotations: sec.paragraphs.find((old) => old.id === p.id)?.annotations ?? [],
          region: p.region,
          crossPageJoins: []
        }))
      }
    })
    anomalies = anomalies.filter(
      (a) => !(a.sectionId === sectionId && a.kind === 'cross-page-hyphen')
    )
  } else if (candidate.kind === 'word-bank') {
    sections = sections.map((sec) => {
      if (sec.id !== sectionId) return sec
      return {
        ...sec,
        wordBank: candidate.wordBank.map((w) => ({
          letter: w.letter.trim().toUpperCase(),
          word: w.word.trim(),
          column: w.column,
          region: w.region
        }))
      }
    })
    anomalies = anomalies.filter(
      (a) => !(a.sectionId === sectionId && a.kind === 'incomplete-word-bank')
    )
  } else if (candidate.kind === 'unit') {
    sections = sections.map((sec) => {
      if (sec.id !== sectionId) return sec
      return {
        ...sec,
        directions: candidate.directions,
        omissionNotice: candidate.omissionNotice,
        givenSentence: candidate.givenSentence,
        chinesePassage: candidate.chinesePassage,
        passageTitle: candidate.passageTitle,
        paragraphs: candidate.paragraphs.map((p, idx) => ({
          id: p.id || `p${idx + 1}`,
          letter: p.letter ? p.letter.trim().toUpperCase() : null,
          text: p.text.trim(),
          annotations: sec.paragraphs.find((old) => old.id === p.id)?.annotations ?? [],
          region: p.region,
          crossPageJoins: []
        })),
        wordBank: candidate.wordBank.map((w) => ({
          letter: w.letter.trim().toUpperCase(),
          word: w.word.trim(),
          column: w.column,
          region: w.region
        })),
        questions: candidate.questions
          .map((q) => ({
            itemId: q.itemId,
            number: q.number,
            stem: q.stem.trim(),
            layout: q.layout,
            status: 'reliable' as const,
            region: q.region,
            options: q.options.map((o) => ({
              optionId: o.optionId,
              letter: o.letter.trim().toUpperCase(),
              text: o.text.trim(),
              region: o.region
            }))
          }))
          .sort((a, b) => a.number - b.number)
      }
    })
    anomalies = anomalies.filter((a) => a.sectionId !== sectionId)
  }

  const nextPreview = recomputePreviewSummary({
    ...preview,
    sections,
    anomalies
  })
  return { status: 'applied', preview: nextPreview, impact }
}

type PersistedReviewRow = {
  id: string
  paper_id: string
  unit_id: string | null
  unit_label: string
  kind: string
  severity: 'review' | 'quarantine'
  scope: PaperReviewScope
  item_ref: string | null
  reason: string
  excerpt: string
  region_json: string
  source_pdf: string
  source_sha256: string
  source_path: string | null
  candidate_json: string | null
  created_at: string
}

type PersistedUnitRow = {
  id: string
  paper_id: string
  unit_kind: PaperUnitKind
  part_label: string | null
  label: string
  status: string
  ordinal: number
  article_id: string | null
  page_start: number | null
  page_end: number | null
  region_json: string | null
  content_json: string | null
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function loadPaperUnitChoices(database: AppDatabase, paperId: string): ProofreadUnitChoice[] {
  const rows = database
    .prepare(
      `SELECT id, unit_kind, label, content_json
         FROM paper_unit
        WHERE paper_id = ?
        ORDER BY ordinal ASC, id ASC`
    )
    .all(paperId) as Array<{
    id: string
    unit_kind: PaperUnitKind
    label: string
    content_json: string | null
  }>

  return rows.map((row) => {
    const content = parseJsonSafe<PaperUnitContent>(row.content_json, emptyUnitContent())
    return {
      unitId: row.id,
      unitKind: row.unit_kind,
      label: row.label,
      groups: (content.questionGroups ?? []).map((g) => ({
        groupId: g.groupId,
        prompt: g.prompt,
        questionNumbers: [...g.questionNumbers]
      }))
    }
  })
}

function buildFallbackCandidateForReview(
  database: AppDatabase,
  row: PersistedReviewRow,
  unit: PersistedUnitRow | undefined
): ProofreadCandidate {
  const region = parseJsonSafe<PdfPageRegion>(row.region_json, {
    page: 1,
    x: 0.08,
    y: 0.1,
    width: 0.84,
    height: 0.15
  })
  const unitId = row.unit_id ?? unit?.id ?? `${row.paper_id}-unit`
  const unitKind: PaperUnitKind = unit?.unit_kind ?? 'careful_reading'

  if (row.scope === 'passage' && unit?.article_id) {
    const paras = database
      .prepare(
        `SELECT id, text, page_start
           FROM paragraph
          WHERE article_id = ?
          ORDER BY ordinal ASC`
      )
      .all(unit.article_id) as Array<{ id: string; text: string; page_start: number | null }>
    return {
      kind: 'passage',
      unitId,
      unitKind,
      articleId: unit.article_id,
      paragraphs: paras.map((p) => ({
        id: p.id,
        letter: unitKind === 'long_match' && /^[A-Z]$/.test(p.id) ? p.id : null,
        text: p.text,
        region: { ...region, page: p.page_start ?? region.page }
      }))
    }
  }

  if (row.kind === 'incomplete-word-bank') {
    const content = parseJsonSafe<PaperUnitContent>(unit?.content_json ?? null, emptyUnitContent())
    return {
      kind: 'word-bank',
      unitId,
      unitKind: 'banked_cloze',
      wordBank: content.wordBank.map((w) => ({
        itemId: w.itemId,
        letter: w.letter,
        word: w.word,
        column: w.column,
        region: w.region
      }))
    }
  }

  const numMatch = (row.item_ref ?? row.reason).match(/\d+/)
  const qNum = numMatch ? Number(numMatch[0]) : 1
  return {
    kind: 'question',
    unitId,
    unitKind,
    question: {
      itemId: `${unitId}:q-${qNum}`,
      number: qNum,
      stem: row.excerpt,
      layout: 'single-column',
      targetUnitId: unitId,
      targetGroupId: null,
      region,
      options: []
    }
  }
}

export function loadPaperProofreadLogs(
  database: AppDatabase,
  paperId: string
): PaperProofreadLogEntry[] {
  const rows = database
    .prepare(
      `SELECT id, paper_id, unit_id, review_item_id, scope, target_ref, summary, created_at
         FROM paper_proofread_log
        WHERE paper_id = ?
        ORDER BY created_at DESC, id DESC`
    )
    .all(paperId) as Array<{
    id: string
    paper_id: string
    unit_id: string | null
    review_item_id: string | null
    scope: PaperReviewScope
    target_ref: string
    summary: string
    created_at: string
  }>

  return rows.map((r) => ({
    id: r.id,
    paperId: r.paper_id,
    unitId: r.unit_id,
    reviewItemId: r.review_item_id,
    scope: r.scope,
    targetRef: r.target_ref,
    summary: r.summary,
    createdAt: r.created_at
  }))
}

/** 导入后 / 重启后加载单条待核对项的完整校对上下文。 */
export function loadPaperReviewProofreadContext(
  database: AppDatabase,
  paperId: string,
  reviewItemId: string
): PaperReviewProofreadContext | null {
  const paper = database
    .prepare('SELECT id, title, source_pdf, source_sha256, source_path, page_count FROM exam_paper WHERE id = ?')
    .get(paperId) as
    | {
        id: string
        title: string
        source_pdf: string
        source_sha256: string
        source_path: string | null
        page_count: number | null
      }
    | undefined
  if (!paper) return null

  const row = database
    .prepare('SELECT * FROM paper_review_item WHERE id = ? AND paper_id = ?')
    .get(reviewItemId, paperId) as PersistedReviewRow | undefined
  if (!row) return null

  const unit = row.unit_id
    ? (database
        .prepare('SELECT * FROM paper_unit WHERE id = ? AND paper_id = ?')
        .get(row.unit_id, paperId) as PersistedUnitRow | undefined)
    : undefined

  const region = parseJsonSafe<PdfPageRegion>(row.region_json, {
    page: 1,
    x: 0.08,
    y: 0.1,
    width: 0.84,
    height: 0.15
  })

  const reviewItem: PaperReviewItem = {
    id: row.id,
    paperId: row.paper_id,
    unitId: row.unit_id,
    unitLabel: row.unit_label,
    kind: row.kind as PaperReviewItem['kind'],
    severity: row.severity,
    scope: row.scope,
    itemRef: row.item_ref,
    reason: row.reason,
    excerpt: row.excerpt,
    region,
    sourcePdf: row.source_pdf,
    sourceSha256: row.source_sha256,
    sourcePath: row.source_path,
    createdAt: row.created_at
  }

  const candidate = row.candidate_json
    ? parseJsonSafe<ProofreadCandidate>(row.candidate_json, buildFallbackCandidateForReview(database, row, unit))
    : buildFallbackCandidateForReview(database, row, unit)

  const filePath = row.source_path || paper.source_path
  const source: PdfSourceIdentity | null = filePath
    ? {
        sha256: row.source_sha256 || paper.source_sha256,
        fileName: row.source_pdf || paper.source_pdf,
        filePath,
        fileSize: 0,
        mtimeMs: 0,
        pageCount: paper.page_count ?? region.page,
        compatibility: 'compatible',
        verifiedSampleKey: null
      }
    : null

  return {
    paperId: paper.id,
    paperTitle: paper.title,
    reviewItem,
    source,
    candidate,
    units: loadPaperUnitChoices(database, paperId),
    logs: loadPaperProofreadLogs(database, paperId)
  }
}

function questionDraftOf(
  content: PaperUnitContent,
  unitId: string,
  question: PaperUnitQuestion
): ProofreadQuestionDraft {
  const group = (content.questionGroups ?? []).find((candidate) =>
    candidate.questionNumbers.includes(question.number)
  )
  return {
    itemId: question.itemId,
    number: question.number,
    stem: question.stem,
    layout: question.layout,
    targetUnitId: unitId,
    targetGroupId: group?.groupId ?? null,
    region: question.region,
    options: question.options.map((option) => ({
      optionId: option.optionId,
      letter: option.letter,
      text: option.text,
      region: option.region
    }))
  }
}

/** 主动校对任意单元时的当前正式内容；不依赖待核对项。 */
export function loadPaperUnitProofreadContext(
  database: AppDatabase,
  paperId: string,
  unitId: string
): PaperUnitProofreadContext | null {
  const paper = database
    .prepare(
      `SELECT id, title, source_pdf, source_sha256, source_path, page_count, source_version
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as
    | {
        id: string
        title: string
        source_pdf: string
        source_sha256: string
        source_path: string | null
        page_count: number | null
        source_version: number | null
      }
    | undefined
  if (!paper) return null

  const row = database
    .prepare('SELECT * FROM paper_unit WHERE id = ? AND paper_id = ?')
    .get(unitId, paperId) as PersistedUnitRow | undefined
  if (!row) return null
  const content = parseJsonSafe<PaperUnitContent>(row.content_json, emptyUnitContent())
  const isReading = row.unit_kind === 'long_match' || row.unit_kind === 'careful_reading'

  const articleParagraphs =
    isReading && row.article_id
      ? (database
          .prepare(
            `SELECT id, text, page_start FROM paragraph
              WHERE article_id = ? ORDER BY ordinal ASC`
          )
          .all(row.article_id) as Array<{
          id: string
          text: string
          page_start: number | null
        }>)
      : []
  const paragraphs = isReading
    ? articleParagraphs.map((paragraph) => ({
        id: paragraph.id,
        letter:
          row.unit_kind === 'long_match' && /^[A-Z]$/.test(paragraph.id) ? paragraph.id : null,
        text: paragraph.text,
        region: {
          page: paragraph.page_start ?? 1,
          x: 0.08,
          y: 0.15,
          width: 0.84,
          height: 0.15
        }
      }))
    : content.paragraphs.map((paragraph) => ({
        id: paragraph.id,
        letter: paragraph.letter,
        text: paragraph.text,
        region: paragraph.region
      }))
  // 主动校对一律按「整个单元」读出：正文、题面与题目归属可以在同一次修改里一起核对。
  const candidate: ProofreadCandidate = {
    kind: 'unit',
    unitId,
    unitKind: row.unit_kind,
    articleId: row.article_id,
    directions: content.directions,
    omissionNotice: content.omissionNotice,
    givenSentence: content.givenSentence,
    chinesePassage: content.chinesePassage,
    passageTitle: content.passageTitle,
    paragraphs,
    wordBank: content.wordBank.map((item) => ({
      itemId: item.itemId,
      letter: item.letter,
      word: item.word,
      column: item.column,
      region: item.region
    })),
    questions: content.questions.map((question) => questionDraftOf(content, unitId, question))
  }

  const filePath = paper.source_path ?? ''
  const source: PdfSourceIdentity | null = filePath
    ? {
        sha256: paper.source_sha256,
        fileName: paper.source_pdf,
        filePath,
        fileSize: 0,
        mtimeMs: 0,
        pageCount: paper.page_count ?? row.page_start ?? 1,
        compatibility: 'compatible',
        verifiedSampleKey: null
      }
    : null

  return {
    paperId,
    paperTitle: paper.title,
    unit: {
      unitId,
      unitKind: row.unit_kind,
      label: row.label,
      partLabel: row.part_label ?? row.label,
      ordinal: row.ordinal,
      status: row.status ?? 'reliable',
      pageStart: row.page_start
    },
    source,
    candidate,
    units: loadPaperUnitChoices(database, paperId),
    revisionHash: paperRevisionHash(database, paperId),
    sourceVersion: paper.source_version
  }
}

function toRevisionParagraphs(
  paragraphs: readonly ProofreadParagraphDraft[]
): RevisionParagraph[] {
  return paragraphs.map((paragraph) => ({
    id: paragraph.id,
    letter: paragraph.letter,
    text: paragraph.text,
    page: paragraph.region.page
  }))
}

/**
 * 把一份校对候选翻译成「哪些单元要写什么内容、哪些阅读正文要重写」。
 * 预览影响与真正提交共用这一份，避免两处各算一套。
 */
function buildUnitRevisions(
  database: AppDatabase,
  paperId: string,
  candidate: ProofreadCandidate,
  options: { markManualOverride: boolean }
): { revisions: UnitRevision[]; primaryUnitId: string } | null {
  const rows = new Map<string, PersistedUnitRow>()
  const contents = new Map<string, PaperUnitContent>()
  const articles = new Map<string, RevisionParagraph[]>()

  const load = (
    unitId: string
  ): { row: PersistedUnitRow; content: PaperUnitContent } | null => {
    const stored = rows.get(unitId)
    if (stored) {
      return {
        row: stored,
        content: contents.get(unitId) ?? parseJsonSafe<PaperUnitContent>(stored.content_json, emptyUnitContent())
      }
    }
    const row = database
      .prepare('SELECT * FROM paper_unit WHERE id = ? AND paper_id = ?')
      .get(unitId, paperId) as PersistedUnitRow | undefined
    if (!row) return null
    rows.set(unitId, row)
    return {
      row,
      content: parseJsonSafe<PaperUnitContent>(row.content_json, emptyUnitContent())
    }
  }

  let primaryUnitId = ''

  if (candidate.kind === 'question') {
    const question = candidate.question
    const target = load(question.targetUnitId)
    if (!target) return null
    primaryUnitId = question.targetUnitId
    contents.set(question.targetUnitId, upsertQuestionInContent(target.content, question))
    if (candidate.unitId !== question.targetUnitId) {
      const old = load(candidate.unitId)
      if (old) {
        contents.set(
          candidate.unitId,
          removeQuestionFromContent(old.content, question.itemId, question.number)
        )
      }
    }
  } else if (candidate.kind === 'question-group') {
    const base = load(candidate.unitId)
    if (!base) return null
    primaryUnitId = candidate.unitId
    let content: PaperUnitContent = {
      ...base.content,
      questionGroups: [...(base.content.questionGroups ?? [])]
    }
    if (!content.questionGroups.some((group) => group.groupId === candidate.group.groupId)) {
      content.questionGroups.push({
        groupId: candidate.group.groupId,
        prompt: candidate.group.prompt.trim(),
        questionItemIds: [],
        questionNumbers: [],
        region: candidate.group.region
      })
    } else {
      content.questionGroups = content.questionGroups.map((group) =>
        group.groupId === candidate.group.groupId
          ? { ...group, prompt: candidate.group.prompt.trim() }
          : group
      )
    }
    for (const question of candidate.questions) {
      if (question.targetUnitId === candidate.unitId) {
        content = upsertQuestionInContent(content, question)
        continue
      }
      const other = load(question.targetUnitId)
      if (!other) return null
      contents.set(
        question.targetUnitId,
        upsertQuestionInContent(other.content, question)
      )
    }
    contents.set(candidate.unitId, content)
  } else if (candidate.kind === 'passage') {
    const base = load(candidate.unitId)
    if (!base) return null
    primaryUnitId = candidate.unitId
    const isReading =
      base.row.unit_kind === 'long_match' || base.row.unit_kind === 'careful_reading'
    if (isReading) {
      articles.set(candidate.unitId, toRevisionParagraphs(candidate.paragraphs))
      contents.set(candidate.unitId, base.content)
    } else {
      contents.set(candidate.unitId, {
        ...base.content,
        paragraphs: candidate.paragraphs.map((paragraph, index) => ({
          id: paragraph.id || `p${index + 1}`,
          letter: paragraph.letter ? paragraph.letter.trim().toUpperCase() : null,
          text: paragraph.text.trim(),
          region: paragraph.region
        }))
      })
    }
  } else if (candidate.kind === 'word-bank') {
    const base = load(candidate.unitId)
    if (!base) return null
    primaryUnitId = candidate.unitId
    contents.set(candidate.unitId, {
      ...base.content,
      wordBank: candidate.wordBank.map((item) => ({
        itemId: item.itemId,
        letter: item.letter.trim().toUpperCase(),
        word: item.word.trim(),
        column: item.column,
        region: item.region
      }))
    })
  } else {
    const base = load(candidate.unitId)
    if (!base) return null
    primaryUnitId = candidate.unitId
    const isReading =
      base.row.unit_kind === 'long_match' || base.row.unit_kind === 'careful_reading'
    let content: PaperUnitContent = {
      ...base.content,
      directions: candidate.directions,
      omissionNotice: candidate.omissionNotice,
      givenSentence: candidate.givenSentence,
      chinesePassage: candidate.chinesePassage,
      passageTitle: candidate.passageTitle,
      wordBank: candidate.wordBank.map((item) => ({
        itemId: item.itemId,
        letter: item.letter.trim().toUpperCase(),
        word: item.word.trim(),
        column: item.column,
        region: item.region
      }))
    }
    if (isReading) {
      if (candidate.paragraphs.length > 0) {
        articles.set(candidate.unitId, toRevisionParagraphs(candidate.paragraphs))
      }
    } else {
      content = {
        ...content,
        paragraphs: candidate.paragraphs.map((paragraph, index) => ({
          id: paragraph.id || `p${index + 1}`,
          letter: paragraph.letter ? paragraph.letter.trim().toUpperCase() : null,
          text: paragraph.text.trim(),
          region: paragraph.region
        }))
      }
    }
    for (const question of candidate.questions) {
      if (question.targetUnitId === candidate.unitId) {
        content = upsertQuestionInContent(content, question)
        continue
      }
      // 题号改归属：从本单元移走，写进目标单元。
      content = removeQuestionFromContent(content, question.itemId, question.number)
      const other = load(question.targetUnitId)
      if (!other) continue
      contents.set(
        question.targetUnitId,
        upsertQuestionInContent(other.content, question)
      )
    }
    contents.set(candidate.unitId, content)
  }

  const revisions: UnitRevision[] = []
  for (const [unitId, content] of contents) {
    const row = rows.get(unitId)
    if (!row) continue
    revisions.push({
      unitId,
      unitKind: row.unit_kind,
      content,
      paragraphs: articles.get(unitId) ?? null,
      markManualOverride: options.markManualOverride
    })
  }
  return { revisions, primaryUnitId }
}

function loadPersistedQuestionNumbersByUnit(
  database: AppDatabase,
  paperId: string
): Map<string, Map<number, string>> {
  const map = new Map<string, Map<number, string>>()
  const rows = database
    .prepare('SELECT id, content_json FROM paper_unit WHERE paper_id = ?')
    .all(paperId) as Array<{ id: string; content_json: string | null }>
  for (const row of rows) {
    const content = parseJsonSafe<PaperUnitContent>(row.content_json, emptyUnitContent())
    const qMap = new Map<number, string>()
    for (const q of content.questions ?? []) {
      qMap.set(q.number, q.itemId)
    }
    map.set(row.id, qMap)
  }
  return map
}

function impactFromPlan(
  database: AppDatabase,
  paperId: string,
  candidate: ProofreadCandidate,
  units: readonly ProofreadUnitChoice[],
  diffs: ProofreadDiffEntry[],
  issues: ProofreadValidationIssue[],
  plan: RevisionPlan,
  labelFallback: string
): ProofreadImpactReport {
  const affectedEntries = [
    ...new Set(plan.relocations.map((relocation) => relocation.entryMainForm))
  ]
  const requiresSafeRevision = plan.relocations.length > 0
  const targetUnitId =
    candidate.kind === 'question' ? candidate.question.targetUnitId : candidate.unitId
  const targetUnitLabel =
    units.find((unit) => unit.unitId === targetUnitId)?.label ?? labelFallback
  const safeRevisionReason = requiresSafeRevision
    ? `本次修改触及 ${plan.relocations.length} 条已有记录（${affectedEntries.slice(0, 5).join('、')}${affectedEntries.length > 5 ? ' 等' : ''}）：${plan.relocatedCount} 条能唯一可靠对应，会自动接到新位置；${plan.pendingCount} 条接不上，提交后保留为待重新关联。`
    : null
  return {
    valid: issues.length === 0,
    validationIssues: issues,
    diffs,
    affectedSentenceCount: plan.affectedSentenceCount,
    affectedPaperCount: plan.affectedPaperCount,
    affectedEntries,
    requiresSafeRevision,
    safeRevisionReason,
    revisionHash: paperRevisionHash(database, paperId),
    relocations: toProofreadRelocations(plan),
    relocatedCount: plan.relocatedCount,
    pendingCount: plan.pendingCount,
    targetUnitId,
    targetUnitLabel,
    canApply: issues.length === 0
  }
}

/** 校对日志与面包屑共用的一句话：改了哪些地方、接回多少、留下多少待重新关联。 */
function summarizeRevision(
  impact: ProofreadImpactReport,
  counts: { relocatedCount: number; pendingCount: number },
  fallback: string
): string {
  const parts = impact.diffs.map((diff) => diff.label)
  if (counts.relocatedCount > 0) {
    parts.push(`自动重新关联 ${counts.relocatedCount} 处`)
  }
  if (counts.pendingCount > 0) {
    parts.push(`${counts.pendingCount} 处保留待重新关联`)
  }
  return parts.length > 0 ? parts.join('；') : fallback
}

/** 导入后：保存前预览差异、结构校验与已有学习记录影响。 */
export function previewPersistedReviewProofread(
  database: AppDatabase,
  paperId: string,
  reviewItemId: string,
  candidate: ProofreadCandidate
): PaperReviewPreviewResult {
  const ctx = loadPaperReviewProofreadContext(database, paperId, reviewItemId)
  if (!ctx) {
    return { status: 'missing', message: '未找到对应的待核对项，可能已被处理或删除。' }
  }

  const issues = validateProofreadCandidate(
    candidate,
    ctx.units,
    loadPersistedQuestionNumbersByUnit(database, paperId)
  )
  const diffs = computeProofreadDiff(ctx.candidate, candidate, ctx.units)
  const built = buildUnitRevisions(database, paperId, candidate, {
    markManualOverride: true
  })
  const plan: RevisionPlan = built
    ? planPaperUnitRevisions(database, paperId, built.revisions)
    : emptyRevisionPlan()

  return {
    status: 'ready',
    impact: impactFromPlan(
      database,
      paperId,
      candidate,
      ctx.units,
      diffs,
      issues,
      plan,
      ctx.reviewItem.unitLabel
    )
  }
}

function toPaperUnitQuestion(q: ProofreadQuestionDraft): PaperUnitQuestion {
  const options: PaperUnitOption[] = q.options.map((o) => ({
    optionId: o.optionId,
    letter: o.letter.trim().toUpperCase(),
    text: o.text.trim(),
    region: o.region
  }))
  return {
    itemId: q.itemId,
    number: q.number,
    stem: q.stem.trim(),
    layout: q.layout,
    status: 'reliable',
    options,
    region: q.region
  }
}

function upsertQuestionInContent(
  content: PaperUnitContent,
  q: ProofreadQuestionDraft
): PaperUnitContent {
  const normalized = toPaperUnitQuestion(q)
  const filtered = content.questions.filter(
    (item) => item.itemId !== normalized.itemId && item.number !== normalized.number
  )
  const questions = [...filtered, normalized].sort((a, b) => a.number - b.number)

  const questionGroups: PaperUnitQuestionGroup[] = (content.questionGroups ?? []).map((g) => {
    const cleanedIds = g.questionItemIds.filter((id) => id !== normalized.itemId)
    const cleanedNums = g.questionNumbers.filter((n) => n !== normalized.number)
    if (q.targetGroupId && g.groupId === q.targetGroupId) {
      return {
        ...g,
        questionItemIds: [...cleanedIds, normalized.itemId],
        questionNumbers: [...cleanedNums, normalized.number].sort((a, b) => a - b)
      }
    }
    return { ...g, questionItemIds: cleanedIds, questionNumbers: cleanedNums }
  })

  return { ...content, questions, questionGroups }
}

function removeQuestionFromContent(
  content: PaperUnitContent,
  itemId: string,
  questionNumber: number
): PaperUnitContent {
  const questions = content.questions.filter(
    (item) => item.itemId !== itemId && item.number !== questionNumber
  )
  const questionGroups = (content.questionGroups ?? []).map((g) => ({
    ...g,
    questionItemIds: g.questionItemIds.filter((id) => id !== itemId),
    questionNumbers: g.questionNumbers.filter((n) => n !== questionNumber)
  }))
  return { ...content, questions, questionGroups }
}

/**
 * 导入后：在单事务内原位补回已校对通过的内容，设置 manual_override = 1，
 * 写入不可变 paper_proofread_log，并移除已解决的 paper_review_item。
 *
 * 已有收集不再被一律拦下：能唯一可靠对应的原句与卷面出处按原 id 接到新位置，
 * 接不上的连同旧文、词形、范围与旧版出处保留为待重新关联。结构校验不过时仍然整笔拒绝。
 * 带 `expectedRevisionHash` 时先核对资料有没有在预览之后又变过，变了就停下刷新影响。
 */
export function applyPersistedReviewProofread(
  database: AppDatabase,
  paperId: string,
  reviewItemId: string,
  candidate: ProofreadCandidate,
  options: { expectedRevisionHash?: string } = {}
): PaperReviewApplyResult {
  try {
    return database.transaction((): PaperReviewApplyResult => {
      const ctx = loadPaperReviewProofreadContext(database, paperId, reviewItemId)
      if (!ctx) {
        return { status: 'missing', message: '未找到对应的待核对项。' }
      }

      const previewRes = previewPersistedReviewProofread(database, paperId, reviewItemId, candidate)
      if (previewRes.status === 'missing') {
        return { status: 'missing', message: previewRes.message }
      }
      const { impact } = previewRes

      if (
        options.expectedRevisionHash !== undefined &&
        impact.revisionHash !== options.expectedRevisionHash
      ) {
        return {
          status: 'stale',
          message: '提交前资料又发生了变化，已停止写入并刷新影响，请重新核对。',
          impact
        }
      }

      if (!impact.canApply) {
        return {
          status: 'blocked',
          message:
            impact.validationIssues[0]?.message ?? '校验未通过，继续保持待核对。',
          impact
        }
      }

      const built = buildUnitRevisions(database, paperId, candidate, {
        markManualOverride: true
      })
      if (!built) {
        return {
          status: 'failed',
          message: '未找到目标单元，原资料未改动。'
        }
      }
      const plan = planPaperUnitRevisions(database, paperId, built.revisions)
      const counts = applyPaperUnitRevisions(database, paperId, built.revisions, plan)

      database
        .prepare('DELETE FROM paper_review_item WHERE id = ? AND paper_id = ?')
        .run(reviewItemId, paperId)

      const summary = summarizeRevision(
        impact,
        counts,
        `已核对并补回 ${ctx.reviewItem.itemRef ?? ctx.reviewItem.unitLabel}`
      )

      database
        .prepare(
          `INSERT INTO paper_proofread_log (
             id, paper_id, unit_id, review_item_id, scope, target_ref, summary, original_json, revised_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          paperId,
          built.primaryUnitId,
          reviewItemId,
          ctx.reviewItem.scope,
          ctx.reviewItem.itemRef ?? ctx.reviewItem.unitLabel,
          summary,
          JSON.stringify(ctx.candidate),
          JSON.stringify(candidate)
        )

      // 该单元已无剩余待核对项时恢复为 reliable；其他单元不受影响。
      for (const revision of built.revisions) {
        const left = database
          .prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ? AND unit_id = ?')
          .get(paperId, revision.unitId) as { n: number }
        if (left.n === 0) {
          database
            .prepare(
              "UPDATE paper_unit SET status = 'reliable' WHERE id = ? AND paper_id = ? AND status = 'needs-review'"
            )
            .run(revision.unitId, paperId)
        }
      }

      const remaining = database
        .prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ?')
        .get(paperId) as { n: number }

      return {
        status: 'applied',
        paperId,
        unitId: built.primaryUnitId,
        remainingReviewCount: remaining.n,
        resolvedSummary: summary,
        relocatedCount: counts.relocatedCount,
        pendingCount: counts.pendingCount
      }
    })()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      status: 'failed',
      message: `保存校对结果失败，已整体回滚：${detail}`
    }
  }
}

/** 导入后主动校对任意单元：预览差异、结构校验与已有学习记录影响。 */
export function previewPaperUnitProofread(
  database: AppDatabase,
  paperId: string,
  unitId: string,
  candidate: ProofreadCandidate
): PaperReviewPreviewResult {
  const ctx = loadPaperUnitProofreadContext(database, paperId, unitId)
  if (!ctx) {
    return { status: 'missing', message: '未找到这个单元，可能已被删除。' }
  }
  const issues = validateProofreadCandidate(
    candidate,
    ctx.units,
    loadPersistedQuestionNumbersByUnit(database, paperId)
  )
  const diffs = computeProofreadDiff(ctx.candidate, candidate, ctx.units)
  const built = buildUnitRevisions(database, paperId, candidate, {
    markManualOverride: true
  })
  const plan = built
    ? planPaperUnitRevisions(database, paperId, built.revisions)
    : emptyRevisionPlan()
  return {
    status: 'ready',
    impact: impactFromPlan(
      database,
      paperId,
      candidate,
      ctx.units,
      diffs,
      issues,
      plan,
      ctx.unit.label
    )
  }
}

/**
 * 主动校对的提交：与待核对项补回共用同一套安全修订，
 * 结构校验不过整笔拒绝；带 `expectedRevisionHash` 时先发现「预览之后资料又变了」。
 */
export function applyPaperUnitProofread(
  database: AppDatabase,
  paperId: string,
  unitId: string,
  candidate: ProofreadCandidate,
  options: { expectedRevisionHash?: string } = {}
): PaperReviewApplyResult {
  try {
    return database.transaction((): PaperReviewApplyResult => {
      const ctx = loadPaperUnitProofreadContext(database, paperId, unitId)
      if (!ctx) {
        return { status: 'missing', message: '未找到这个单元。' }
      }
      const previewRes = previewPaperUnitProofread(database, paperId, unitId, candidate)
      if (previewRes.status === 'missing') {
        return { status: 'missing', message: previewRes.message }
      }
      const { impact } = previewRes
      if (
        options.expectedRevisionHash !== undefined &&
        impact.revisionHash !== options.expectedRevisionHash
      ) {
        return {
          status: 'stale',
          message: '提交前资料又发生了变化，已停止写入并刷新影响，请重新核对。',
          impact
        }
      }
      if (!impact.canApply) {
        return {
          status: 'blocked',
          message: impact.validationIssues[0]?.message ?? '校验未通过，原资料未改动。',
          impact
        }
      }

      const built = buildUnitRevisions(database, paperId, candidate, {
        markManualOverride: true
      })
      if (!built) {
        return { status: 'failed', message: '未找到目标单元，原资料未改动。' }
      }
      const plan = planPaperUnitRevisions(database, paperId, built.revisions)
      const counts = applyPaperUnitRevisions(database, paperId, built.revisions, plan)

      const summary = summarizeRevision(impact, counts, `已校对并补回 ${ctx.unit.label}`)

      database
        .prepare(
          `INSERT INTO paper_proofread_log (
             id, paper_id, unit_id, review_item_id, scope, target_ref, summary, original_json, revised_json
           ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          paperId,
          unitId,
          candidate.kind === 'passage' ? 'passage' : 'unit',
          ctx.unit.label,
          summary,
          JSON.stringify(ctx.candidate),
          JSON.stringify(candidate)
        )

      const remaining = database
        .prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ?')
        .get(paperId) as { n: number }

      return {
        status: 'applied',
        paperId,
        unitId,
        remainingReviewCount: remaining.n,
        resolvedSummary: summary,
        relocatedCount: counts.relocatedCount,
        pendingCount: counts.pendingCount
      }
    })()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      status: 'failed',
      message: `保存校对结果失败，已整体回滚：${detail}`
    }
  }
}
