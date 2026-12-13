import type { PaperCollectionMark } from './entries'
import type { PaperDetail } from './library'
import type { PdfAnomalyKind, PdfPageRegion } from './pdf-preview'

/**
 * 完整试卷的单元与题面结构。
 * 随包内置 21 套六级试卷与后续本机导入的四六级试卷共用同一套数据结构与来源位置规则。
 */

export type PaperReviewScope = 'question' | 'question-group' | 'unit' | 'passage'

/** 随卷持久化的待核对项：重启后可直接回到对应原页与核对依据，绝不进入正式正文、选词、计数或搜索。 */
export type PaperReviewItem = {
  id: string
  paperId: string
  unitId: string | null
  unitLabel: string
  kind: PdfAnomalyKind | 'excluded'
  severity: 'review' | 'quarantine'
  scope: PaperReviewScope
  itemRef: string | null
  reason: string
  excerpt: string
  region: PdfPageRegion
  sourcePdf: string
  sourceSha256: string
  sourcePath: string | null
  createdAt: string
}

export type PaperUnitKind =
  | 'writing'
  | 'listening'
  | 'banked_cloze'
  | 'long_match'
  | 'careful_reading'
  | 'translation'

export type PaperUnitStatus = 'reliable' | 'omitted' | 'needs-review'

export type PaperUnitOption = {
  /** 稳定选项标识，不靠题号单独辨认。 */
  optionId: string
  letter: string
  text: string
  region: PdfPageRegion
}

export type PaperUnitQuestionGroup = {
  groupId: string
  prompt: string
  questionItemIds: string[]
  questionNumbers: number[]
  region: PdfPageRegion
}

export type PaperUnitQuestion = {
  /** 稳定题目标识，不靠题号单独辨认。 */
  itemId: string
  number: number
  /** 听力选项题在原卷无书面题干时为空串，绝不补造口述题干。 */
  stem: string
  layout: 'single-column' | 'double-column' | 'statement'
  status: 'reliable' | 'needs-review'
  options: PaperUnitOption[]
  region: PdfPageRegion
}

export type PaperUnitWordBankItem = {
  itemId: string
  letter: string
  word: string
  column: number
  region: PdfPageRegion
}

export type PaperUnitParagraph = {
  id: string
  letter: string | null
  text: string
  region: PdfPageRegion
}

/**
 * 单元题面负载：
 * - writing / listening / banked_cloze / translation：完整题面都存在此处（articleId 为 null）
 * - long_match / careful_reading：干净正文留在 article/paragraph/sentence，此处只放
 *   directions / passageTitle / questionGroups / questions，避免复制正文或把题目混入单篇阅读。
 */
export type PaperUnitContent = {
  directions: string | null
  omissionNotice: string | null
  givenSentence: string | null
  chinesePassage: string | null
  passageTitle: string | null
  /** 仅用于非独立文章单元（如选词填空、写作材料）的正文段落；阅读文章正文保存在 article 表。 */
  paragraphs: PaperUnitParagraph[]
  wordBank: PaperUnitWordBankItem[]
  questionGroups: PaperUnitQuestionGroup[]
  questions: PaperUnitQuestion[]
}

/**
 * 原卷对照需要的试卷身份与原件引用：直接取 `PaperDetail` 里定位要用的字段，
 * 不另外维护一份同名结构。`sourcePath` 为空表示这套卷没记录本机原件
 * （随包整卷即是如此），仍然可读已保存内容。
 */
export type PaperSourceRef = Pick<
  PaperDetail,
  | 'id'
  | 'title'
  | 'examLabel'
  | 'sessionLabel'
  | 'setLabel'
  | 'sourcePdf'
  | 'sourceSha256'
  | 'sourcePath'
  | 'pageCount'
>

/** 文章库与整卷目录里展示的一个卷内单元摘要。 */
export type PaperUnitSummary = {
  unitId: string
  ordinal: number
  unitKind: PaperUnitKind
  partLabel: string
  label: string
  status: PaperUnitStatus
  /** 仅 long_match 与 careful_reading 指向既有独立文章；其余题型为 null，不计作独立文章。 */
  articleId: string | null
  pageStart: number | null
  pageEnd: number | null
  questionCount: number
  wordBankCount: number
}

/**
 * 独立阅读一篇卷内文章时按需拉取的题面与原件来源：
 * 只读，不写整卷的最近打开、阅读位置，也不影响单篇自己的进度。
 */
export type PaperUnitPanelContext = {
  paper: PaperSourceRef
  unit: PaperUnitSummary & { region: PdfPageRegion | null }
  content: PaperUnitContent | null
  /** 本单元卷面文字里的已收集标记，题目抽屉据此把同一处高亮回来。 */
  collected: PaperCollectionMark[]
}
