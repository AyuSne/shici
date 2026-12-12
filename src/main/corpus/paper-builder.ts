import { createHash } from 'node:crypto'
import type {
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitOption,
  PaperUnitParagraph,
  PaperUnitQuestion,
  PaperUnitQuestionGroup,
  PaperUnitStatus,
  PaperUnitWordBankItem
} from '../../shared/paper'
import type { PdfExamPreview, PdfPageRegion, PdfPreviewSection } from '../../shared/pdf-preview'

export type BundledPaperUnit = {
  id: string
  ordinal: number
  unitKind: PaperUnitKind
  partLabel: string
  label: string
  status: PaperUnitStatus
  articleId: string | null
  pageStart: number | null
  pageEnd: number | null
  region: PdfPageRegion
  contentSha256: string
  content: PaperUnitContent
}

export type BundledPaper = {
  schema: 1
  id: string
  examType: string
  examLabel: string
  sessionKey: string
  sessionLabel: string
  examYear: number
  examMonth: number
  examSet: number
  setLabel: string
  title: string
  source: {
    pdf: string
    sha256: string
    pages: number
  }
  contentSha256: string
  units: BundledPaperUnit[]
}

export type BundledPaperManifestEntry = {
  id: string
  file: string
  examType: string
  examLabel: string
  sessionKey: string
  sessionLabel: string
  examYear: number
  examMonth: number
  examSet: number
  setLabel: string
  title: string
  sourcePdf: string
  sha256: string
  pages: number
  unitCount: number
  questionCount: number
  contentSha256: string
}

export type BundledPaperManifest = {
  schema: 1
  papers: BundledPaperManifestEntry[]
}

function sha256OfJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function parsePageBounds(pageRange: string, fallbackPage: number): {
  pageStart: number
  pageEnd: number
} {
  const nums = pageRange.match(/\d+/g)?.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0) ?? []
  if (nums.length >= 2) {
    return { pageStart: nums[0]!, pageEnd: nums[nums.length - 1]! }
  }
  if (nums.length === 1) {
    return { pageStart: nums[0]!, pageEnd: nums[0]! }
  }
  return { pageStart: fallbackPage, pageEnd: fallbackPage }
}

export function deriveUnitIdentity(
  paperId: string,
  section: PdfPreviewSection,
  carefulIndex: number
): { unitId: string; articleId: string | null; label: string } {
  if (section.kind === 'writing') {
    return { unitId: `${paperId}-writing`, articleId: null, label: '写作' }
  }
  if (section.kind === 'listening') {
    if (section.status === 'omitted') {
      return { unitId: `${paperId}-listening`, articleId: null, label: '听力（原卷省略）' }
    }
    const secMatch = section.id.match(/^part-2-section-([a-z])$/i)
    if (secMatch) {
      const letter = secMatch[1]!.toUpperCase()
      return {
        unitId: `${paperId}-listening-${letter.toLowerCase()}`,
        articleId: null,
        label: `听力 Section ${letter}`
      }
    }
    return { unitId: `${paperId}-listening`, articleId: null, label: '听力' }
  }
  if (section.kind === 'banked_cloze') {
    return { unitId: `${paperId}-cloze`, articleId: null, label: '选词填空' }
  }
  if (section.kind === 'long_match') {
    const articleId = `${paperId}-b`
    return { unitId: articleId, articleId, label: '长篇匹配' }
  }
  if (section.kind === 'careful_reading') {
    const articleId = `${paperId}-c${carefulIndex}`
    const passageLabel =
      carefulIndex === 1
        ? '仔细阅读 Passage One'
        : carefulIndex === 2
          ? '仔细阅读 Passage Two'
          : section.title
    return { unitId: articleId, articleId, label: passageLabel }
  }
  return { unitId: `${paperId}-translation`, articleId: null, label: '翻译' }
}

/**
 * 把共享解析器产出的 PdfExamPreview 转为落库/随包共用的标准化整卷结构。
 * - 长篇匹配与仔细阅读的干净正文保留在既有 article/paragraph/sentence 中，不复制正文；
 * - 所有题型（含写作、听力各 Section/省略说明、选词填空、长篇匹配题、仔细阅读题、翻译）
 *   共用同一套 unit + region + itemId 规则，题目绝不靠题号单独辨认。
 */
export function buildBundledPaperFromPreview(
  preview: PdfExamPreview,
  identity: {
    paperId: string
    examType: string
    examLabel: string
    sessionKey: string
    sessionLabel: string
    examYear: number
    examMonth: number
    examSet: number
    setLabel: string
    sourcePdf: string
  }
): BundledPaper {
  let carefulIndex = 0
  const units: BundledPaperUnit[] = []

  for (let ordinal = 0; ordinal < preview.sections.length; ordinal++) {
    const section = preview.sections[ordinal]!
    if (section.kind === 'careful_reading') {
      carefulIndex += 1
    }
    const { unitId, articleId, label } = deriveUnitIdentity(
      identity.paperId,
      section,
      carefulIndex
    )
    const { pageStart, pageEnd } = parsePageBounds(section.pageRange, section.region.page)

    const questions: PaperUnitQuestion[] = section.questions.map((q, idx) => {
      const itemId = `${unitId}:q-${idx + 1}`
      const options: PaperUnitOption[] = q.options.map((opt) => ({
        optionId: `${itemId}:${opt.letter}`,
        letter: opt.letter,
        text: opt.text,
        region: opt.region
      }))
      return {
        itemId,
        number: q.number,
        stem: q.stem,
        layout: q.layout,
        status: q.status,
        options,
        region: q.region
      }
    })

    const itemIdByNumber = new Map<number, string>()
    for (const q of questions) {
      if (!itemIdByNumber.has(q.number)) {
        itemIdByNumber.set(q.number, q.itemId)
      }
    }

    const questionGroups: PaperUnitQuestionGroup[] = (section.questionGroups ?? []).map(
      (g, idx) => ({
        groupId: `${unitId}:g-${idx + 1}`,
        prompt: g.prompt,
        questionItemIds: g.questionNumbers
          .map((n) => itemIdByNumber.get(n))
          .filter((id): id is string => id !== undefined),
        questionNumbers: [...g.questionNumbers],
        region: g.region
      })
    )

    const wordBank: PaperUnitWordBankItem[] = section.wordBank.map((item) => ({
      itemId: `${unitId}:wb-${item.letter}`,
      letter: item.letter,
      word: item.word,
      column: item.column,
      region: item.region
    }))

    // 阅读文章（long_match / careful_reading）的正文留在 article 表，不在 unit content 里复制正文。
    const paragraphs: PaperUnitParagraph[] =
      articleId !== null
        ? []
        : section.paragraphs.map((p) => ({
            id: p.id,
            letter: p.letter,
            text: p.text,
            region: p.region
          }))

    const content: PaperUnitContent = {
      directions: section.directions,
      omissionNotice: section.omissionNotice,
      givenSentence: section.givenSentence,
      chinesePassage: section.chinesePassage,
      passageTitle: section.passageTitle,
      paragraphs,
      wordBank,
      questionGroups,
      questions
    }

    units.push({
      id: unitId,
      ordinal,
      unitKind: section.kind,
      partLabel: section.partLabel,
      label,
      status: section.status,
      articleId,
      pageStart,
      pageEnd,
      region: section.region,
      contentSha256: sha256OfJson(content),
      content
    })
  }

  const title = `${identity.examLabel} · ${identity.sessionLabel} · ${identity.setLabel}`
  const paperCore = {
    id: identity.paperId,
    examType: identity.examType,
    examLabel: identity.examLabel,
    sessionKey: identity.sessionKey,
    sessionLabel: identity.sessionLabel,
    examYear: identity.examYear,
    examMonth: identity.examMonth,
    examSet: identity.examSet,
    setLabel: identity.setLabel,
    title,
    source: {
      pdf: identity.sourcePdf,
      sha256: preview.source.sha256,
      pages: preview.source.pageCount
    },
    units
  }

  return {
    schema: 1,
    ...paperCore,
    contentSha256: sha256OfJson(units)
  }
}
