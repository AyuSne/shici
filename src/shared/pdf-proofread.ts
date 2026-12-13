import type {
  PaperReviewItem,
  PaperReviewScope,
  PaperUnitKind,
  PaperUnitQuestionGroup
} from './paper'
import type { EntryRelinkReason } from './entries'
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

/**
 * 本次校对会碰到的一处已有学习记录：能唯一可靠对应时提交后自动接到新位置，
 * 否则连同旧文、词形、范围与旧版出处一起保留为「待重新关联」。
 */
export type ProofreadRelocation = {
  id: string
  entryId: string
  entryMainForm: string
  kind: 'sentence' | 'paper'
  surface: string
  /** 旧出处的完整文字。 */
  snapshot: string
  /** 旧出处的说明：篇名 · 段落句序，或卷面 · 单元 · 题目与选项。 */
  sourceLabel: string
  action: 'relocate' | 'pending'
  reason: EntryRelinkReason | null
  message: string | null
}

export type ProofreadImpactReport = {
  valid: boolean
  validationIssues: ProofreadValidationIssue[]
  diffs: ProofreadDiffEntry[]
  /** 触及已有已收集正文原句的数量；不等于总数，卷面出处在下面另计。 */
  affectedSentenceCount: number
  /** 触及已有卷面出处的数量（选项、题干、词库项、说明与给定句）。 */
  affectedPaperCount: number
  affectedEntries: string[]
  /** 有记录被触及；提交时按唯一可靠对应自动迁移，其余保留待重新关联。 */
  requiresSafeRevision: boolean
  safeRevisionReason: string | null
  /** 提交前用于发现「预览之后资料又变了」的版本指纹；尚未落库的预览阶段为 null。 */
  revisionHash: string | null
  /** 逐条说明哪些记录会被接到新位置、哪些会保留待重新关联。 */
  relocations: ProofreadRelocation[]
  relocatedCount: number
  pendingCount: number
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
  /** 预览时拿到的版本指纹；确认前资料变化时拒绝写入并刷新影响。 */
  expectedRevisionHash?: string
}

export type PaperReviewApplyResult =
  | {
      status: 'applied'
      paperId: string
      unitId: string
      remainingReviewCount: number
      resolvedSummary: string
      /** 自动接到新位置的已有记录数。 */
      relocatedCount: number
      /** 保留为待重新关联的记录数。 */
      pendingCount: number
    }
  | {
      status: 'stale'
      message: string
      impact: ProofreadImpactReport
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

/**
 * 导入后主动校对任意单元：不依赖待核对项，直接按单元读出当前正式内容。
 * 提交前同样先看差异与影响，再用版本指纹防止「预览之后资料又变了」。
 */
export type PaperUnitProofreadLoadRequest = {
  paperId: string
  unitId: string
}

export type PaperUnitProofreadContext = {
  paperId: string
  paperTitle: string
  unit: {
    unitId: string
    unitKind: PaperUnitKind
    label: string
    partLabel: string
    ordinal: number
    status: string
    pageStart: number | null
  }
  source: PdfSourceIdentity | null
  candidate: ProofreadCandidate
  units: ProofreadUnitChoice[]
  revisionHash: string
  /** 这一卷当前的来源版本号；旧版出处据此说明。 */
  sourceVersion: number | null
}

export type PaperUnitProofreadPreviewRequest = {
  paperId: string
  unitId: string
  candidate: ProofreadCandidate
}

export type PaperUnitProofreadApplyRequest = {
  paperId: string
  unitId: string
  candidate: ProofreadCandidate
  expectedRevisionHash?: string
}
