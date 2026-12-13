/**
 * 本机四六级 PDF 离线识别与安全预览的跨层类型。
 * 预览阶段只读用户选定的本地文件，不写入任何正式学习资料。
 */

/** 原页上的归一化矩形区域（0–1，左上角为原点），供预览与原卷对照复用。 */
export type PdfPageRegion = {
  /** 1-based 页码。 */
  page: number
  x: number
  y: number
  width: number
  height: number
  label?: string
}

/** 经主进程核验过的源文件身份，供后续原卷对照与导入复用。 */
export type PdfSourceIdentity = {
  sha256: string
  fileName: string
  filePath: string
  fileSize: number
  mtimeMs: number
  pageCount: number
  /** verified-sample: 命中首批 21 份已验证样本；compatible: 仅结构兼容的同版式文件。 */
  compatibility: 'verified-sample' | 'compatible'
  /** 命中已验证样本时的标识（如 cet6-2026-06-s1）；仅结构兼容时为 null。 */
  verifiedSampleKey: string | null
}

export type PdfExamType = 'cet4' | 'cet6' | 'unknown'

export type PdfSectionStatus = 'reliable' | 'omitted' | 'needs-review'

export type PdfAnomalyKind =
  | 'cross-page-hyphen'
  | 'missing-question'
  | 'missing-option'
  | 'incomplete-word-bank'
  | 'structure-warning'
  | 'suspected-answer-leak'

export type PdfPreviewAnomaly = {
  id: string
  kind: PdfAnomalyKind
  severity: 'review' | 'quarantine'
  sectionId: string
  sectionLabel: string
  message: string
  excerpt: string
  region: PdfPageRegion
}

export type PdfExcludedDisposition = 'excluded' | 'quarantined'

export type PdfExcludedCategory =
  | 'answer-key'
  | 'explanation'
  | 'model-essay'
  | 'reference-translation'
  | 'listening-script'
  | 'suspected-inline-answer'

/** 排除项与疑似混入隔离项：绝不进入可收录内容或摘要，且不提供一键放行。 */
export type PdfExcludedBlock = {
  id: string
  disposition: PdfExcludedDisposition
  category: PdfExcludedCategory
  reason: string
  excerpt: string
  region: PdfPageRegion
}

export type PdfPreviewAnnotation = {
  surface: string
  gloss: string
}

export type PdfCrossPageJoin = {
  joinedWord: string
  region: PdfPageRegion
}

export type PdfPreviewParagraph = {
  id: string
  letter: string | null
  text: string
  annotations: PdfPreviewAnnotation[]
  region: PdfPageRegion
  crossPageJoins: PdfCrossPageJoin[]
}

export type PdfPreviewWordBankItem = {
  letter: string
  word: string
  column: number
  region: PdfPageRegion
}

export type PdfPreviewOption = {
  /** 稳定选项标识，不依赖题号单独辨认。 */
  optionId?: string
  letter: string
  text: string
  region: PdfPageRegion
}

export type PdfPreviewQuestionGroup = {
  id: string
  prompt: string
  questionNumbers: number[]
  region: PdfPageRegion
}

export type PdfPreviewQuestion = {
  /** 稳定题目标识，不靠题号单独辨认。 */
  itemId?: string
  number: number
  stem: string
  layout: 'single-column' | 'double-column' | 'statement'
  options: PdfPreviewOption[]
  status: 'reliable' | 'needs-review'
  region: PdfPageRegion
}

export type PdfSectionKind =
  | 'writing'
  | 'listening'
  | 'banked_cloze'
  | 'long_match'
  | 'careful_reading'
  | 'translation'

export type PdfPreviewSection = {
  id: string
  kind: PdfSectionKind
  partLabel: string
  title: string
  status: PdfSectionStatus
  itemCount: number
  itemCountLabel: string
  pageRange: string
  region: PdfPageRegion
  directions: string | null
  /** 听力明确省略时的原卷说明，不是错误。 */
  omissionNotice: string | null
  /** 作文给定首句/题面提示（保留可见，不误判为范文）。 */
  givenSentence: string | null
  /** 翻译题中文原题（保留可见，不误判为参考译文）。 */
  chinesePassage: string | null
  passageTitle: string | null
  paragraphs: PdfPreviewParagraph[]
  wordBank: PdfPreviewWordBankItem[]
  /** 听力或阅读内的题组说明（如 Questions 1 to 4 are based on...）。 */
  questionGroups?: PdfPreviewQuestionGroup[]
  questions: PdfPreviewQuestion[]
}

export type PdfPreviewSummaryCounts = {
  reliableSections: number
  omittedSections: number
  needsReviewSections: number
  anomalyCount: number
  excludedCount: number
  quarantinedCount: number
  questionCount: number
}

export type PdfExamPreview = {
  source: PdfSourceIdentity
  examType: PdfExamType
  examLabel: string
  sessionKey: string | null
  sessionLabel: string
  examSet: number | null
  setLabel: string
  paperTitle: string
  /** 正常结构仅提示「未发现明显异常」，不承诺逐字正确。 */
  statusBanner: string
  hasAnomalies: boolean
  counts: PdfPreviewSummaryCounts
  sections: PdfPreviewSection[]
  anomalies: PdfPreviewAnomaly[]
  excludedBlocks: PdfExcludedBlock[]
}

export type PdfRejectReason =
  | 'unopenable'
  | 'corrupted'
  | 'scanned-image-only'
  | 'unrecognized-structure'

export type PdfPickFileResult =
  | { status: 'picked'; filePath: string; fileName: string }
  | { status: 'cancelled' }

export type PdfPreviewStartRequest = {
  requestId: string
  filePath: string
}

export type PdfPreviewStartResult =
  | { status: 'ready'; requestId: string; previewId?: string; preview: PdfExamPreview }
  | {
      status: 'rejected'
      requestId: string
      fileName: string
      filePath: string
      reason: PdfRejectReason
      message: string
      detail?: string
    }
  | { status: 'cancelled'; requestId: string }

export type PdfPreviewCancelRequest = {
  requestId: string
}

export type PdfPreviewCancelResult = {
  cancelled: boolean
}

export type PdfReadBytesRequest = {
  filePath: string
  expectedSha256: string
}

export type PdfReadBytesResult =
  | { status: 'ok'; bytes: Uint8Array }
  | { status: 'mismatch' | 'missing' | 'unauthorized' | 'error'; message: string }

/** 导入前与现有资料库比对后的处置类型。 */
export type PdfImportDisposition =
  | 'new'
  | 'partial'
  | 'fill-missing'
  | 'new-version'
  | 'duplicate'
  | 'conflict'
  | 'blocked'

export type PdfImportUnitAction =
  | 'add'
  | 'preserve'
  | 'fill'
  | 'update'
  | 'omitted'
  | 'isolated'

export type PdfImportPlanUnit = {
  unitId: string
  label: string
  unitKind: PdfSectionKind
  action: PdfImportUnitAction
  reliableQuestionCount: number
  isolatedQuestionCount: number
  reviewItemCount: number
  note: string | null
}

export type PdfImportPlanSummary = {
  addedUnits: number
  addedArticles: number
  preservedUnits: number
  preservedArticles: number
  filledUnits: number
  filledArticles: number
  /** 同卷另一版本里文字确有变化、会按新版写入的单元数。 */
  changedUnits: number
  /** 会被本次提交触及的已有收集记录数（正文原句与卷面出处）。 */
  affectedCount: number
  /** 其中能唯一可靠对应、会自动接到新位置的记录数。 */
  relocatedCount: number
  /** 其中接不上、提交后保留为待重新关联的记录数。 */
  pendingCount: number
  omittedUnits: number
  isolatedQuestions: number
  isolatedUnits: number
  reviewItemCount: number
  excludedCount: number
  quarantinedCount: number
}

/** 同卷另一版本与库中内容的差异：只说哪一段变了，便于提交前核对。 */
export type PdfImportPlanChange = {
  unitId: string
  label: string
  kind: 'text' | 'questions' | 'word-bank' | 'directions'
  summary: string
}

/** 本次换版会触及的一处已有学习记录，以及它能自动接上还是留待手动重新关联。 */
export type PdfImportPlanAffected = {
  unitId: string
  entryMainForm: string
  surface: string
  sourceLabel: string
  kind: 'sentence' | 'paper'
  action: 'relocate' | 'pending'
  reason: string | null
}

/** 确认导入前的比对计划：向用户明确展示新增、保留、补缺、待核对与冲突范围。 */
export type PdfImportPlan = {
  previewId: string
  planHash: string
  disposition: PdfImportDisposition
  canConfirm: boolean
  blockReason: string | null
  paperId: string | null
  paperTitle: string
  existingPaperId: string | null
  existingPaperTitle: string | null
  existingSourceSha256: string | null
  summary: PdfImportPlanSummary
  units: PdfImportPlanUnit[]
  /** 同卷另一版本里与库中不同的单元；仅 new-version 时有内容。 */
  changes: PdfImportPlanChange[]
  /** 会被触及的已有收集记录；仅 new-version 时有内容。 */
  affected: PdfImportPlanAffected[]
}

export type PdfImportPlanRequest = {
  previewId: string
}

export type PdfImportPlanResult =
  | { status: 'ready'; plan: PdfImportPlan }
  | { status: 'stale'; reason: 'preview-changed' | 'source-changed'; message: string }

export type PdfImportConfirmRequest = {
  previewId: string
  expectedPlanHash: string
}

export type PdfImportConfirmResult =
  | {
      status: 'imported'
      paperId: string
      paperTitle: string
      firstArticleId: string | null
      addedUnits: number
      addedArticles: number
      filledUnits: number
      filledArticles: number
      changedUnits: number
      preservedUnits: number
      reviewItemCount: number
      relocatedCount: number
      pendingCount: number
      alreadyUpToDate: boolean
    }
  | {
      status: 'stale'
      reason: 'preview-changed' | 'source-changed' | 'target-changed'
      message: string
      plan?: PdfImportPlan
    }
  | {
      status: 'conflict' | 'blocked' | 'in-progress' | 'failed'
      message: string
      existingPaperId?: string
      plan?: PdfImportPlan
    }
