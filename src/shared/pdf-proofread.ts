import type {
  PaperReviewItem,
  PaperReviewScope,
  PaperUnitKind,
  PaperUnitQuestionGroup
} from './paper'
import type {
  PdfExamPreview,
  PdfImportPlan,
  PdfPageRegion,
  PdfSourceIdentity
} from './pdf-preview'

/**
 * 原页校对与补回待核对内容的跨层类型。
 * 覆盖两个入口：
 * 1. 确认导入前：在安全预览中就地校对候选章节或异常项，再进入导入比对；
 * 2. 导入并重启后：从随卷持久化的待核对项回到原页校对，经结构再校验与影响预览后原位补回。
 */

export type ProofreadParagraphDraft = {
  id: string
  letter: string | null
  text: string
  region: PdfPageRegion
}

export type ProofreadOptionDraft = {
  optionId: string
  letter: string
  text: string
  region: PdfPageRegion
}

export type ProofreadQuestionDraft = {
  itemId: string
  number: number
  stem: string
  layout: 'single-column' | 'double-column' | 'statement'
  options: ProofreadOptionDraft[]
  /** 题目归属的目标单元 ID（支持跨单元纠正题号误归属）。 */
  targetUnitId: string
  /** 题目归属的目标题组 ID（无题组时为 null）。 */
  targetGroupId: string | null
  region: PdfPageRegion
}

export type ProofreadWordBankDraft = {
  itemId: string
  letter: string
  word: string
  column: number
  region: PdfPageRegion
}

export type ProofreadCandidate =
  | {
      kind: 'question'
      unitId: string
      unitKind: PaperUnitKind
      question: ProofreadQuestionDraft
    }
  | {
      kind: 'question-group'
      unitId: string
      unitKind: PaperUnitKind
      group: {
        groupId: string
        prompt: string
        region: PdfPageRegion
      }
      questions: ProofreadQuestionDraft[]
    }
  | {
      kind: 'passage'
      unitId: string
      unitKind: PaperUnitKind
      articleId: string | null
      paragraphs: ProofreadParagraphDraft[]
    }
  | {
      kind: 'word-bank'
      unitId: string
      unitKind: PaperUnitKind
      wordBank: ProofreadWordBankDraft[]
    }
  | {
      kind: 'unit'
      unitId: string
      unitKind: PaperUnitKind
      articleId: string | null
      directions: string | null
      omissionNotice: string | null
      givenSentence: string | null
      chinesePassage: string | null
      passageTitle: string | null
      paragraphs: ProofreadParagraphDraft[]
      wordBank: ProofreadWordBankDraft[]
      questions: ProofreadQuestionDraft[]
    }

export type ProofreadUnitChoice = {
  unitId: string
  unitKind: PaperUnitKind
  label: string
  groups: Pick<PaperUnitQuestionGroup, 'groupId' | 'prompt' | 'questionNumbers'>[]
}

export type ProofreadDiffEntry = {
  kind: 'added' | 'removed' | 'changed' | 'moved'
  label: string
  before?: string
  after?: string
}

export type ProofreadValidationIssue = {
  code:
    | 'answer-leak'
    | 'invalid-question-number'
    | 'missing-options'
    | 'duplicate-option-letter'
    | 'empty-option-text'
    | 'empty-stem'
    | 'empty-passage'
    | 'invalid-word-bank'
    | 'invalid-target-unit'
    | 'empty-unit'
  message: string
}

export type ProofreadImpactReport = {
  valid: boolean
  validationIssues: ProofreadValidationIssue[]
  diffs: ProofreadDiffEntry[]
  /** 触及已有已收集原句的数量；大于 0 时须转入安全修订流程，在能力可用前禁止覆盖。 */
  affectedSentenceCount: number
  affectedEntries: string[]
  requiresSafeRevision: boolean
  safeRevisionReason: string | null
  targetUnitId: string
  targetUnitLabel: string
  canApply: boolean
}

export type PaperProofreadLogEntry = {
  id: string
  paperId: string
  unitId: string | null
  reviewItemId: string | null
  scope: PaperReviewScope
  targetRef: string
  summary: string
  createdAt: string
}

/** 导入后回到已保存待核对项时的完整校对上下文。 */
export type PaperReviewProofreadContext = {
  paperId: string
  paperTitle: string
  reviewItem: PaperReviewItem
  source: PdfSourceIdentity | null
  candidate: ProofreadCandidate
  units: ProofreadUnitChoice[]
  logs: PaperProofreadLogEntry[]
}

export type PdfPreviewProofreadPreviewRequest = {
  previewId: string
  sectionId: string
  candidate: ProofreadCandidate
}

export type PdfPreviewProofreadPreviewResult =
  | { status: 'ready'; impact: ProofreadImpactReport }
  | { status: 'stale'; message: string }

export type PdfPreviewProofreadApplyRequest = {
  previewId: string
  sectionId: string
  candidate: ProofreadCandidate
}

export type PdfPreviewProofreadApplyResult =
  | { status: 'applied'; preview: PdfExamPreview; plan: PdfImportPlan }
  | { status: 'blocked'; message: string; impact: ProofreadImpactReport }
  | { status: 'stale'; message: string }

export type PaperReviewLoadRequest = {
  paperId: string
  reviewItemId: string
}

export type PaperReviewPreviewRequest = {
  paperId: string
  reviewItemId: string
  candidate: ProofreadCandidate
}

export type PaperReviewPreviewResult =
  | { status: 'ready'; impact: ProofreadImpactReport }
  | { status: 'missing'; message: string }

export type PaperReviewApplyRequest = {
  paperId: string
  reviewItemId: string
  candidate: ProofreadCandidate
}

export type PaperReviewApplyResult =
  | {
      status: 'applied'
      paperId: string
      unitId: string
      remainingReviewCount: number
      resolvedSummary: string
    }
  | {
      status: 'blocked'
      message: string
      impact: ProofreadImpactReport
    }
  | {
      status: 'missing' | 'failed'
      message: string
    }

export type PaperReviewRelocateSourceRequest = {
  paperId: string
}

export type PaperReviewRelocateSourceResult =
  | { status: 'relocated'; filePath: string; fileName: string }
  | { status: 'cancelled' }
  | { status: 'mismatch' | 'missing' | 'error'; message: string }
