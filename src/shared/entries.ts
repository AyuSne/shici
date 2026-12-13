import type { PinSourceStatus } from './pins'
import type { SearchSnippet } from './search'

/**
 * 词条与已收集原句的跨层类型。阅读页只认这些结构：谁被收集了、落在哪一句、
 * 词条现在有几条原句；点开词条卡时再取整条词条的明细。
 */

/**
 * 跨篇「故人重逢」：同一个词条在别的文章里收过的一条原句。
 * 阅读视图排除当前篇，词条卡与选词结果同样只给非本篇的一条。
 */
export type ReadingEncounter = {
  entrySentenceId: string
  articleId: string
  articleTitle: string
  /** 段序，1 起，和原句出处同一种写法。 */
  paragraphOrdinal: number
  sentenceText: string
  surface: string
}

/** 阅读里随手可看的两样：置顶学习内容摘要与一条跨篇故人重逢原句。 */
export type EntryLearningGlance = {
  pinnedNote: { id: string; excerpt: string } | null
  encounter: ReadingEncounter | null
}

/**
 * 正文里的一处已收集标记。`start` / `end` 是段内字符区间，和句子的区间同一套坐标，
 * 渲染层据此把琥珀色标回正文。
 */
export type ReadingCollectionMark = {
  /** entry_sentence 的 id，删除时用它。 */
  id: string
  entryId: string
  /** 词条当前的主词形。 */
  entryMainForm: string
  /** 当时圈下的词形，原样保留。 */
  surface: string
  paragraphId: string
  /** 段内句序，0 起。 */
  sentenceOrdinal: number
  start: number
  end: number
  /** 置顶学习内容摘要与跨篇故人重逢；阅读页与悬停一瞥直接用。 */
  glance: EntryLearningGlance
}

/** 词条的规模与词形，词条卡顶部与删除提示用。 */
export type EntrySummary = {
  id: string
  mainForm: string
  /** 除主词形外，已收集到的其他词形，按首次收集时间排。 */
  variants: string[]
  /** 正文原句的条数；卷面上的选项、题干、词库项另计在 `paperCount`。 */
  sentenceCount: number
  /** 卷面文字出处的条数：选项、题干、词库项、说明与给定句等非整句项。 */
  paperCount: number
  /** 因换版或校对接不上的旧出处条数；不算正式收集，但词条与学习内容都保留。 */
  pendingCount: number
  articleCount: number
  noteCount: number
  /** ISO 8601 UTC。 */
  lastCollectedAt: string
  /** 「稍后看」的标记时间；没标时为 null。与收集时间、计数互不影响。 */
  laterMarkedAt: string | null
}

/**
 * 卷面上可收词的一段实际英文。题号、选项字母、段落字母、页码与水印不在其中：
 * 它们只用来辨认出处，本身不是表达。`targetId` 是卷面里的稳定身份，不靠题号单独辨认。
 */
export type PaperTextKind =
  | 'directions'
  | 'given-sentence'
  | 'unit-paragraph'
  | 'group-prompt'
  | 'question-stem'
  | 'option'
  | 'word-bank'

export type PaperTextTarget =
  | { kind: 'directions' }
  | { kind: 'given-sentence' }
  | { kind: 'unit-paragraph'; paragraphId: string }
  | { kind: 'group-prompt'; groupId: string }
  | { kind: 'question-stem'; questionId: string }
  | { kind: 'option'; questionId: string; optionId: string }
  | { kind: 'word-bank'; wordBankItemId: string }

/**
 * 卷面上的一处已收集标记。`targetKind` / `targetId` 是出处身份，`start` / `end` 是
 * 目标文字内的字符区间；渲染层按同一套身份把高亮标回整卷、单篇与题目抽屉。
 */
export type PaperCollectionMark = {
  /** entry_paper_source 的 id；删除与撤销用它。 */
  id: string
  entryId: string
  entryMainForm: string
  surface: string
  unitId: string
  targetKind: PaperTextKind
  /** 非整单元目标（说明、给定句）为空串。 */
  targetId: string
  start: number
  end: number
}

/** 卷面出处连同它的卷面身份、真实文字与出处说明。 */
export type EntryPaperOccurrence = {
  id: string
  surface: string
  /** 出处目标的完整文字：选项原文、词库项、题干、说明或段落，逐字一致。 */
  text: string
  paperId: string
  paperTitle: string
  unitId: string
  unitLabel: string
  targetKind: PaperTextKind
  /** 目标在单元里的稳定 id；说明与给定句这类整段目标为空串。 */
  targetId: string
  /** 「第 47 题 A 项」「词库 L 项」「考试说明」这类出处说明。 */
  targetLabel: string
  /** 出处文字里的字符区间。 */
  start: number
  end: number
  /** 圈下的词形在出处文字里的起始位置，界面据此把原词标出来。 */
  surfaceOffset: number
  /** 原 PDF 页码；卷面没给时为 null。 */
  page: number | null
  collectedAt: string
  /** 这一版卷面里找不到这个位置（或文字已改）时为 true；旧文字快照仍然保留。 */
  missing: boolean
}

/** 词条页里按卷与单元分组的一组卷面出处。 */
export type EntryPaperGroup = {
  paperId: string
  paperTitle: string
  examLabel: string
  sessionLabel: string
  setLabel: string
  unitId: string
  unitLabel: string
  partLabel: string
  /** 这一组里最新收集的时间，组间按它倒序。 */
  latestCollectedAt: string
  /** 组内按卷面顺序：说明、正文、题组、题目与选项、词库。 */
  occurrences: EntryPaperOccurrence[]
}

/** 一处待重新关联的旧出处为什么接不上：目标不见了、对应不唯一，或所选词已经改变。 */
export type EntryRelinkReason = 'missing' | 'ambiguous' | 'changed'

/**
 * 手动重新关联时可选的一处新位置。候选只来自同一篇原文或同一套卷的同一单元，
 * 并带上建议区间；确认后原记录原样迁过去，不新增一处收集。
 */
export type EntryRelinkCandidate = {
  /** 候选的稳定 id，界面原样回传。 */
  id: string
  /** 「第 3 段第 2 句」「第 47 题 A 项」这类位置说明。 */
  label: string
  /** 候选位置的完整文字。 */
  text: string
  /** 建议圈下的表达在候选文字里的区间。 */
  start: number
  end: number
  page: number | null
  /** 为什么列出它：文字一致、段落位置一致，或只是文字相近。 */
  note: string
  articleId: string | null
  paragraphId: string | null
  sentenceOrdinal: number | null
  paperId: string | null
  unitId: string | null
  targetKind: PaperTextKind | null
  targetId: string | null
}

/**
 * 待重新关联的一处旧出处：旧文、词形、范围、旧版出处与学习关系都原样保留。
 * 未解决期间它不算正式收集，也不参与计数与搜索；词条与学习内容照常可看。
 */
export type EntryRelinkPending = {
  /** 旧出处的 id；重新关联后按这个 id 写回，因此不会多计一处。 */
  id: string
  entryId: string
  kind: 'sentence' | 'paper'
  surface: string
  /** 旧出处的完整文字（那一句，或那一段卷面文字）。 */
  text: string
  /** 「六级 · 2026年6月 · 第1套 · 仔细阅读 Passage One · 第 3 段第 2 句」。 */
  sourceLabel: string
  page: number | null
  /** 当时选中的范围，按旧出处文字计。 */
  start: number
  end: number
  /** 圈下的词形在旧出处文字里的起始位置。 */
  surfaceOffset: number
  collectedAt: string
  reason: EntryRelinkReason
  /** 为什么不能自动接上，界面直接显示。 */
  message: string
  candidates: EntryRelinkCandidate[]
  /** 快照时的来源文件与指纹，用于说明「旧版出处」。 */
  sourcePdf: string
  sourceSha256: string
  /** 快照时的卷面版本；非卷面出处时为 null。 */
  sourceVersion: number | null
  /** 快照所属的卷；非卷面出处时为 null。 */
  paperId: string | null
  unitId: string | null
  articleId: string | null
  createdAt: string
}

/** 手动把一处待重新关联的旧出处接到候选位置；确认前不会新增收集。 */
export type RelinkEntryRequest = {
  pendingId: string
  candidateId: string
  /** 可选：在候选文字里换一个区间；缺省沿用候选建议的区间。 */
  start?: number
  end?: number
}

export type RelinkEntryResult =
  | {
      status: 'relinked'
      entry: EntrySummary
      kind: 'sentence' | 'paper'
      articleId: string | null
      paperId: string | null
      unitId: string | null
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'entry' | 'candidate' | 'range' | 'conflict' }

/** 取消一处待重新关联：只丢旧出处快照，词条与学习内容保留。 */
export type DismissRelinkResult = { status: 'dismissed' } | { status: 'missing' }

/** 词条下的一条原句：选中词形、原句文字与出处。 */
export type EntrySentence = {
  id: string
  surface: string
  articleId: string
  articleTitle: string
  paragraphId: string
  /** 段序，1 起，直接可写进界面。 */
  paragraphOrdinal: number
  /** 长篇匹配的原卷段落字母；仔细阅读为 null。 */
  paragraphLetter: string | null
  /** 段内句序，0 起。 */
  sentenceOrdinal: number
  sentenceText: string
  /** 段内字符区间。 */
  start: number
  end: number
  /** 选中的词形在句内的起始位置，界面据此把原词标出来。 */
  surfaceOffset: number
  /** 原 PDF 页码；语料没给时为 null。 */
  page: number | null
  /** 同一篇里的上一句 / 下一句，词条页展开前后句用；没有时为 null。 */
  previousSentence: string | null
  nextSentence: string | null
  /** 这个词形能不能单独拆成新词条；已经属于本词条时为 false。 */
  canSplitToNew: boolean
  collectedAt: string
}

/** 阅读页点开一个已收集的词时看到的词条卡。 */
export type WordEntryCard = {
  entry: EntrySummary
  /** 按最近收集在前。 */
  sentences: EntrySentence[]
  /** 这个词条在卷面上的其他出处，按最近收集在前；选项、题干与词库项都在这里。 */
  paper: EntryPaperOccurrence[]
  /** 阅读卡首屏要先摆出来的置顶学习内容与故人重逢。 */
  glance: EntryLearningGlance
}

/**
 * 正文原句的收词请求：按「段 + 句 + 段内字符区间」定位。
 * 卷面文字另用 `CollectPaperSelectionRequest`，两种出处共用同一套词条与词形归并规则。
 */
export type CollectArticleSelectionRequest = {
  articleId: string
  paragraphId: string
  /** 段内句序，0 起。 */
  sentenceOrdinal: number
  /** 段内字符区间。 */
  start: number
  end: number
}

export type CollectSelectionRequest = CollectArticleSelectionRequest

/** 卷面文字的收词请求：按「卷 + 单元 + 目标 + 目标内区间」定位。 */
export type CollectPaperSelectionRequest = {
  paperId: string
  unitId: string
  target: PaperTextTarget
  /** 目标文字内的字符区间。 */
  start: number
  end: number
}

export type CollectRejection =
  | 'article'
  | 'paragraph'
  | 'sentence'
  | 'range'
  | 'empty'
  /** 卷、单元或这一段卷面文字已经不在了。 */
  | 'target'

export type CollectSelectionResult =
  | {
      status: 'collected'
      entry: EntrySummary
      sentence: EntrySentence
      /** 这一篇最新的已收集标记，渲染层直接换上。 */
      marks: ReadingCollectionMark[]
      /** 词条的置顶学习内容与跨篇故人重逢，选词卡首屏直接用。 */
      glance: EntryLearningGlance
      /** 这次写之后本篇含多少个「曾在任何一篇收过、正文里也出现」的词。 */
      knownWordCount: number
    }
  | {
      /** 同篇同句同一个词条已经收过，不新增关联。 */
      status: 'duplicate'
      entry: EntrySummary
      sentence: EntrySentence
      marks: ReadingCollectionMark[]
      glance: EntryLearningGlance
      knownWordCount: number
    }
  | {
      status: 'rejected'
      reason: CollectRejection
    }

/** 收下一段卷面文字的结果：不新增正文原句，只返回卷面出处与这一段的最新标记。 */
export type CollectPaperSelectionResult =
  | {
      status: 'collected' | 'duplicate'
      entry: EntrySummary
      /** 卷面出处连同真实文字与出处说明。 */
      paper: EntryPaperOccurrence
      /** 这一段卷面的最新已收集标记，渲染层直接换上。 */
      paperMarks: PaperCollectionMark[]
      glance: EntryLearningGlance
    }
  | {
      status: 'rejected'
      reason: CollectRejection
    }

/**
 * 一条被删原句的不可变快照。只用于非最后一条原句的 5 秒撤销：
 * 恢复时原样写回 id、句锚点、词形与收集时间，不重新解析选区，也不新建词条。
 */
export type EntrySentenceSnapshot = {
  id: string
  entryId: string
  articleId: string
  paragraphId: string
  /** 段内句序，0 起。 */
  sentenceOrdinal: number
  surface: string
  /** 段内字符区间，与原句在原文里的位置一致。 */
  start: number
  end: number
  /** ISO 8601 UTC；恢复后仍是这个时间。 */
  collectedAt: string
}

/** 一条被删卷面出处的不可变快照；撤销时原样写回，不复活已删内容。 */
export type EntryPaperSnapshot = {
  id: string
  entryId: string
  paperId: string
  unitId: string
  targetKind: PaperTextKind
  /** 说明与给定句这类整段目标为空串。 */
  targetId: string
  sourceKey: string
  surface: string
  start: number
  end: number
  text: string
  label: string
  page: number | null
  collectedAt: string
}

export type DeleteEntrySentenceResult =
  | {
      status: 'deleted'
      /** 删的是这个词条的最后一条原句，词条本身也没了。 */
      entryDeleted: boolean
      entry: EntrySummary | null
      /** 被删原句所在的那一篇；`marks` 只属于这一篇。 */
      articleId: string
      marks: ReadingCollectionMark[]
      /** 删除后这一篇含多少个曾收词；界面用它即时刷新顶栏。 */
      knownWordCount: number
      /**
       * 非最后一条原句才给撤销快照；最后一条会连词条与学习内容一起删，
       * 走显式危险确认，不提供恢复。旧记录没有这个字段。
       */
      snapshot?: EntrySentenceSnapshot
    }
  | {
      status: 'missing'
    }

/** 撤销删除：只按快照恢复，不复活已删的文章 / 原句 / 词条，也不覆盖后来改动。 */
export type RestoreEntrySentenceResult =
  | {
      status: 'restored'
      entry: EntrySummary
      sentence: EntrySentence
      articleId: string
      marks: ReadingCollectionMark[]
      knownWordCount: number
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'source' | 'entry' | 'conflict' }

/** 删掉一条卷面出处；删的是最后一处时词条一起消失。撤销快照只给非最后一处。 */
export type DeleteEntryPaperSourceResult =
  | {
      status: 'deleted'
      entryDeleted: boolean
      entry: EntrySummary | null
      paperId: string
      unitId: string
      /** 该单元最新的卷面标记。 */
      paperMarks: PaperCollectionMark[]
      snapshot?: EntryPaperSnapshot
    }
  | { status: 'missing' }

/** 撤销删除卷面出处：只按快照恢复，目标已不在这一版卷面时明确拒绝。 */
export type RestoreEntryPaperSourceResult =
  | {
      status: 'restored'
      entry: EntrySummary
      paper: EntryPaperOccurrence
      paperId: string
      unitId: string
      paperMarks: PaperCollectionMark[]
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'source' | 'entry' | 'conflict' }

/** 词条页左栏的一行。 */
export type EntryListItem = {
  id: string
  mainForm: string
  /** 已收集到的其他词形，按首次收集时间排；不含主词形。 */
  variants: string[]
  sentenceCount: number
  /** 卷面文字出处的条数；左栏在它大于 0 时补一句「卷面 N 处」。 */
  paperCount: number
  /** 待重新关联的旧出处条数；左栏据此提示，但不算已收集。 */
  pendingCount: number
  articleCount: number
  noteCount: number
  lastCollectedAt: string
  /**
   * 有搜索词时给出「为什么命中」：命中类型、高亮片段与定位 id。
   * 空查询时没有这个字段；全局搜索（#55）复用同一份 EntrySearchHit 契约。
   */
  hit?: EntrySearchHit
}

/** 词条搜索的命中类型：主词形、已收原句、卷面出处、学习内容正文。 */
export type EntrySearchMatch = EntrySearchHit['match']

/**
 * 词条列表的一处命中。定位字段与命中类型绑定：主词形只带词条 id，
 * 原句命中带原句关联 id，学习内容命中带那一条 id，不会留下「有 articleId 却
 * 没有 paragraphId」这类无效组合。片段与高亮区间仍复用 shared/search.ts。
 */
export type EntrySearchHit =
  | {
      match: 'main-form'
      snippet: SearchSnippet
      entryId: string
    }
  | {
      match: 'sentence'
      snippet: SearchSnippet
      entryId: string
      /** 词条里命中的原句关联 id；跳回原文并定位原句时用。 */
      entrySentenceId: string
    }
  | {
      match: 'paper-source'
      snippet: SearchSnippet
      entryId: string
      /** 词条里命中的卷面出处 id；回到卷面并定位题干、选项或词库项时用。 */
      entryPaperSourceId: string
      paperId: string
      unitId: string
    }
  | {
      match: 'learning-note'
      snippet: SearchSnippet
      entryId: string
      /** 命中的学习内容 id。 */
      noteId: string
    }

/** 左栏的排序与筛选；搜索同时匹配主词形、已收原句与学习内容正文。 */
export type EntryListRequest = {
  query?: string
  sort?: 'recent' | 'alpha'
  filter?: 'all' | 'has-notes' | 'no-notes'
}

export type EntryListResult = {
  /** 库里的词条总数，不受搜索与筛选影响。 */
  total: number
  entries: EntryListItem[]
}

/** 学习内容：词条下的一段材料，只保留最终稿，不存历史版本。 */
export type LearningNote = {
  id: string
  entryId: string
  body: string
  pinned: boolean
  /** 来源：词条内就地手写，或从对话钉进来。 */
  source: 'manual' | 'pin'
  /** 钉住来源的 id；手写时为 null。 */
  sourcePinId: string | null
  /** 钉住带进来的出处；手写内容与来源已失效时为 null。 */
  sourcePin: LearningNoteSourcePin | null
  createdAt: string
  updatedAt: string
}

/** 学习内容卡底部那行出处：线程、轮次、模型、时间，以及原回答能否跳转。 */
export type LearningNoteSourcePin = {
  id: string
  threadId: string
  threadTitle: string
  /** 第几轮，1 起。 */
  turnIndex: number
  model: string
  capturedAt: string
  sourceStatus: PinSourceStatus
}

/** 词条页里按文章分组的一组原句。 */
export type EntrySentenceGroup = {
  articleId: string
  articleTitle: string
  sessionLabel: string
  setLabel: string
  /** 这一组里最新收集的时间，组间按它倒序。 */
  latestCollectedAt: string
  /** 组内按段序、句序。 */
  sentences: EntrySentence[]
}

/** 词条页中栏与右栏要的全部内容。 */
export type EntryPage = {
  entry: EntrySummary
  groups: EntrySentenceGroup[]
  /** 按卷与单元分组的卷面出处；正文原句仍在上面的 `groups` 里。 */
  paperGroups: EntryPaperGroup[]
  /** 换版或校对接不上、等待手动确认新位置的旧出处。 */
  pending: EntryRelinkPending[]
  /** 置顶的在前，其余按写下的时间倒序。 */
  notes: LearningNote[]
}

/** 合并两个词条：source 的原句与学习内容迁到 target，source 消失。 */
export type MergeEntriesRequest = {
  sourceEntryId: string
  targetEntryId: string
  /** 合并后用的主词形；缺省沿用 target 的。 */
  mainForm?: string
}

export type MergeEntriesResult =
  | {
      status: 'merged'
      entry: EntrySummary
      /** 迁过来的原句条数。 */
      movedSentences: number
      /** 目标词条里已有同篇同句，合并成一条的条数。 */
      repeatedSentences: number
      /** 一起迁过来的卷面出处条数（题干、选项、词库项等，不计作原句）。 */
      movedPaperSources: number
      /** 目标词条里已有同一处卷面出处，并成一条的条数。 */
      repeatedPaperSources: number
      movedNotes: number
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'same-entry' | 'main-form' }

/** 换主词形：只能从已收集的词形里选。 */
export type ChangeMainFormRequest = {
  entryId: string
  mainForm: string
}

export type ChangeMainFormResult =
  | { status: 'changed'; entry: EntrySummary }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'unknown-form' }

/** 把一条原句拆到另一个已有词条，或按它的词形新建一个词条。 */
export type MoveEntrySentenceRequest = {
  entrySentenceId: string
  target: { kind: 'entry'; entryId: string } | { kind: 'new' }
}

export type MoveEntrySentenceResult =
  | {
      status: 'moved'
      /** 源词条；拆走最后一条原句时它连学习内容一起删掉，为 null。 */
      from: EntrySummary | null
      to: EntrySummary
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'same-entry' | 'duplicate' }

/** 重新圈定：只在原句所在的那一句里换范围。 */
export type ReselectEntrySentenceRequest = {
  entrySentenceId: string
  start: number
  end: number
}

export type ReselectEntrySentenceResult =
  | {
      status: 'resaved'
      entry: EntrySummary
      sentence: EntrySentence
      articleId: string
      marks: ReadingCollectionMark[]
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: CollectRejection }

/** 重新圈定卷面出处：只在同一段题干、选项、词库项、说明或段落里换范围。 */
export type ReselectEntryPaperSourceResult =
  | {
      status: 'resaved'
      entry: EntrySummary
      paper: EntryPaperOccurrence
      paperId: string
      unitId: string
      paperMarks: PaperCollectionMark[]
    }
  | { status: 'missing' }
  | { status: 'rejected'; reason: CollectRejection }

export type CreateLearningNoteRequest = {
  entryId: string
  body: string
}

export type UpdateLearningNoteRequest = {
  noteId: string
  body: string
}

export type PinLearningNoteRequest = {
  noteId: string
  pinned: boolean
}

export type MoveLearningNoteRequest = {
  noteId: string
  entryId: string
}

/** 学习内容的增改、置顶、移动与删除共用一种结果。 */
export type LearningNoteResult =
  | { status: 'saved'; note: LearningNote }
  | { status: 'deleted' }
  | { status: 'missing' }
  | { status: 'rejected'; reason: 'empty' | 'entry' | 'same-entry' }

/** 阅读页从词条跳过来时要定位的原句。 */
export type EntrySentenceTarget = {
  entry: EntrySummary
  sentence: EntrySentence
}

/**
 * 词条页点「回到原文」时的定位目标。正文原句回到文章的那一句；卷面出处回到
 * 卷内单元里的题干、选项、词库项或说明。目标失效时由阅读页说明并退回上一级。
 */
export type EntryOccurrenceTarget =
  | { kind: 'sentence'; entry: EntrySummary; sentence: EntrySentence }
  | {
      kind: 'paper'
      entry: EntrySummary
      occurrence: EntryPaperOccurrence
      /** 目标所在单元还能读出来；为 false 时只能退到整卷或保留旧文字。 */
      unitAvailable: boolean
    }

/** 设置或取消一个词条的「稍后看」标记。 */
export type SetEntryLaterRequest = {
  entryId: string
  /** true = 加入稍后看；false = 取消。 */
  later: boolean
}

/**
 * 稍后看只改独立标记：`marked` 带回标记时间（重复标记保持第一次），
 * `unmarked` 是取消后的状态，词条不存在时 `missing`，这时不会新建词条。
 */
export type SetEntryLaterResult =
  | { status: 'marked'; markedAt: string }
  | { status: 'unmarked' }
  | { status: 'missing' }
