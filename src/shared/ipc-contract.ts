import type {
  ChatStartRequest,
  ChatStartResult,
  ChatStopRequest,
  ChatStopResult,
  ChatStreamUpdate
} from './chat'
import type { NavCounts } from './counts'
import type { DictionaryLookup, DictionaryLookupRequest } from './dictionary'
import type {
  ChangeMainFormRequest,
  ChangeMainFormResult,
  CollectPaperSelectionRequest,
  CollectPaperSelectionResult,
  CollectSelectionRequest,
  CollectSelectionResult,
  CreateLearningNoteRequest,
  DeleteEntryPaperSourceResult,
  DeleteEntrySentenceResult,
  DismissRelinkResult,
  EntryListRequest,
  EntryListResult,
  EntryOccurrenceTarget,
  EntryPage,
  EntryPaperSnapshot,
  EntrySentenceTarget,
  EntrySentenceSnapshot,
  LearningNoteResult,
  MergeEntriesRequest,
  MergeEntriesResult,
  MoveEntrySentenceRequest,
  MoveEntrySentenceResult,
  MoveLearningNoteRequest,
  PinLearningNoteRequest,
  ReselectEntrySentenceRequest,
  ReselectEntryPaperSourceResult,
  ReselectEntrySentenceResult,
  RelinkEntryRequest,
  RelinkEntryResult,
  RestoreEntryPaperSourceResult,
  RestoreEntrySentenceResult,
  SetEntryLaterRequest,
  SetEntryLaterResult,
  UpdateLearningNoteRequest,
  WordEntryCard
} from './entries'
import type { GlobalSearchResults, SearchShortcuts } from './global-search'
import type {
  ArticleDeletionPreview,
  ArticleDetail,
  DeleteArticleRequest,
  DeleteArticleResult,
  HomeSummary,
  ImportReport,
  LibraryListing,
  LibrarySearchResults,
  MarkArticleCompletedResult,
  MarkArticleUncompletedResult,
  PaperDetail,
  RenameArticleRequest,
  RenameArticleResult,
  SaveGeneratedArticleRequest,
  SaveGeneratedArticleResult
} from './library'
import type {
  CopyLearningInstructionRequest,
  CreateLearningInstructionRequest,
  DeleteLearningInstructionRequest,
  LearningInstructionList,
  LearningInstructionResult,
  UpdateLearningInstructionRequest
} from './learning-instructions'
import type {
  PdfImportConfirmRequest,
  PdfImportConfirmResult,
  PdfImportPlanRequest,
  PdfImportPlanResult,
  PdfPickFileResult,
  PdfPreviewCancelRequest,
  PdfPreviewCancelResult,
  PdfPreviewStartRequest,
  PdfPreviewStartResult,
  PdfReadBytesRequest,
  PdfReadBytesResult
} from './pdf-preview'
import type { PaperUnitPanelContext } from './paper'
import type {
  PaperReviewApplyRequest,
  PaperReviewApplyResult,
  PaperReviewLoadRequest,
  PaperReviewPreviewRequest,
  PaperReviewPreviewResult,
  PaperReviewProofreadContext,
  PaperReviewRelocateSourceRequest,
  PaperReviewRelocateSourceResult,
  PaperUnitProofreadApplyRequest,
  PaperUnitProofreadContext,
  PaperUnitProofreadLoadRequest,
  PaperUnitProofreadPreviewRequest,
  PdfPreviewProofreadApplyRequest,
  PdfPreviewProofreadApplyResult,
  PdfPreviewProofreadPreviewRequest,
  PdfPreviewProofreadPreviewResult
} from './pdf-proofread'
import type {
  CreatePinRequest,
  CreatePinResult,
  DeletePinResult,
  FileAllUnfiledRequest,
  FileAllUnfiledResult,
  MovePinRequest,
  PinBoard,
  PinResult,
  PinSourceResult,
  RestorePinsRequest,
  RestorePinsResult
} from './pins'
import type {
  ActivateProviderRequest,
  ActivateProviderResult,
  AddBuiltinProviderRequest,
  AddBuiltinProviderResult,
  AddProviderModelRequest,
  CreateCustomProviderRequest,
  CreateCustomProviderResult,
  DeleteProviderModelRequest,
  DeleteProviderRequest,
  DeleteProviderResult,
  ProviderModelWriteResult,
  ReorderProviderModelsRequest,
  SetDefaultProviderModelRequest,
  SetDefaultProviderModelResult,
  UpdateProviderModelRequest,
  UpdateProviderRequest,
  UpdateProviderResult
} from './model-providers'
import type {
  UpdateProviderCredentialRequest,
  UpdateProviderCredentialResult
} from './provider-credentials'
import type {
  FetchProviderModelsRequest,
  FetchProviderModelsResult
} from './model-discovery'
import type {
  PaperReadingProgressRequest,
  PaperReadingView,
  ReadingGlobalPreferences,
  ReadingGlobalPreferencesResult,
  ReadingPreferences,
  ReadingProgressRequest,
  ReadingProgressResult,
  ReadingPreferencesResult,
  ReadingSettingsRequest,
  ReadingSettingsResult,
  ReadingView
} from './reading'
import type {
  ProviderTestRequest,
  ProviderTestResult
} from './provider-test'
import type {
  CreateBackupResult,
  OpenDataDirectoryResult,
  PickRestoreResult,
  RestoreBackupResult,
  SaveThemeRequest,
  SaveThemeResult,
  SettingsOverview
} from './settings'
import type {
  AskThreadRequest,
  ChatThreadView,
  CreateGroupThreadRequest,
  CreateGroupThreadResult,
  CreateThreadRequest,
  CreateThreadResult,
  DeleteThreadRequest,
  DeleteThreadResult,
  EditQuestionRequest,
  ExportThreadResult,
  OpenThreadForMainRequest,
  OpenThreadForMainResult,
  PackArticleWordsRequest,
  PackArticleWordsResult,
  QuestionResult,
  SaveAnswerRequest,
  SaveAnswerResult,
  SaveContinuationRequest,
  SwitchAnswerRequest,
  SwitchQuestionRequest,
  SwitchThreadResult,
  ThreadContextCandidates,
  ArticleContextMaterials,
  ThreadListResult,
  UpdateThreadContextRequest,
  UpdateThreadContextResult
} from './threads'
import type { AppBootstrap } from './types'
import type {
  SaveSidebarPreferenceRequest,
  SaveSidebarPreferenceResult,
  SetTitleBarSurfaceRequest,
  SetTitleBarSurfaceResult,
  UiPreferences
} from './ui-preferences'
import type { WordsView } from './words'

/**
 * 渲染层与主进程之间唯一的调用契约。新增能力时先在这里加 channel，
 * 主进程与 preload 都会按同一份表校验，漏注册或多注册都会在启动时暴露。
 */
export interface IpcContract {
  'app:bootstrap': { payload: undefined; result: AppBootstrap }
  /**
   * 当前资料库代次。渲染层只在文档启动时领一次；恢复备份后旧文档的请求
   * 会因代次不符被拒绝，重新载入的文档领到新代次。
   */
  'app:epoch': { payload: undefined; result: number }
  /** 界面偏好：侧栏折叠等只写 setting 的全局界面状态。 */
  'ui:preferences': { payload: undefined; result: UiPreferences }
  'ui:sidebar': {
    payload: SaveSidebarPreferenceRequest
    result: SaveSidebarPreferenceResult
  }
  /** 同步原生 titleBarOverlay 表面（底盘 vs 画布），纯内存不落库。 */
  'ui:titlebar-surface': {
    payload: SetTitleBarSurfaceRequest
    result: SetTitleBarSurfaceResult
  }
  'counts:summary': { payload: undefined; result: NavCounts }
  'home:summary': { payload: undefined; result: HomeSummary }
  'library:list': { payload: undefined; result: LibraryListing }
  'library:reimport': { payload: undefined; result: ImportReport }
  'library:detail': { payload: { articleId: string }; result: ArticleDetail | null }
  'library:paper-detail': { payload: { paperId: string }; result: PaperDetail | null }
  'library:search': { payload: { query: string }; result: LibrarySearchResults }
  /** 全局搜索（#55）：一次查询同时给出词条与文章两组命中。 */
  'search:global': { payload: { query: string }; result: GlobalSearchResults }
  /** 搜索框为空时的最近文章 / 最近词条快捷项。 */
  'search:shortcuts': { payload: undefined; result: SearchShortcuts }
  'library:rename': { payload: RenameArticleRequest; result: RenameArticleResult }
  'library:delete-preview': {
    payload: { articleId: string }
    result: ArticleDeletionPreview | null
  }
  'library:delete': { payload: DeleteArticleRequest; result: DeleteArticleResult }
  'library:save-generated': {
    payload: SaveGeneratedArticleRequest
    result: SaveGeneratedArticleResult
  }
  /** 选择本机四六级 PDF，只返回用户选中的路径，不写入任何资料。 */
  'pdf:pick-file': { payload: undefined; result: PdfPickFileResult }
  /** 离线识别并生成安全预览；支持按 requestId 取消与防乱序。 */
  'pdf:preview-start': {
    payload: PdfPreviewStartRequest
    result: PdfPreviewStartResult
  }
  'pdf:preview-cancel': {
    payload: PdfPreviewCancelRequest
    result: PdfPreviewCancelResult
  }
  /** 仅读取当前预览会话已选定且 SHA-256 核验通过的原件字节，供原卷对照渲染。 */
  'pdf:read-bytes': {
    payload: PdfReadBytesRequest
    result: PdfReadBytesResult
  }
  /** 确认导入前与现有资料库比对，返回新增、保留、补缺、待核对与冲突范围。 */
  'pdf:import-plan': {
    payload: PdfImportPlanRequest
    result: PdfImportPlanResult
  }
  /** 一次确认把已预览的四六级试卷原子写入资料库；失败整体回滚。 */
  'pdf:import-confirm': {
    payload: PdfImportConfirmRequest
    result: PdfImportConfirmResult
  }
  /** 确认导入前：对预览中的候选改动执行结构再校验与差异预览。 */
  'pdf:preview-proofread-preview': {
    payload: PdfPreviewProofreadPreviewRequest
    result: PdfPreviewProofreadPreviewResult
  }
  /** 确认导入前：将通过校验的校对结果应用到当前预览并刷新导入比对。 */
  'pdf:preview-proofread-apply': {
    payload: PdfPreviewProofreadApplyRequest
    result: PdfPreviewProofreadApplyResult
  }
  /** 导入后/重启后：加载单条已持久化待核对项的完整原页校对上下文。 */
  'paper:review-load': {
    payload: PaperReviewLoadRequest
    result: PaperReviewProofreadContext | null
  }
  /** 导入后：保存前预览差异、结构再校验与已有学习记录影响。 */
  'paper:review-preview': {
    payload: PaperReviewPreviewRequest
    result: PaperReviewPreviewResult
  }
  /** 导入后：原位补回待核对内容，写修正日志并保护已有学习记录。 */
  'paper:review-apply': {
    payload: PaperReviewApplyRequest
    result: PaperReviewApplyResult
  }
  /** 原 PDF 缺失或移动时重新指定并按 SHA-256 核验来源（禁止修改原 PDF）。 */
  'paper:review-relocate-source': {
    payload: PaperReviewRelocateSourceRequest
    result: PaperReviewRelocateSourceResult
  }
  /** 导入后主动校对任意单元：读出当前正式内容，不依赖待核对项。 */
  'paper:unit-proofread-load': {
    payload: PaperUnitProofreadLoadRequest
    result: PaperUnitProofreadContext | null
  }
  /** 主动校对提交前：差异、结构校验、影响范围与版本指纹。 */
  'paper:unit-proofread-preview': {
    payload: PaperUnitProofreadPreviewRequest
    result: PaperReviewPreviewResult
  }
  /** 主动校对提交：单事务写入，版本已变时拒绝，触及的收集按安全修订处理。 */
  'paper:unit-proofread-apply': {
    payload: PaperUnitProofreadApplyRequest
    result: PaperReviewApplyResult
  }
  'reading:open': { payload: { articleId: string }; result: ReadingView | null }
  'reading:paper-open': { payload: { paperId: string }; result: PaperReadingView | null }
  /** 独立阅读一篇卷内文章时按需读题面与原卷来源；只读，不写整卷最近打开或阅读位置。 */
  'reading:paper-unit': {
    payload: { paperId: string; unitId: string }
    result: PaperUnitPanelContext | null
  }
  'reading:paper-progress': {
    payload: PaperReadingProgressRequest
    result: ReadingProgressResult
  }
  /** 集中整理：整卷或单篇进入同一份视图，按卷面顺序给出实际收下的词与计数。 */
  'reading:words': {
    payload: { articleId?: string | null; paperId?: string | null }
    result: WordsView | null
  }
  'reading:complete': {
    payload: { articleId: string }
    result: MarkArticleCompletedResult
  }
  /** 收回「已读完」：只清完成时间，阅读位置、本篇设置与已收原句都保留。 */
  'reading:uncomplete': {
    payload: { articleId: string }
    result: MarkArticleUncompletedResult
  }
  'reading:progress': { payload: ReadingProgressRequest; result: ReadingProgressResult }
  'reading:settings': { payload: ReadingSettingsRequest; result: ReadingSettingsResult | null }
  /** 不分篇的静默圈词 / 页边眉批 / 轻遮重读；只写 setting 表。 */
  'reading:global-preferences': {
    payload: undefined
    result: ReadingGlobalPreferences
  }
  'reading:global-preferences-save': {
    payload: { preferences: ReadingGlobalPreferences }
    result: ReadingGlobalPreferencesResult
  }
  'reading:collect': { payload: CollectSelectionRequest; result: CollectSelectionResult }
  /** 收下一段卷面文字：题干、选项、词库项、说明、给定句或非文章单元正文。 */
  'reading:collect-paper': {
    payload: CollectPaperSelectionRequest
    result: CollectPaperSelectionResult
  }
  'dictionary:lookup': { payload: DictionaryLookupRequest; result: DictionaryLookup }
  'entries:card': {
    payload: { entryId: string; articleId?: string }
    result: WordEntryCard | null
  }
  'entries:delete-sentence': {
    payload: { entrySentenceId: string }
    result: DeleteEntrySentenceResult
  }
  'entries:restore-sentence': {
    payload: { snapshot: EntrySentenceSnapshot }
    result: RestoreEntrySentenceResult
  }
  'entries:delete-paper-source': {
    payload: { entryPaperSourceId: string }
    result: DeleteEntryPaperSourceResult
  }
  'entries:restore-paper-source': {
    payload: { snapshot: EntryPaperSnapshot }
    result: RestoreEntryPaperSourceResult
  }
  /** 把一处待重新关联的旧出处接到用户确认的候选位置；只迁这一条，不新增收集。 */
  'entries:relink': { payload: RelinkEntryRequest; result: RelinkEntryResult }
  /** 取消一处待重新关联：只丢旧出处快照，词条与学习内容保留。 */
  'entries:dismiss-relink': {
    payload: { pendingId: string }
    result: DismissRelinkResult
  }
  'entries:list': { payload: EntryListRequest; result: EntryListResult }
  'entries:page': { payload: { entryId: string }; result: EntryPage | null }
  'entries:sentence': {
    payload: { entrySentenceId: string }
    result: EntrySentenceTarget | null
  }
  /** 卷面出处回到卷面：带回词条、卷面身份与目标是否还可用。 */
  'entries:paper-target': {
    payload: { entryPaperSourceId: string }
    result: EntryOccurrenceTarget | null
  }
  'entries:merge': { payload: MergeEntriesRequest; result: MergeEntriesResult }
  'entries:main-form': { payload: ChangeMainFormRequest; result: ChangeMainFormResult }
  'entries:move-sentence': {
    payload: MoveEntrySentenceRequest
    result: MoveEntrySentenceResult
  }
  'entries:reselect-sentence': {
    payload: ReselectEntrySentenceRequest
    result: ReselectEntrySentenceResult
  }
  'entries:reselect-paper-source': {
    payload: { entryPaperSourceId: string; start: number; end: number }
    result: ReselectEntryPaperSourceResult
  }
  'entries:later': { payload: SetEntryLaterRequest; result: SetEntryLaterResult }
  'entries:create-note': {
    payload: CreateLearningNoteRequest
    result: LearningNoteResult
  }
  'entries:update-note': {
    payload: UpdateLearningNoteRequest
    result: LearningNoteResult
  }
  'entries:pin-note': { payload: PinLearningNoteRequest; result: LearningNoteResult }
  'entries:delete-note': { payload: { noteId: string }; result: LearningNoteResult }
  'entries:move-note': { payload: MoveLearningNoteRequest; result: LearningNoteResult }
  'instructions:list': { payload: undefined; result: LearningInstructionList }
  'instructions:create': {
    payload: CreateLearningInstructionRequest
    result: LearningInstructionResult
  }
  'instructions:update': {
    payload: UpdateLearningInstructionRequest
    result: LearningInstructionResult
  }
  'instructions:copy': {
    payload: CopyLearningInstructionRequest
    result: LearningInstructionResult
  }
  'instructions:delete': {
    payload: DeleteLearningInstructionRequest
    result: LearningInstructionResult
  }
  'chat:start': { payload: ChatStartRequest; result: ChatStartResult }
  'chat:stop': { payload: ChatStopRequest; result: ChatStopResult }
  'chat:list': { payload: undefined; result: ThreadListResult }
  'chat:thread': { payload: { threadId: string }; result: ChatThreadView | null }
  'chat:create': { payload: CreateThreadRequest; result: CreateThreadResult }
  'chat:create-group': {
    payload: CreateGroupThreadRequest
    result: CreateGroupThreadResult
  }
  /** 把本篇未整理学习内容的词连同本文原句打包成一条新对话。 */
  'chat:pack-article': {
    payload: PackArticleWordsRequest
    result: PackArticleWordsResult
  }
  'chat:delete': { payload: DeleteThreadRequest; result: DeleteThreadResult }
  'chat:find-for-main': { payload: CreateThreadRequest; result: ChatThreadView | null }
  'chat:open-for-main': { payload: OpenThreadForMainRequest; result: OpenThreadForMainResult }
  'chat:ask': { payload: AskThreadRequest; result: QuestionResult }
  'chat:edit-question': { payload: EditQuestionRequest; result: QuestionResult }
  'chat:answer': { payload: SaveAnswerRequest; result: SaveAnswerResult }
  'chat:continue': { payload: SaveContinuationRequest; result: SaveAnswerResult }
  'chat:context': {
    payload: UpdateThreadContextRequest
    result: UpdateThreadContextResult
  }
  'chat:candidates': {
    payload: { threadId: string }
    result: ThreadContextCandidates
  }
  'chat:article-context': { payload: { articleId: string }; result: ArticleContextMaterials }
  'chat:switch-question': { payload: SwitchQuestionRequest; result: SwitchThreadResult }
  'chat:switch-answer': { payload: SwitchAnswerRequest; result: SwitchThreadResult }
  'chat:export-jsonl': { payload: { threadId: string }; result: ExportThreadResult }
  'pins:create': { payload: CreatePinRequest; result: CreatePinResult }
  'pins:board': { payload: { threadId: string | null }; result: PinBoard }
  'pins:move': { payload: MovePinRequest; result: PinResult }
  'pins:delete': { payload: { pinId: string }; result: DeletePinResult }
  'pins:file-all': { payload: FileAllUnfiledRequest; result: FileAllUnfiledResult }
  'pins:restore': { payload: RestorePinsRequest; result: RestorePinsResult }
  'pins:source': { payload: { pinId: string }; result: PinSourceResult }
  'settings:overview': { payload: undefined; result: SettingsOverview }
  'settings:provider-add': {
    payload: AddBuiltinProviderRequest
    result: AddBuiltinProviderResult
  }
  /** 从「自定义 API」入口创建一套 provider，至少要带一个模型。 */
  'settings:provider-create': {
    payload: CreateCustomProviderRequest
    result: CreateCustomProviderResult
  }
  /** 只改显示名与地址：Provider ID 与协议创建后不可改。 */
  'settings:provider-update': {
    payload: UpdateProviderRequest
    result: UpdateProviderResult
  }
  /** 模型目录增删改与排序；排序请求必须带完整顺序。 */
  'settings:provider-model-add': {
    payload: AddProviderModelRequest
    result: ProviderModelWriteResult
  }
  'settings:provider-model-update': {
    payload: UpdateProviderModelRequest
    result: ProviderModelWriteResult
  }
  'settings:provider-model-delete': {
    payload: DeleteProviderModelRequest
    result: ProviderModelWriteResult
  }
  'settings:provider-model-reorder': {
    payload: ReorderProviderModelsRequest
    result: ProviderModelWriteResult
  }
  'settings:provider-default-model': {
    payload: SetDefaultProviderModelRequest
    result: SetDefaultProviderModelResult
  }
  'settings:provider-activate': {
    payload: ActivateProviderRequest
    result: ActivateProviderResult
  }
  'settings:provider-delete': {
    payload: DeleteProviderRequest
    result: DeleteProviderResult
  }
  'settings:provider-credential': {
    payload: UpdateProviderCredentialRequest
    result: UpdateProviderCredentialResult
  }
  /** 获取可用模型：只读、不写库；内置身份读本地目录，自定义才联网。 */
  'settings:provider-models-fetch': {
    payload: FetchProviderModelsRequest
    result: FetchProviderModelsResult
  }
  /** 显式的「测试连接」：按 provider 协议发一次最小请求，只写验证状态。 */
  'settings:provider-test': {
    payload: ProviderTestRequest
    result: ProviderTestResult
  }
  'settings:reading-save': {
    payload: { preferences: ReadingPreferences }
    result: ReadingPreferencesResult
  }
  'settings:theme-save': { payload: SaveThemeRequest; result: SaveThemeResult }
  'settings:backup-create': { payload: undefined; result: CreateBackupResult }
  'settings:restore-pick': { payload: undefined; result: PickRestoreResult }
  'settings:restore': { payload: { file: string }; result: RestoreBackupResult }
  'settings:open-data-directory': {
    payload: undefined
    result: OpenDataDirectoryResult
  }
}

/**
 * 主进程主动推给渲染层的事件。事件同样走白名单，不在表里的订阅在 preload 就被拦下。
 */
export interface IpcEventContract {
  'chat:event': ChatStreamUpdate
}

export type IpcChannel = keyof IpcContract
export type IpcEventChannel = keyof IpcEventContract

// 用 Record 而不是数组列 channel：契约里加了 channel 却忘了登记，这里会编译失败。
const CHANNEL_TABLE: Record<IpcChannel, true> = {
  'app:bootstrap': true,
  'app:epoch': true,
  'ui:preferences': true,
  'ui:sidebar': true,
  'ui:titlebar-surface': true,
  'counts:summary': true,
  'home:summary': true,
  'library:list': true,
  'library:reimport': true,
  'library:detail': true,
  'library:paper-detail': true,
  'library:search': true,
  'search:global': true,
  'search:shortcuts': true,
  'library:rename': true,
  'library:delete-preview': true,
  'library:delete': true,
  'library:save-generated': true,
  'reading:open': true,
  'reading:paper-open': true,
  'reading:paper-unit': true,
  'reading:paper-progress': true,
  'reading:words': true,
  'reading:complete': true,
  'reading:uncomplete': true,
  'reading:progress': true,
  'reading:settings': true,
  'reading:global-preferences': true,
  'reading:global-preferences-save': true,
  'reading:collect': true,
  'reading:collect-paper': true,
  'dictionary:lookup': true,
  'entries:card': true,
  'entries:delete-sentence': true,
  'entries:restore-sentence': true,
  'entries:delete-paper-source': true,
  'entries:restore-paper-source': true,
  'entries:relink': true,
  'entries:dismiss-relink': true,
  'entries:list': true,
  'entries:page': true,
  'entries:sentence': true,
  'entries:paper-target': true,
  'entries:merge': true,
  'entries:main-form': true,
  'entries:move-sentence': true,
  'entries:reselect-sentence': true,
  'entries:reselect-paper-source': true,
  'entries:later': true,
  'entries:create-note': true,
  'entries:update-note': true,
  'entries:pin-note': true,
  'entries:delete-note': true,
  'entries:move-note': true,
  'instructions:list': true,
  'instructions:create': true,
  'instructions:update': true,
  'instructions:copy': true,
  'instructions:delete': true,
  'chat:start': true,
  'chat:stop': true,
  'chat:list': true,
  'chat:thread': true,
  'chat:create': true,
  'chat:create-group': true,
  'chat:pack-article': true,
  'chat:delete': true,
  'chat:find-for-main': true,
  'chat:open-for-main': true,
  'chat:ask': true,
  'chat:edit-question': true,
  'chat:answer': true,
  'chat:continue': true,
  'chat:context': true,
  'chat:candidates': true,
  'chat:article-context': true,
  'chat:switch-question': true,
  'chat:switch-answer': true,
  'chat:export-jsonl': true,
  'pins:create': true,
  'pins:board': true,
  'pins:move': true,
  'pins:delete': true,
  'pins:file-all': true,
  'pins:restore': true,
  'pins:source': true,
  'settings:overview': true,
  'settings:provider-add': true,
  'settings:provider-create': true,
  'settings:provider-update': true,
  'settings:provider-model-add': true,
  'settings:provider-model-update': true,
  'settings:provider-model-delete': true,
  'settings:provider-model-reorder': true,
  'settings:provider-default-model': true,
  'settings:provider-activate': true,
  'settings:provider-delete': true,
  'settings:provider-credential': true,
  'settings:provider-models-fetch': true,
  'settings:provider-test': true,
  'settings:reading-save': true,
  'settings:theme-save': true,
  'settings:backup-create': true,
  'settings:restore-pick': true,
  'settings:restore': true,
  'settings:open-data-directory': true,
  'pdf:pick-file': true,
  'pdf:preview-start': true,
  'pdf:preview-cancel': true,
  'pdf:read-bytes': true,
  'pdf:import-plan': true,
  'pdf:import-confirm': true,
  'pdf:preview-proofread-preview': true,
  'pdf:preview-proofread-apply': true,
  'paper:review-load': true,
  'paper:review-preview': true,
  'paper:review-apply': true,
  'paper:review-relocate-source': true,
  'paper:unit-proofread-load': true,
  'paper:unit-proofread-preview': true,
  'paper:unit-proofread-apply': true
}

const EVENT_CHANNEL_TABLE: Record<IpcEventChannel, true> = {
  'chat:event': true
}

export const IPC_CHANNELS: readonly IpcChannel[] = Object.keys(
  CHANNEL_TABLE
) as readonly IpcChannel[]

export function isIpcChannel(value: unknown): value is IpcChannel {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHANNEL_TABLE, value)
  )
}

export function isIpcEventChannel(value: unknown): value is IpcEventChannel {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(EVENT_CHANNEL_TABLE, value)
  )
}

/**
 * preload 挂到 `window.api` 上的接口。渲染层只认这一种访问主进程的方式。
 */
export type IpcBridge = {
  invoke<C extends IpcChannel>(
    channel: C,
    payload?: IpcContract[C]['payload']
  ): Promise<IpcContract[C]['result']>
  subscribe<E extends IpcEventChannel>(
    event: E,
    handler: (payload: IpcEventContract[E]) => void
  ): () => void
}
