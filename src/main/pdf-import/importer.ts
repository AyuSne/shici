import { createHash } from 'node:crypto'
import type { ArticleKind } from '../../shared/library'
import type { PaperReviewItem, PaperReviewScope } from '../../shared/paper'
import type { ProofreadCandidate, ProofreadQuestionDraft } from '../../shared/pdf-proofread'
import type {
  PdfExamPreview,
  PdfImportConfirmResult,
  PdfImportDisposition,
  PdfImportPlan,
  PdfImportPlanSummary,
  PdfImportPlanUnit,
  PdfPreviewAnomaly,
  PdfPreviewParagraph,
  PdfPreviewSection
} from '../../shared/pdf-preview'
import {
  buildBundledPaperFromPreview,
  deriveUnitIdentity,
  type BundledPaper,
  type BundledPaperUnit
} from '../corpus/paper-builder'
import type { AppDatabase } from '../db/database'
import { readDeletedArticleIds } from '../library/article-marks'
import { splitGeneratedText } from '../library/generated-text'

type PreparedArticle = {
  id: string
  title: string
  kind: ArticleKind
  kindLabel: string
  sessionKey: string
  sessionLabel: string
  setLabel: string
  examYear: number
  examMonth: number
  examSet: number
  wordCount: number
  bodyText: string
  sourcePdf: string
  sourceSha256: string
  pageStart: number | null
  pageEnd: number | null
  ordinal: number
  paragraphs: Array<{
    id: string
    ordinal: number
    text: string
    pageStart: number | null
    pageEnd: number | null
    sentences: Array<{
      ordinal: number
      text: string
      start: number
      end: number
      page: number | null
    }>
    annotations: Array<{
      sentenceOrdinal: number
      ordinal: number
      surface: string
      gloss: string
      start: number
      end: number
    }>
  }>
}

type PreparedReviewItem = Omit<PaperReviewItem, 'createdAt'> & {
  candidateJson?: string | null
}

type SanitizedPaperPlan = {
  plan: PdfImportPlan
  bundledPaper: BundledPaper | null
  articles: PreparedArticle[]
  reviewItems: PreparedReviewItem[]
  targetPaperId: string | null
  existingUnitIds: Set<string>
  existingArticleIds: Set<string>
  deletedArticleIds: ReadonlySet<string>
}

export type ConfirmPdfImportInput = {
  previewId: string
  preview: PdfExamPreview
  expectedPlanHash: string
}

export type ConfirmPdfImportHooks = {
  /** 测试用钩子：在事务写入 exam_paper 之后触发，用于验证写入失败时的整体回滚。 */
  afterPaperWrite?: () => void
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function countEnglishWords(text: string): number {
  return text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g)?.length ?? 0
}

function parseSessionYearMonth(sessionKey: string): { year: number; month: number } {
  const match = sessionKey.match(/^(\d{4})-(\d{1,2})$/)
  if (!match) {
    return { year: 0, month: 0 }
  }
  return { year: Number(match[1]), month: Number(match[2]) }
}

function questionMentionedInAnomaly(anomaly: PdfPreviewAnomaly, questionNumber: number): boolean {
  const re = new RegExp(`第\\s*${questionNumber}\\s*题|\\bQ?${questionNumber}\\b`, 'i')
  return re.test(anomaly.message) || re.test(anomaly.excerpt)
}

function buildPreparedArticle(
  paper: BundledPaper,
  unit: BundledPaperUnit,
  section: PdfPreviewSection,
  ordinal: number
): PreparedArticle {
  const kind: ArticleKind = unit.unitKind === 'long_match' ? 'long_match' : 'careful_reading'
  const kindLabel = unit.label
  const title = `${paper.sessionLabel} · ${paper.setLabel} · ${kindLabel}`

  let annotationOrdinal = 0
  const paragraphs = section.paragraphs.map((para: PdfPreviewParagraph, idx: number) => {
    const paraId =
      kind === 'long_match' && para.letter && /^[A-Z]$/.test(para.letter)
        ? para.letter
        : `p${idx + 1}`
    const split = splitGeneratedText(para.text)
    const sentences = (split[0]?.sentences ?? [{ text: para.text, start: 0, end: para.text.length }]).map(
      (s, sIdx) => ({
        ordinal: sIdx,
        text: s.text,
        start: s.start,
        end: s.end,
        page: para.region.page
      })
    )

    const annotations: PreparedArticle['paragraphs'][number]['annotations'] = []
    let searchFrom = 0
    for (const ann of para.annotations) {
      if (!ann.surface || !ann.gloss) continue
      let start = para.text.indexOf(ann.surface, searchFrom)
      if (start < 0) {
        start = para.text.toLowerCase().indexOf(ann.surface.toLowerCase(), searchFrom)
      }
      if (start < 0) {
        start = para.text.indexOf(ann.surface)
      }
      if (start < 0) continue
      const end = start + ann.surface.length
      searchFrom = end
      const sentenceIdx = Math.max(
        0,
        sentences.findIndex((s) => start >= s.start && start < s.end)
      )
      annotations.push({
        sentenceOrdinal: sentenceIdx,
        ordinal: annotationOrdinal++,
        surface: para.text.slice(start, end),
        gloss: ann.gloss,
        start,
        end
      })
    }

    return {
      id: paraId,
      ordinal: idx,
      text: para.text,
      pageStart: para.region.page,
      pageEnd: para.region.page,
      sentences,
      annotations
    }
  })

  const bodyText = paragraphs.map((p) => p.text).join('\n\n')
  return {
    id: unit.articleId!,
    title,
    kind,
    kindLabel,
    sessionKey: paper.sessionKey,
    sessionLabel: paper.sessionLabel,
    setLabel: paper.setLabel,
    examYear: paper.examYear,
    examMonth: paper.examMonth,
    examSet: paper.examSet,
    wordCount: countEnglishWords(bodyText),
    bodyText,
    sourcePdf: paper.source.pdf,
    sourceSha256: paper.source.sha256,
    pageStart: unit.pageStart,
    pageEnd: unit.pageEnd,
    ordinal,
    paragraphs
  }
}

/**
 * 依据预览与现有资料库构建导入比对计划：
 * - 一项缺失时只隔离有疑义的题；边界不清时扩大到可靠题组或单元，其他题与正文仍可用；
 * - 原卷明确省略照常保留；主体无法确认时禁止导入；
 * - 相同 SHA-256（含改名文件）判为重复或补缺，不产生副本；
 * - 同场次同套但不同 SHA-256 判为冲突，保住既有内容不覆盖。
 */
function prepareImportPlan(
  database: AppDatabase,
  preview: PdfExamPreview,
  previewId: string
): SanitizedPaperPlan {
  const excludedCount = preview.excludedBlocks.filter((b) => b.disposition === 'excluded').length
  const quarantinedCount = preview.excludedBlocks.filter((b) => b.disposition === 'quarantined').length

  // 1. 主体身份确认
  if (
    preview.examType === 'unknown' ||
    preview.sessionKey === null ||
    preview.examSet === null
  ) {
    const emptySummary: PdfImportPlanSummary = {
      addedUnits: 0,
      addedArticles: 0,
      preservedUnits: 0,
      preservedArticles: 0,
      filledUnits: 0,
      filledArticles: 0,
      omittedUnits: 0,
      isolatedQuestions: 0,
      isolatedUnits: 0,
      reviewItemCount: preview.anomalies.length,
      excludedCount,
      quarantinedCount
    }
    const planHash = sha256Json({ previewId, sha: preview.source.sha256, blocked: 'identity' })
    return {
      plan: {
        previewId,
        planHash,
        disposition: 'blocked',
        canConfirm: false,
        blockReason: '未能确认试卷的考试类型、场次或套次，主体无法确认，暂不导入。',
        paperId: null,
        paperTitle: preview.paperTitle,
        existingPaperId: null,
        existingPaperTitle: null,
        existingSourceSha256: null,
        summary: emptySummary,
        units: []
      },
      bundledPaper: null,
      articles: [],
      reviewItems: [],
      targetPaperId: null,
      existingUnitIds: new Set(),
      existingArticleIds: new Set(),
      deletedArticleIds: new Set()
    }
  }

  const { year: examYear, month: examMonth } = parseSessionYearMonth(preview.sessionKey)
  const derivedPaperId = `${preview.examType}-${preview.sessionKey}-s${preview.examSet}`

  // 2. 与现有资料库比对（优先按 SHA-256 识别同件改名，再按 paperId 识别同场次不同版本冲突）
  const existingBySha = database
    .prepare('SELECT id, title, source_sha256 FROM exam_paper WHERE source_sha256 = ?')
    .get(preview.source.sha256) as
    | { id: string; title: string; source_sha256: string }
    | undefined

  const existingById = database
    .prepare('SELECT id, title, source_sha256 FROM exam_paper WHERE id = ?')
    .get(derivedPaperId) as
    | { id: string; title: string; source_sha256: string }
    | undefined

  const isConflict =
    existingBySha === undefined &&
    existingById !== undefined &&
    existingById.source_sha256 !== preview.source.sha256

  const targetPaperId = existingBySha?.id ?? derivedPaperId
  const deletedArticleIds = readDeletedArticleIds(database)

  const existingUnitRows = database
    .prepare(
      'SELECT id, article_id, status, content_sha256, manual_override FROM paper_unit WHERE paper_id = ?'
    )
    .all(targetPaperId) as Array<{
    id: string
    article_id: string | null
    status: string | null
    content_sha256: string | null
    manual_override: number
  }>
  const existingUnitIds = new Set(existingUnitRows.map((r) => r.id))
  const existingArticleIds = new Set(
    existingUnitRows.map((r) => r.article_id).filter((id): id is string => id !== null)
  )
  const resolvedReviewIds = new Set(
    (
      database
        .prepare(
          'SELECT review_item_id FROM paper_proofread_log WHERE paper_id = ? AND review_item_id IS NOT NULL'
        )
        .all(targetPaperId) as Array<{ review_item_id: string }>
    ).map((r) => r.review_item_id)
  )

  // 也检查直接挂在 article 表里的既有文章（例如旧库尚未建完 paper_unit 时）
  const existingArticleRows = database
    .prepare(
      `SELECT id, source_sha256 FROM article
        WHERE session_key = ? AND exam_set = ? AND (source_type IS NULL OR source_type = 'exam')`
    )
    .all(preview.sessionKey, preview.examSet) as Array<{ id: string; source_sha256: string }>
  for (const row of existingArticleRows) {
    if (row.id.startsWith(`${preview.examType}-`)) {
      existingArticleIds.add(row.id)
    }
  }

  // 3. 逐单元执行粒度隔离：
  //    - 单题缺项/疑义 → 仅隔离该题，其余题与正文保留
  //    - 词库不全 → 隔离词库，单元标 needs-review，正文与其他单元保留
  //    - 单元级边界不清/正文缺失 → 隔离整单元，不写入残缺 article
  let isolatedQuestionsTotal = 0
  let isolatedUnitsTotal = 0
  let reliableNonOmittedUnits = 0

  const sanitizedSections: PdfPreviewSection[] = []
  const isolatedSectionIds = new Set<string>()
  const sectionIsolatedQuestionCount = new Map<string, number>()
  const sectionReviewItems = new Map<string, PreparedReviewItem[]>()

  const pushReview = (sectionId: string, item: PreparedReviewItem): void => {
    const list = sectionReviewItems.get(sectionId) ?? []
    list.push(item)
    sectionReviewItems.set(sectionId, list)
  }

  const toQuestionDraft = (
    unitId: string,
    section: PdfPreviewSection,
    q: PdfPreviewSection['questions'][number]
  ): ProofreadQuestionDraft => {
    const group = (section.questionGroups ?? []).find((g) => g.questionNumbers.includes(q.number))
    const itemId = q.itemId ?? `${unitId}:q-${q.number}`
    return {
      itemId,
      number: q.number,
      stem: q.stem,
      layout: q.layout,
      targetUnitId: unitId,
      targetGroupId: group ? `${unitId}:grp-${group.id}` : null,
      region: q.region,
      options: q.options.map((o, idx) => ({
        optionId: o.optionId ?? `${itemId}:opt-${idx}`,
        letter: o.letter,
        text: o.text,
        region: o.region
      }))
    }
  }

  let carefulIndexForId = 0
  const sectionUnitIdMap = new Map<
    string,
    { unitId: string; articleId: string | null; unitLabel: string }
  >()
  for (const sec of preview.sections) {
    if (sec.kind === 'careful_reading') carefulIndexForId += 1
    const derived = deriveUnitIdentity(targetPaperId, sec, carefulIndexForId)
    sectionUnitIdMap.set(sec.id, {
      unitId: derived.unitId,
      articleId: derived.articleId,
      unitLabel: derived.label
    })
  }

  for (const section of preview.sections) {
    const unitMeta = sectionUnitIdMap.get(section.id)!
    const anomalies = preview.anomalies.filter((a) => a.sectionId === section.id)

    if (section.status === 'omitted') {
      sanitizedSections.push({ ...section })
      continue
    }

    const hasUnitBoundaryFailure =
      ((section.kind === 'long_match' || section.kind === 'careful_reading') &&
        section.paragraphs.length === 0) ||
      (section.kind === 'writing' &&
        !section.directions &&
        !section.givenSentence &&
        section.paragraphs.length === 0) ||
      (section.kind === 'translation' && !section.chinesePassage && !section.directions) ||
      (section.kind === 'listening' &&
        section.questions.length === 0 &&
        anomalies.some((a) => a.kind === 'structure-warning'))

    if (hasUnitBoundaryFailure) {
      isolatedSectionIds.add(section.id)
      isolatedUnitsTotal += 1
      const reason =
        anomalies.map((a) => a.message).join('；') || '本单元正文或边界无法确认，已整单元隔离待核对。'
      const unitCandidate: ProofreadCandidate = {
        kind: 'unit',
        unitId: unitMeta.unitId,
        unitKind: section.kind,
        articleId: unitMeta.articleId,
        directions: section.directions,
        omissionNotice: section.omissionNotice,
        givenSentence: section.givenSentence,
        chinesePassage: section.chinesePassage,
        passageTitle: section.passageTitle,
        paragraphs: section.paragraphs.map((p) => ({
          id: p.id,
          letter: p.letter,
          text: p.text,
          region: p.region
        })),
        wordBank: section.wordBank.map((w, idx) => ({
          itemId: `${unitMeta.unitId}:wb-${idx}`,
          letter: w.letter,
          word: w.word,
          column: w.column,
          region: w.region
        })),
        questions: section.questions.map((q) => toQuestionDraft(unitMeta.unitId, section, q))
      }
      pushReview(section.id, {
        id: `${targetPaperId}:rev:${section.id}:unit`,
        paperId: targetPaperId,
        unitId: unitMeta.unitId,
        unitLabel: unitMeta.unitLabel,
        kind: anomalies[0]?.kind ?? 'structure-warning',
        severity: 'review',
        scope: 'unit',
        itemRef: unitMeta.unitLabel,
        reason,
        excerpt: anomalies[0]?.excerpt || section.title,
        region: anomalies[0]?.region ?? section.region,
        sourcePdf: preview.source.fileName,
        sourceSha256: preview.source.sha256,
        sourcePath: preview.source.filePath,
        candidateJson: JSON.stringify(unitCandidate)
      })
      // 保留一个空壳 needs-review 单元占位（不生成 article，不放残缺内容）
      sanitizedSections.push({
        ...section,
        status: 'needs-review',
        paragraphs: [],
        wordBank: [],
        questionGroups: [],
        questions: []
      })
      continue
    }

    // 题目与题组级隔离：
    // - 单题缺项/疑义 → 仅隔离该题，其余题与正文保留
    // - 同一题组内半数及以上题目异常或题组边界不清 → 扩大隔离到该题组（scope='question-group'），其余题组仍可用
    const badQuestionNumbers = new Set<number>()
    const badQuestionAnomalies = new Map<number, PdfPreviewAnomaly[]>()
    for (const q of section.questions) {
      const qAnomalies = anomalies.filter(
        (a) =>
          (a.kind === 'missing-option' || a.kind === 'suspected-answer-leak') &&
          questionMentionedInAnomaly(a, q.number)
      )
      if (q.status === 'needs-review' || qAnomalies.length > 0) {
        badQuestionNumbers.add(q.number)
        badQuestionAnomalies.set(q.number, qAnomalies)
      }
    }

    const isolatedGroupQuestionNumbers = new Set<number>()
    for (const group of section.questionGroups ?? []) {
      if (group.questionNumbers.length < 2) continue
      const badInGroup = group.questionNumbers.filter((n) => badQuestionNumbers.has(n))
      if (badInGroup.length >= Math.ceil(group.questionNumbers.length / 2)) {
        for (const n of group.questionNumbers) {
          isolatedGroupQuestionNumbers.add(n)
        }
        const groupQuestions = section.questions
          .filter((q) => group.questionNumbers.includes(q.number))
          .map((q) => toQuestionDraft(unitMeta.unitId, section, q))
        const groupCandidate: ProofreadCandidate = {
          kind: 'question-group',
          unitId: unitMeta.unitId,
          unitKind: section.kind,
          group: {
            groupId: `${unitMeta.unitId}:grp-${group.id}`,
            prompt: group.prompt,
            region: group.region
          },
          questions: groupQuestions
        }
        pushReview(section.id, {
          id: `${targetPaperId}:rev:${section.id}:group-${group.id}`,
          paperId: targetPaperId,
          unitId: unitMeta.unitId,
          unitLabel: unitMeta.unitLabel,
          kind: 'structure-warning',
          severity: 'review',
          scope: 'question-group',
          itemRef: `第 ${group.questionNumbers[0]}–${group.questionNumbers[group.questionNumbers.length - 1]} 题组`,
          reason: `题组内多题存在缺项或边界不清，已扩大隔离该题组，其余题组与正文仍可用。`,
          excerpt: group.prompt,
          region: group.region,
          sourcePdf: preview.source.fileName,
          sourceSha256: preview.source.sha256,
          sourcePath: preview.source.filePath,
          candidateJson: JSON.stringify(groupCandidate)
        })
      }
    }

    const keptQuestions: PdfPreviewSection['questions'] = []
    let sectionIsolatedQ = 0
    for (const q of section.questions) {
      if (isolatedGroupQuestionNumbers.has(q.number)) {
        sectionIsolatedQ += 1
        isolatedQuestionsTotal += 1
        continue
      }
      if (badQuestionNumbers.has(q.number)) {
        sectionIsolatedQ += 1
        isolatedQuestionsTotal += 1
        const primary = badQuestionAnomalies.get(q.number)?.[0]
        const questionCandidate: ProofreadCandidate = {
          kind: 'question',
          unitId: unitMeta.unitId,
          unitKind: section.kind,
          question: toQuestionDraft(unitMeta.unitId, section, q)
        }
        pushReview(section.id, {
          id: `${targetPaperId}:rev:${section.id}:q-${q.number}`,
          paperId: targetPaperId,
          unitId: unitMeta.unitId,
          unitLabel: unitMeta.unitLabel,
          kind: primary?.kind ?? 'missing-option',
          severity: primary?.severity ?? 'review',
          scope: 'question',
          itemRef: `第 ${q.number} 题`,
          reason: primary?.message ?? `第 ${q.number} 题结构不完整，已隔离待核对。`,
          excerpt: primary?.excerpt || q.stem || `第 ${q.number} 题`,
          region: primary?.region ?? q.region,
          sourcePdf: preview.source.fileName,
          sourceSha256: preview.source.sha256,
          sourcePath: preview.source.filePath,
          candidateJson: JSON.stringify(questionCandidate)
        })
      } else {
        keptQuestions.push(q)
      }
    }
    sectionIsolatedQuestionCount.set(section.id, sectionIsolatedQ)

    // 选词填空词库不全：隔离残缺词库，保留可靠正文与其他单元
    const incompleteWordBankAnomaly = anomalies.find((a) => a.kind === 'incomplete-word-bank')
    const keptWordBank = incompleteWordBankAnomaly ? [] : section.wordBank

    // 记录其余异常（缺失题号、跨页断词、词库不全、疑似混入、结构提示）
    for (const anomaly of anomalies) {
      if (anomaly.kind === 'missing-option') {
        // 已按单题记录过的不再重复
        const alreadyRecorded = section.questions.some((q) =>
          questionMentionedInAnomaly(anomaly, q.number)
        )
        if (alreadyRecorded) continue
      }
      const scope: PaperReviewScope =
        anomaly.kind === 'missing-question'
          ? 'question'
          : anomaly.kind === 'cross-page-hyphen'
            ? 'passage'
            : 'unit'
      let candidateJson: string | null = null
      if (anomaly.kind === 'cross-page-hyphen') {
        const passageCandidate: ProofreadCandidate = {
          kind: 'passage',
          unitId: unitMeta.unitId,
          unitKind: section.kind,
          articleId: unitMeta.articleId,
          paragraphs: section.paragraphs.map((p) => ({
            id: p.id,
            letter: p.letter,
            text: p.text,
            region: p.region
          }))
        }
        candidateJson = JSON.stringify(passageCandidate)
      } else if (anomaly.kind === 'incomplete-word-bank') {
        const wbCandidate: ProofreadCandidate = {
          kind: 'word-bank',
          unitId: unitMeta.unitId,
          unitKind: section.kind,
          wordBank: section.wordBank.map((w, idx) => ({
            itemId: `${unitMeta.unitId}:wb-${idx}`,
            letter: w.letter,
            word: w.word,
            column: w.column,
            region: w.region
          }))
        }
        candidateJson = JSON.stringify(wbCandidate)
      }
      pushReview(section.id, {
        id: `${targetPaperId}:rev:${anomaly.id}`,
        paperId: targetPaperId,
        unitId: unitMeta.unitId,
        unitLabel: unitMeta.unitLabel,
        kind: anomaly.kind,
        severity: anomaly.severity,
        scope,
        itemRef: anomaly.sectionLabel,
        reason: anomaly.message,
        excerpt: anomaly.excerpt || anomaly.sectionLabel,
        region: anomaly.region,
        sourcePdf: preview.source.fileName,
        sourceSha256: preview.source.sha256,
        sourcePath: preview.source.filePath,
        candidateJson
      })
    }

    const keptNumbers = new Set(keptQuestions.map((q) => q.number))
    const keptGroups = (section.questionGroups ?? [])
      .map((g) => ({
        ...g,
        questionNumbers: g.questionNumbers.filter((n) => keptNumbers.has(n))
      }))
      .filter((g) => g.questionNumbers.length > 0)

    const unitStatus =
      incompleteWordBankAnomaly || sectionIsolatedQ > 0 || anomalies.some((a) => a.severity === 'quarantine')
        ? 'needs-review'
        : 'reliable'

    reliableNonOmittedUnits += 1
    sanitizedSections.push({
      ...section,
      status: unitStatus,
      wordBank: keptWordBank,
      questionGroups: keptGroups,
      questions: keptQuestions
    })
  }

  // 已经通过人工校对解决（paper_proofread_log）的待核对项在重导/再解析时绝不再复活；
  // 同单元下其他尚未解决的待核对项照常保留，确保进度不丢失。
  const allReviewItems: PreparedReviewItem[] = []
  for (const list of sectionReviewItems.values()) {
    for (const item of list) {
      if (resolvedReviewIds.has(item.id)) continue
      allReviewItems.push(item)
    }
  }
  const existingExcerpts = new Set(allReviewItems.map((r) => `${r.region.page}:${r.excerpt}`))
  for (const block of preview.excludedBlocks) {
    if (block.disposition !== 'quarantined') continue
    const quarantineId = `${targetPaperId}:rev:quarantine:${block.id}`
    if (resolvedReviewIds.has(quarantineId)) continue
    const key = `${block.region.page}:${block.excerpt}`
    if (existingExcerpts.has(key)) continue
    existingExcerpts.add(key)
    allReviewItems.push({
      id: quarantineId,
      paperId: targetPaperId,
      unitId: null,
      unitLabel: '疑似混入内容',
      kind: 'suspected-answer-leak',
      severity: 'quarantine',
      scope: 'unit',
      itemRef: `第 ${block.region.page} 页`,
      reason: block.reason,
      excerpt: block.excerpt,
      region: block.region,
      sourcePdf: preview.source.fileName,
      sourceSha256: preview.source.sha256,
      sourcePath: preview.source.filePath
    })
  }

  // 主体无法确认：没有任何可靠可用单元
  if (reliableNonOmittedUnits === 0) {
    const planHash = sha256Json({ previewId, sha: preview.source.sha256, blocked: 'empty-body' })
    return {
      plan: {
        previewId,
        planHash,
        disposition: 'blocked',
        canConfirm: false,
        blockReason: '试卷主体内容均存在边界不清或结构异常，无法确认可靠正文，暂不导入。',
        paperId: targetPaperId,
        paperTitle: preview.paperTitle,
        existingPaperId: existingBySha?.id ?? existingById?.id ?? null,
        existingPaperTitle: existingBySha?.title ?? existingById?.title ?? null,
        existingSourceSha256: existingBySha?.source_sha256 ?? existingById?.source_sha256 ?? null,
        summary: {
          addedUnits: 0,
          addedArticles: 0,
          preservedUnits: 0,
          preservedArticles: 0,
          filledUnits: 0,
          filledArticles: 0,
          omittedUnits: sanitizedSections.filter((s) => s.status === 'omitted').length,
          isolatedQuestions: isolatedQuestionsTotal,
          isolatedUnits: isolatedUnitsTotal,
          reviewItemCount: allReviewItems.length,
          excludedCount,
          quarantinedCount
        },
        units: []
      },
      bundledPaper: null,
      articles: [],
      reviewItems: [],
      targetPaperId,
      existingUnitIds,
      existingArticleIds,
      deletedArticleIds
    }
  }

  // 4. 复用 buildBundledPaperFromPreview 生成与随包 21 套完全一致的章节/单元/题号结构
  const sanitizedPreview: PdfExamPreview = {
    ...preview,
    sections: sanitizedSections
  }
  const bundledPaper = buildBundledPaperFromPreview(sanitizedPreview, {
    paperId: targetPaperId,
    examType: preview.examType,
    examLabel: preview.examLabel,
    sessionKey: preview.sessionKey,
    sessionLabel: preview.sessionLabel,
    examYear,
    examMonth,
    examSet: preview.examSet,
    setLabel: preview.setLabel,
    sourcePdf: preview.source.fileName
  })

  // 被整单元隔离的阅读单元不写入 article 表（articleId 置空）
  const preparedArticles: PreparedArticle[] = []
  let articleOrdinal = 0
  for (let i = 0; i < bundledPaper.units.length; i++) {
    const unit = bundledPaper.units[i]!
    const sec = sanitizedSections[i]!
    if (isolatedSectionIds.has(sec.id)) {
      unit.articleId = null
      continue
    }
    if (unit.articleId !== null && (unit.unitKind === 'long_match' || unit.unitKind === 'careful_reading')) {
      preparedArticles.push(buildPreparedArticle(bundledPaper, unit, sec, articleOrdinal++))
    }
  }

  // 5. 逐单元计算新增 / 保留 / 补缺 / 省略 / 隔离汇总
  const isSameExistingPaper = existingBySha !== undefined
  const planUnits: PdfImportPlanUnit[] = []
  let addedUnits = 0
  let addedArticles = 0
  let preservedUnits = 0
  let preservedArticles = 0
  let filledUnits = 0
  let filledArticles = 0
  let omittedUnits = 0

  for (let i = 0; i < bundledPaper.units.length; i++) {
    const unit = bundledPaper.units[i]!
    const sec = sanitizedSections[i]!
    const isolated = isolatedSectionIds.has(sec.id)
    const revCount = (sectionReviewItems.get(sec.id) ?? []).length
    const isoQ = sectionIsolatedQuestionCount.get(sec.id) ?? 0

    if (isConflict) {
      planUnits.push({
        unitId: unit.id,
        label: unit.label,
        unitKind: unit.unitKind,
        action: 'preserve',
        reliableQuestionCount: unit.content.questions.length,
        isolatedQuestionCount: isoQ,
        reviewItemCount: revCount,
        note: '保留库中既有版本'
      })
      continue
    }

    if (isolated) {
      planUnits.push({
        unitId: unit.id,
        label: unit.label,
        unitKind: unit.unitKind,
        action: 'isolated',
        reliableQuestionCount: 0,
        isolatedQuestionCount: isoQ,
        reviewItemCount: revCount,
        note: '边界不清，整单元隔离待核对'
      })
      continue
    }

    const unitExists = existingUnitIds.has(unit.id)
    const articleDeleted = unit.articleId !== null && deletedArticleIds.has(unit.articleId)
    const articleExists = unit.articleId !== null && existingArticleIds.has(unit.articleId)

    if (isSameExistingPaper) {
      if (unitExists || articleDeleted) {
        preservedUnits += 1
        if (articleExists) preservedArticles += 1
        planUnits.push({
          unitId: unit.id,
          label: unit.label,
          unitKind: unit.unitKind,
          action: 'preserve',
          reliableQuestionCount: unit.content.questions.length,
          isolatedQuestionCount: isoQ,
          reviewItemCount: revCount,
          note: articleDeleted ? '曾主动删除，保持不复活' : '保留已有内容与进度'
        })
      } else {
        filledUnits += 1
        if (unit.articleId !== null && !articleExists) filledArticles += 1
        if (unit.status === 'omitted') omittedUnits += 1
        planUnits.push({
          unitId: unit.id,
          label: unit.label,
          unitKind: unit.unitKind,
          action: 'fill',
          reliableQuestionCount: unit.content.questions.length,
          isolatedQuestionCount: isoQ,
          reviewItemCount: revCount,
          note: '补齐缺失单元'
        })
      }
    } else {
      if (unit.status === 'omitted') {
        omittedUnits += 1
      }
      addedUnits += 1
      if (unit.articleId !== null) addedArticles += 1
      planUnits.push({
        unitId: unit.id,
        label: unit.label,
        unitKind: unit.unitKind,
        action: unit.status === 'omitted' ? 'omitted' : 'add',
        reliableQuestionCount: unit.content.questions.length,
        isolatedQuestionCount: isoQ,
        reviewItemCount: revCount,
        note:
          unit.status === 'omitted'
            ? '原卷省略，照常记录说明'
            : isoQ > 0
              ? `已隔离 ${isoQ} 道疑义题，其余可用`
              : revCount > 0
                ? `${revCount} 项留待核对`
                : null
      })
    }
  }

  let disposition: PdfImportDisposition
  let canConfirm: boolean
  let blockReason: string | null = null

  if (isConflict) {
    disposition = 'conflict'
    canConfirm = false
    blockReason = `资料库中已存在「${existingById!.title}」，但原件指纹不同（疑似不同版本）。为保护已有内容与收集记录，不按文件名或年月套号直接替换。`
  } else if (isSameExistingPaper) {
    if (filledUnits === 0 && filledArticles === 0) {
      disposition = 'duplicate'
      canConfirm = false
      blockReason = '相同原件已在文章库中完整存在，无需重复导入。'
    } else {
      disposition = 'fill-missing'
      canConfirm = true
    }
  } else {
    disposition = allReviewItems.length > 0 ? 'partial' : 'new'
    canConfirm = true
  }

  const summary: PdfImportPlanSummary = {
    addedUnits,
    addedArticles,
    preservedUnits: isConflict ? existingUnitIds.size : preservedUnits,
    preservedArticles: isConflict ? existingArticleIds.size : preservedArticles,
    filledUnits,
    filledArticles,
    omittedUnits,
    isolatedQuestions: isolatedQuestionsTotal,
    isolatedUnits: isolatedUnitsTotal,
    reviewItemCount: allReviewItems.length,
    excludedCount,
    quarantinedCount
  }

  // 把目标库当前状态纳入 planHash：确认前目标库一旦变动（新增/删除/换版），立即触发 stale 刷新
  const dbStateSignature = {
    existingBySha: existingBySha ?? null,
    existingById: existingById ?? null,
    existingUnits: existingUnitRows.map((r) => `${r.id}:${r.article_id ?? ''}:${r.content_sha256 ?? ''}`),
    deletedArticles: [...deletedArticleIds].sort()
  }
  const planHash = sha256Json({
    previewId,
    sourceSha256: preview.source.sha256,
    disposition,
    summary,
    dbStateSignature
  })

  // 整单元隔离的单元不写入 paper_unit，绝不进入正式计数、选词或搜索（其待核对项随卷保存在 paper_review_item）。
  const formalUnits = bundledPaper.units.filter((_, idx) => !isolatedSectionIds.has(sanitizedSections[idx]!.id))
  const finalBundledPaper: BundledPaper = {
    ...bundledPaper,
    units: formalUnits
  }

  return {
    plan: {
      previewId,
      planHash,
      disposition,
      canConfirm,
      blockReason,
      paperId: targetPaperId,
      paperTitle: bundledPaper.title,
      existingPaperId: existingBySha?.id ?? existingById?.id ?? null,
      existingPaperTitle: existingBySha?.title ?? existingById?.title ?? null,
      existingSourceSha256: existingBySha?.source_sha256 ?? existingById?.source_sha256 ?? null,
      summary,
      units: planUnits
    },
    bundledPaper: finalBundledPaper,
    articles: preparedArticles,
    reviewItems: allReviewItems,
    targetPaperId,
    existingUnitIds,
    existingArticleIds,
    deletedArticleIds
  }
}

export function planPdfImport(
  database: AppDatabase,
  preview: PdfExamPreview,
  previewId: string
): PdfImportPlan {
  return prepareImportPlan(database, preview, previewId).plan
}

function readFirstArticleId(database: AppDatabase, paperId: string): string | null {
  const row = database
    .prepare(
      `SELECT article_id FROM paper_unit
        WHERE paper_id = ? AND article_id IS NOT NULL
        ORDER BY ordinal ASC LIMIT 1`
    )
    .get(paperId) as { article_id: string } | undefined
  return row?.article_id ?? null
}

/**
 * 在单一 SQLite 事务中原子写入已确认的试卷、可靠文章、卷内单元与持久化待核对项。
 * - 若目标资料库状态已与确认前比对不一致，立即停止并返回 stale + 最新比对；
 * - 任何写入步骤失败时整笔事务自动回滚，绝不留下半截卷或冒充部分导入。
 */
export async function confirmPdfImport(
  database: AppDatabase,
  input: ConfirmPdfImportInput,
  hooks?: ConfirmPdfImportHooks
): Promise<PdfImportConfirmResult> {
  try {
    return database.transaction((): PdfImportConfirmResult => {
      const prepared = prepareImportPlan(database, input.preview, input.previewId)
      const { plan, bundledPaper, articles, reviewItems, existingUnitIds, existingArticleIds, deletedArticleIds } =
        prepared

      if (plan.planHash !== input.expectedPlanHash) {
        return {
          status: 'stale',
          reason: 'target-changed',
          message: '目标资料库在确认前已发生变化，已停止写入并刷新比对结果，请重新核对。',
          plan
        }
      }

      if (plan.disposition === 'conflict') {
        return {
          status: 'conflict',
          message: plan.blockReason ?? '存在同场次同套不同版本冲突，已保住已有内容。',
          existingPaperId: plan.existingPaperId ?? undefined,
          plan
        }
      }

      if (plan.disposition === 'blocked' || !bundledPaper) {
        return {
          status: 'blocked',
          message: plan.blockReason ?? '试卷主体无法确认，暂不导入。',
          plan
        }
      }

      if (plan.disposition === 'duplicate') {
        return {
          status: 'imported',
          paperId: bundledPaper.id,
          paperTitle: plan.existingPaperTitle ?? bundledPaper.title,
          firstArticleId: readFirstArticleId(database, bundledPaper.id),
          addedUnits: 0,
          addedArticles: 0,
          filledUnits: 0,
          filledArticles: 0,
          preservedUnits: plan.summary.preservedUnits,
          reviewItemCount: plan.summary.reviewItemCount,
          alreadyUpToDate: true
        }
      }

      // 1. 写入或补全 exam_paper（保留已有 title、last_opened_at、整卷阅读点）
      database
        .prepare(
          `INSERT INTO exam_paper (
             id, exam_type, exam_label, session_key, session_label,
             exam_year, exam_month, exam_set, set_label, title,
             source_pdf, source_sha256, source_path, page_count, content_sha256
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             source_path = COALESCE(excluded.source_path, exam_paper.source_path),
             page_count = COALESCE(excluded.page_count, exam_paper.page_count),
             content_sha256 = COALESCE(excluded.content_sha256, exam_paper.content_sha256)`
        )
        .run(
          bundledPaper.id,
          bundledPaper.examType,
          bundledPaper.examLabel,
          bundledPaper.sessionKey,
          bundledPaper.sessionLabel,
          bundledPaper.examYear,
          bundledPaper.examMonth,
          bundledPaper.examSet,
          bundledPaper.setLabel,
          bundledPaper.title,
          bundledPaper.source.pdf,
          bundledPaper.source.sha256,
          input.preview.source.filePath,
          bundledPaper.source.pages,
          bundledPaper.contentSha256
        )

      hooks?.afterPaperWrite?.()

      // 2. 写入新增/补缺的可靠阅读文章（绝不覆盖已有文章、不重置收集与阅读点、不复活已删文章）
      const insertArticle = database.prepare(
        `INSERT INTO article (
           id, title, kind, source_type, kind_label, session_key, session_label, set_label,
           exam_year, exam_month, exam_set, word_count, body_text, source_pdf,
           source_sha256, page_start, page_end, ordinal
         ) VALUES (?, ?, ?, 'exam', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      const insertParagraph = database.prepare(
        `INSERT INTO paragraph (article_id, id, ordinal, text, page_start, page_end)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      const insertSentence = database.prepare(
        `INSERT INTO sentence (article_id, paragraph_id, ordinal, text, char_start, char_end, page)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      const insertAnnotation = database.prepare(
        `INSERT INTO annotation (
           article_id, paragraph_id, sentence_ordinal, ordinal, surface, gloss, char_start, char_end
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )

      for (const article of articles) {
        if (existingArticleIds.has(article.id) || deletedArticleIds.has(article.id)) {
          continue
        }
        insertArticle.run(
          article.id,
          article.title,
          article.kind,
          article.kindLabel,
          article.sessionKey,
          article.sessionLabel,
          article.setLabel,
          article.examYear,
          article.examMonth,
          article.examSet,
          article.wordCount,
          article.bodyText,
          article.sourcePdf,
          article.sourceSha256,
          article.pageStart,
          article.pageEnd,
          article.ordinal
        )
        for (const para of article.paragraphs) {
          insertParagraph.run(
            article.id,
            para.id,
            para.ordinal,
            para.text,
            para.pageStart,
            para.pageEnd
          )
          for (const sentence of para.sentences) {
            insertSentence.run(
              article.id,
              para.id,
              sentence.ordinal,
              sentence.text,
              sentence.start,
              sentence.end,
              sentence.page
            )
          }
          for (const ann of para.annotations) {
            insertAnnotation.run(
              article.id,
              para.id,
              ann.sentenceOrdinal,
              ann.ordinal,
              ann.surface,
              ann.gloss,
              ann.start,
              ann.end
            )
          }
        }
      }

      // 3. 写入新增/补缺的卷内单元（保留已有单元与人工修正）
      const insertUnit = database.prepare(
        `INSERT INTO paper_unit (
           id, paper_id, unit_kind, part_label, label, status, ordinal,
           article_id, page_start, page_end, region_json, content_json, content_sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const unit of bundledPaper.units) {
        if (existingUnitIds.has(unit.id)) {
          continue
        }
        if (unit.articleId !== null && deletedArticleIds.has(unit.articleId)) {
          continue
        }
        insertUnit.run(
          unit.id,
          bundledPaper.id,
          unit.unitKind,
          unit.partLabel,
          unit.label,
          unit.status,
          unit.ordinal,
          unit.articleId,
          unit.pageStart,
          unit.pageEnd,
          JSON.stringify(unit.region),
          JSON.stringify(unit.content),
          unit.contentSha256
        )
      }

      // 4. 持久化随卷待核对项（重启后可直接回到对应原页与核对依据）
      const insertReview = database.prepare(
        `INSERT OR REPLACE INTO paper_review_item (
           id, paper_id, unit_id, unit_label, kind, severity, scope,
           item_ref, reason, excerpt, region_json, source_pdf, source_sha256, source_path, candidate_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const item of reviewItems) {
        insertReview.run(
          item.id,
          bundledPaper.id,
          item.unitId,
          item.unitLabel,
          item.kind,
          item.severity,
          item.scope,
          item.itemRef,
          item.reason,
          item.excerpt,
          JSON.stringify(item.region),
          item.sourcePdf,
          item.sourceSha256,
          item.sourcePath,
          item.candidateJson ?? null
        )
      }

      return {
        status: 'imported',
        paperId: bundledPaper.id,
        paperTitle: bundledPaper.title,
        firstArticleId: readFirstArticleId(database, bundledPaper.id),
        addedUnits: plan.summary.addedUnits,
        addedArticles: plan.summary.addedArticles,
        filledUnits: plan.summary.filledUnits,
        filledArticles: plan.summary.filledArticles,
        preservedUnits: plan.summary.preservedUnits,
        reviewItemCount: reviewItems.length,
        alreadyUpToDate: false
      }
    })()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      status: 'failed',
      message: `写入本机资料库失败，已整体回滚：${detail}`
    }
  }
}
