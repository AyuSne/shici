import { createHash, randomUUID } from 'node:crypto'
import type { ArticleKind } from '../../shared/library'
import type {
  PaperReviewItem,
  PaperReviewScope,
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitOption,
  PaperUnitQuestion,
  PaperUnitQuestionGroup,
  PaperUnitWordBankItem
} from '../../shared/paper'
import type {
  PaperProofreadLogEntry,
  PaperReviewApplyResult,
  PaperReviewPreviewResult,
  PaperReviewProofreadContext,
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
import { splitGeneratedText } from '../library/generated-text'
import { matchExcludedSectionHeading, matchQuarantinedInlineLeak } from './safety'

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function countEnglishWords(text: string): number {
  return text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g)?.length ?? 0
}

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
    affectedEntries: [],
    requiresSafeRevision: false,
    safeRevisionReason: null,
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

function emptyUnitContent(): PaperUnitContent {
  return {
    directions: null,
    omissionNotice: null,
    givenSentence: null,
    chinesePassage: null,
    passageTitle: null,
    paragraphs: [],
    wordBank: [],
    questionGroups: [],
    questions: []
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

function inspectLearningRecordImpact(
  database: AppDatabase,
  original: ProofreadCandidate,
  revised: ProofreadCandidate
): {
  affectedSentenceCount: number
  affectedEntries: string[]
  requiresSafeRevision: boolean
  safeRevisionReason: string | null
} {
  if (revised.kind !== 'passage' && revised.kind !== 'unit') {
    return {
      affectedSentenceCount: 0,
      affectedEntries: [],
      requiresSafeRevision: false,
      safeRevisionReason: null
    }
  }
  const articleId = revised.articleId
  if (!articleId) {
    return {
      affectedSentenceCount: 0,
      affectedEntries: [],
      requiresSafeRevision: false,
      safeRevisionReason: null
    }
  }

  const origParas =
    original.kind === 'passage' || original.kind === 'unit' ? original.paragraphs : []
  const revParas = revised.paragraphs

  // 找出文字变更、被删除、被拆分或重排 ID 的段落
  const touchedParagraphIds = new Set<string>()
  const origById = new Map(origParas.map((p, idx) => [p.id, { p, idx }]))
  const revById = new Map(revParas.map((p, idx) => [p.id, { p, idx }]))

  for (const [id, { p, idx }] of origById) {
    const match = revById.get(id)
    if (!match || match.p.text !== p.text || match.p.letter !== p.letter || match.idx !== idx) {
      touchedParagraphIds.add(id)
    }
  }
  // 如果段落总数变化且没有定位到特定 ID，保守检查整篇已收集记录
  const checkAllArticle = touchedParagraphIds.size === 0 && origParas.length !== revParas.length

  const rows = checkAllArticle
    ? (database
        .prepare(
          `SELECT DISTINCT es.id, we.main_form
             FROM entry_sentence es
             JOIN word_entry we ON we.id = es.entry_id
            WHERE es.article_id = ?
            ORDER BY we.main_form ASC`
        )
        .all(articleId) as Array<{ id: string; main_form: string }>)
    : touchedParagraphIds.size > 0
      ? (database
          .prepare(
            `SELECT DISTINCT es.id, we.main_form
               FROM entry_sentence es
               JOIN word_entry we ON we.id = es.entry_id
              WHERE es.article_id = ?
                AND es.paragraph_id IN (${[...touchedParagraphIds].map(() => '?').join(', ')})
              ORDER BY we.main_form ASC`
          )
          .all(articleId, ...touchedParagraphIds) as Array<{ id: string; main_form: string }>)
      : []

  if (rows.length === 0) {
    return {
      affectedSentenceCount: 0,
      affectedEntries: [],
      requiresSafeRevision: false,
      safeRevisionReason: null
    }
  }

  const affectedEntries = [...new Set(rows.map((r) => r.main_form))]
  return {
    affectedSentenceCount: rows.length,
    affectedEntries,
    requiresSafeRevision: true,
    safeRevisionReason: `本次修改触及 ${rows.length} 条已有已收集原句（涉及词条：${affectedEntries.slice(0, 5).join('、')}${affectedEntries.length > 5 ? ' 等' : ''}）。为保护已有收集与历史出处，须转入安全修订流程；在该能力可用前禁止直接覆盖。`
  }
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
  const impact = inspectLearningRecordImpact(database, ctx.candidate, candidate)

  const targetUnitId =
    candidate.kind === 'question' ? candidate.question.targetUnitId : candidate.unitId
  const targetUnitLabel =
    ctx.units.find((u) => u.unitId === targetUnitId)?.label ?? ctx.reviewItem.unitLabel

  const canApply = issues.length === 0 && !impact.requiresSafeRevision

  return {
    status: 'ready',
    impact: {
      valid: issues.length === 0,
      validationIssues: issues,
      diffs,
      affectedSentenceCount: impact.affectedSentenceCount,
      affectedEntries: impact.affectedEntries,
      requiresSafeRevision: impact.requiresSafeRevision,
      safeRevisionReason: impact.safeRevisionReason,
      targetUnitId,
      targetUnitLabel,
      canApply
    }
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

function ensureReadingArticleForUnit(
  database: AppDatabase,
  paperId: string,
  row: PersistedUnitRow
): string {
  if (row.article_id) return row.article_id
  const paper = database
    .prepare(
      `SELECT session_key, session_label, set_label, exam_year, exam_month, exam_set,
              source_pdf, source_sha256
         FROM exam_paper WHERE id = ?`
    )
    .get(paperId) as {
    session_key: string
    session_label: string
    set_label: string
    exam_year: number
    exam_month: number
    exam_set: number
    source_pdf: string
    source_sha256: string
  }
  const articleId = row.id
  const kind: ArticleKind = row.unit_kind === 'long_match' ? 'long_match' : 'careful_reading'
  const title = `${paper.session_label} · ${paper.set_label} · ${row.label}`
  database
    .prepare(
      `INSERT OR IGNORE INTO article (
         id, title, kind, source_type, kind_label, session_key, session_label, set_label,
         exam_year, exam_month, exam_set, word_count, body_text, source_pdf, source_sha256,
         page_start, page_end, ordinal
       ) VALUES (?, ?, ?, 'exam', ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, ?, ?)`
    )
    .run(
      articleId,
      title,
      kind,
      row.label,
      paper.session_key,
      paper.session_label,
      paper.set_label,
      paper.exam_year,
      paper.exam_month,
      paper.exam_set,
      paper.source_pdf,
      paper.source_sha256,
      row.page_start,
      row.page_end,
      row.ordinal
    )
  database
    .prepare('UPDATE paper_unit SET article_id = ? WHERE id = ? AND paper_id = ?')
    .run(articleId, row.id, paperId)
  return articleId
}

function replaceArticleParagraphs(
  database: AppDatabase,
  articleId: string,
  unitKind: PaperUnitKind,
  paragraphs: readonly ProofreadParagraphDraft[]
): void {
  database.prepare('DELETE FROM annotation WHERE article_id = ?').run(articleId)
  database.prepare('DELETE FROM sentence WHERE article_id = ?').run(articleId)
  database.prepare('DELETE FROM paragraph WHERE article_id = ?').run(articleId)

  const insertParagraph = database.prepare(
    `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const insertSentence = database.prepare(
    `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )

  const texts: string[] = []
  paragraphs.forEach((para, idx) => {
    const cleanText = para.text.trim()
    texts.push(cleanText)
    const paraId =
      unitKind === 'long_match' && para.letter && /^[A-Z]$/.test(para.letter.trim().toUpperCase())
        ? para.letter.trim().toUpperCase()
        : para.id || `p${idx + 1}`
    insertParagraph.run(articleId, paraId, idx, cleanText, para.region.page, para.region.page)

    const split = splitGeneratedText(cleanText)
    const sentences = split[0]?.sentences ?? [{ text: cleanText, start: 0, end: cleanText.length }]
    sentences.forEach((s, sIdx) => {
      insertSentence.run(articleId, paraId, sIdx, s.text, s.start, s.end, para.region.page)
    })
  })

  const bodyText = texts.join('\n\n')
  const wordCount = countEnglishWords(bodyText)
  database
    .prepare('UPDATE article SET body_text = ?, word_count = ? WHERE id = ?')
    .run(bodyText, wordCount, articleId)
}

/**
 * 导入后：在单事务内原位补回已校对通过的内容，设置 manual_override = 1，
 * 写入不可变 paper_proofread_log，并移除已解决的 paper_review_item。
 * 触及已有学习记录或结构校验不通过时强制拦截，原资料丝毫不变。
 */
export function applyPersistedReviewProofread(
  database: AppDatabase,
  paperId: string,
  reviewItemId: string,
  candidate: ProofreadCandidate
): PaperReviewApplyResult {
  try {
    return database.transaction((): PaperReviewApplyResult => {
      const previewRes = previewPersistedReviewProofread(database, paperId, reviewItemId, candidate)
      if (previewRes.status === 'missing') {
        return { status: 'missing', message: previewRes.message }
      }
      const { impact } = previewRes
      if (!impact.canApply) {
        return {
          status: 'blocked',
          message:
            impact.safeRevisionReason ??
            impact.validationIssues[0]?.message ??
            '校验未通过，继续保持待核对。',
          impact
        }
      }

      const ctx = loadPaperReviewProofreadContext(database, paperId, reviewItemId)
      if (!ctx) {
        return { status: 'missing', message: '未找到对应的待核对项。' }
      }

      const touchedUnitIds = new Set<string>()
      const updateUnit = database.prepare(
        `UPDATE paper_unit
            SET content_json = ?,
                content_sha256 = ?,
                manual_override = 1
          WHERE id = ? AND paper_id = ?`
      )

      const loadUnitContent = (unitId: string): { row: PersistedUnitRow; content: PaperUnitContent } => {
        const row = database
          .prepare('SELECT * FROM paper_unit WHERE id = ? AND paper_id = ?')
          .get(unitId, paperId) as PersistedUnitRow | undefined
        if (!row) {
          throw new Error(`未找到目标单元 ${unitId}`)
        }
        return {
          row,
          content: parseJsonSafe<PaperUnitContent>(row.content_json, emptyUnitContent())
        }
      }

      let primaryUnitId = impact.targetUnitId

      if (candidate.kind === 'question') {
        const q = candidate.question
        primaryUnitId = q.targetUnitId

        // 若题目改了归属单元，从原单元先清理（若原单元中存在）
        if (candidate.unitId !== q.targetUnitId) {
          const oldUnit = database
            .prepare('SELECT * FROM paper_unit WHERE id = ? AND paper_id = ?')
            .get(candidate.unitId, paperId) as PersistedUnitRow | undefined
          if (oldUnit) {
            const oldContent = parseJsonSafe<PaperUnitContent>(oldUnit.content_json, emptyUnitContent())
            const cleaned = removeQuestionFromContent(oldContent, q.itemId, q.number)
            updateUnit.run(JSON.stringify(cleaned), sha256Json(cleaned), oldUnit.id, paperId)
            touchedUnitIds.add(oldUnit.id)
          }
        }

        const { content } = loadUnitContent(q.targetUnitId)
        const nextContent = upsertQuestionInContent(content, q)
        updateUnit.run(JSON.stringify(nextContent), sha256Json(nextContent), q.targetUnitId, paperId)
        touchedUnitIds.add(q.targetUnitId)
      } else if (candidate.kind === 'question-group') {
        const { content } = loadUnitContent(candidate.unitId)
        let nextContent = {
          ...content,
          questionGroups: [...(content.questionGroups ?? [])]
        }
        if (!nextContent.questionGroups.some((g) => g.groupId === candidate.group.groupId)) {
          nextContent.questionGroups.push({
            groupId: candidate.group.groupId,
            prompt: candidate.group.prompt.trim(),
            questionItemIds: [],
            questionNumbers: [],
            region: candidate.group.region
          })
        } else {
          nextContent.questionGroups = nextContent.questionGroups.map((g) =>
            g.groupId === candidate.group.groupId
              ? { ...g, prompt: candidate.group.prompt.trim() }
              : g
          )
        }
        for (const q of candidate.questions) {
          if (q.targetUnitId === candidate.unitId) {
            nextContent = upsertQuestionInContent(nextContent, q)
          } else {
            const other = loadUnitContent(q.targetUnitId)
            const updatedOther = upsertQuestionInContent(other.content, q)
            updateUnit.run(
              JSON.stringify(updatedOther),
              sha256Json(updatedOther),
              q.targetUnitId,
              paperId
            )
            touchedUnitIds.add(q.targetUnitId)
          }
        }
        updateUnit.run(
          JSON.stringify(nextContent),
          sha256Json(nextContent),
          candidate.unitId,
          paperId
        )
        touchedUnitIds.add(candidate.unitId)
      } else if (candidate.kind === 'passage') {
        const { row, content } = loadUnitContent(candidate.unitId)
        if (row.unit_kind === 'long_match' || row.unit_kind === 'careful_reading') {
          const articleId = ensureReadingArticleForUnit(database, paperId, row)
          replaceArticleParagraphs(database, articleId, row.unit_kind, candidate.paragraphs)
        } else {
          const nextContent: PaperUnitContent = {
            ...content,
            paragraphs: candidate.paragraphs.map((p, idx) => ({
              id: p.id || `p${idx + 1}`,
              letter: p.letter ? p.letter.trim().toUpperCase() : null,
              text: p.text.trim(),
              region: p.region
            }))
          }
          updateUnit.run(
            JSON.stringify(nextContent),
            sha256Json(nextContent),
            candidate.unitId,
            paperId
          )
        }
        database
          .prepare('UPDATE paper_unit SET manual_override = 1 WHERE id = ? AND paper_id = ?')
          .run(candidate.unitId, paperId)
        touchedUnitIds.add(candidate.unitId)
      } else if (candidate.kind === 'word-bank') {
        const { content } = loadUnitContent(candidate.unitId)
        const nextWordBank: PaperUnitWordBankItem[] = candidate.wordBank.map((w) => ({
          itemId: w.itemId,
          letter: w.letter.trim().toUpperCase(),
          word: w.word.trim(),
          column: w.column,
          region: w.region
        }))
        const nextContent: PaperUnitContent = { ...content, wordBank: nextWordBank }
        updateUnit.run(
          JSON.stringify(nextContent),
          sha256Json(nextContent),
          candidate.unitId,
          paperId
        )
        touchedUnitIds.add(candidate.unitId)
      } else if (candidate.kind === 'unit') {
        const { row, content } = loadUnitContent(candidate.unitId)
        let nextContent: PaperUnitContent = {
          ...content,
          directions: candidate.directions,
          omissionNotice: candidate.omissionNotice,
          givenSentence: candidate.givenSentence,
          chinesePassage: candidate.chinesePassage,
          passageTitle: candidate.passageTitle,
          wordBank: candidate.wordBank.map((w) => ({
            itemId: w.itemId,
            letter: w.letter.trim().toUpperCase(),
            word: w.word.trim(),
            column: w.column,
            region: w.region
          }))
        }
        if (
          (row.unit_kind === 'long_match' || row.unit_kind === 'careful_reading') &&
          candidate.paragraphs.length > 0
        ) {
          const articleId = ensureReadingArticleForUnit(database, paperId, row)
          replaceArticleParagraphs(database, articleId, row.unit_kind, candidate.paragraphs)
        } else {
          nextContent = {
            ...nextContent,
            paragraphs: candidate.paragraphs.map((p, idx) => ({
              id: p.id || `p${idx + 1}`,
              letter: p.letter ? p.letter.trim().toUpperCase() : null,
              text: p.text.trim(),
              region: p.region
            }))
          }
        }
        for (const q of candidate.questions) {
          nextContent = upsertQuestionInContent(nextContent, q)
        }
        updateUnit.run(
          JSON.stringify(nextContent),
          sha256Json(nextContent),
          candidate.unitId,
          paperId
        )
        touchedUnitIds.add(candidate.unitId)
      }

      // 删除已解决的待核对项，并把原始依据与修正结果写入 paper_proofread_log
      database
        .prepare('DELETE FROM paper_review_item WHERE id = ? AND paper_id = ?')
        .run(reviewItemId, paperId)

      const summary =
        impact.diffs.length > 0
          ? impact.diffs.map((d) => d.label).join('；')
          : `已核对并补回 ${ctx.reviewItem.itemRef ?? ctx.reviewItem.unitLabel}`

      database
        .prepare(
          `INSERT INTO paper_proofread_log (
             id, paper_id, unit_id, review_item_id, scope, target_ref, summary, original_json, revised_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          paperId,
          primaryUnitId,
          reviewItemId,
          ctx.reviewItem.scope,
          ctx.reviewItem.itemRef ?? ctx.reviewItem.unitLabel,
          summary,
          JSON.stringify(ctx.candidate),
          JSON.stringify(candidate)
        )

      // 刷新受影响单元的 status：若该单元已无剩余待核对项，则恢复为 reliable
      for (const uid of touchedUnitIds) {
        const left = database
          .prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ? AND unit_id = ?')
          .get(paperId, uid) as { n: number }
        if (left.n === 0) {
          database
            .prepare("UPDATE paper_unit SET status = 'reliable' WHERE id = ? AND paper_id = ? AND status = 'needs-review'")
            .run(uid, paperId)
        }
      }

      const remaining = database
        .prepare('SELECT COUNT(*) AS n FROM paper_review_item WHERE paper_id = ?')
        .get(paperId) as { n: number }

      return {
        status: 'applied',
        paperId,
        unitId: primaryUnitId,
        remainingReviewCount: remaining.n,
        resolvedSummary: summary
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
