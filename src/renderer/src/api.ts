import type { DictionaryLookup } from '../../shared/dictionary'
import type { GlobalSearchResults, SearchShortcuts } from '../../shared/global-search'
import type { WordsView } from '../../shared/words'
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
} from '../../shared/library'
import type {
  CopyLearningInstructionRequest,
  CreateLearningInstructionRequest,
  DeleteLearningInstructionRequest,
  LearningInstructionList,
  LearningInstructionResult,
  UpdateLearningInstructionRequest
} from '../../shared/learning-instructions'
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
  EntrySentenceSnapshot,
  EntrySentenceTarget,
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
} from '../../shared/entries'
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
} from '../../shared/pdf-preview'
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
} from '../../shared/pdf-proofread'
import type { PaperUnitPanelContext } from '../../shared/paper'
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
} from '../../shared/pins'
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
} from '../../shared/reading'
import type {
  CreateBackupResult,
  OpenDataDirectoryResult,
  PickRestoreResult,
  RestoreBackupResult,
  SaveThemeResult,
  SettingsOverview
} from '../../shared/settings'
import type {
  SaveSidebarPreferenceResult,
  SetTitleBarSurfaceResult,
  UiPreferences
} from '../../shared/ui-preferences'
import type { TitleBarSurface } from '../../shared/theme'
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
} from '../../shared/model-providers'
import type {
  UpdateProviderCredentialRequest,
  UpdateProviderCredentialResult
} from '../../shared/provider-credentials'
import type {
  FetchProviderModelsRequest,
  FetchProviderModelsResult
} from '../../shared/model-discovery'
import type {
  ProviderTestRequest,
  ProviderTestResult
} from '../../shared/provider-test'
import type {
  AskThreadRequest,
  ChatThreadView,
  CreateThreadRequest,
  CreateThreadResult,
  DeleteThreadResult,
  EditQuestionRequest,
  ExportThreadResult,
  OpenThreadForMainRequest,
  OpenThreadForMainResult,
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
} from '../../shared/threads'
import type {
  CreateGroupThreadRequest,
  CreateGroupThreadResult,
  PackArticleWordsRequest,
  PackArticleWordsResult
} from '../../shared/threads'
import type { AppBootstrap, ThemePreference } from '../../shared/types'
import type { IpcChannel, IpcContract } from '../../shared/ipc-contract'
import { affectsNavCounts, type NavCounts } from '../../shared/counts'
import { notifyNavCountsChanged } from './nav-counts/invalidation'

/**
 * 渲染层访问主进程的统一边界。会改变全局栏计数的写操作在成功返回后
 * 发一次失效信号；读操作、失败的写都不发。计数自己的读取也走这里，
 * 但它不在失效表里，所以不会自激重查。
 */
async function invoke<C extends IpcChannel>(
  channel: C,
  payload?: IpcContract[C]['payload']
): Promise<IpcContract[C]['result']> {
  const result = await window.api.invoke(channel, payload)
  if (affectsNavCounts(channel)) notifyNavCountsChanged()
  return result
}

export function loadBootstrap(): Promise<AppBootstrap> {
  return invoke('app:bootstrap')
}

/** 界面偏好：当前只有侧栏折叠；启动值在 bootstrap 里已带一份。 */
export function loadUiPreferences(): Promise<UiPreferences> {
  return invoke('ui:preferences')
}

/** 写侧栏折叠偏好；只落 setting 表，随整库备份 / 恢复往返。 */
export function saveSidebarPreference(
  collapsed: boolean
): Promise<SaveSidebarPreferenceResult> {
  return invoke('ui:sidebar', { collapsed })
}

/** 同步原生 titleBarOverlay 表面（底盘 vs 画布），纯内存信号、不触发计数重查。 */
export function setTitleBarSurface(surface: TitleBarSurface): Promise<SetTitleBarSurfaceResult> {
  return invoke('ui:titlebar-surface', { surface })
}

/**
 * 左侧全局栏的词条数、文章数与未归档数。独立一条轻查询：
 * 首屏与导航不 await 它，读回来之前界面不显示数字。
 */
export function loadNavCounts(): Promise<NavCounts> {
  return invoke('counts:summary')
}

export function loadHomeSummary(): Promise<HomeSummary> {
  return invoke('home:summary')
}

export function loadLibrary(): Promise<LibraryListing> {
  return invoke('library:list')
}

/** 再对一遍随包语料：失败的那几篇修好后不必重启应用。 */
export function reimportCorpus(): Promise<ImportReport> {
  return invoke('library:reimport')
}

export function loadArticleDetail(articleId: string): Promise<ArticleDetail | null> {
  return invoke('library:detail', { articleId })
}

export function loadPaperDetail(paperId: string): Promise<PaperDetail | null> {
  return invoke('library:paper-detail', { paperId })
}

export function openPaperReadingView(paperId: string): Promise<PaperReadingView | null> {
  return invoke('reading:paper-open', { paperId })
}

/**
 * 独立阅读一篇卷内文章时按需读题面与原卷来源。
 * 纯查询：不写整卷最近打开、整卷阅读位置，也不碰单篇进度与完成状态。
 */
export function loadPaperUnitPanel(
  paperId: string,
  unitId: string
): Promise<PaperUnitPanelContext | null> {
  return invoke('reading:paper-unit', { paperId, unitId })
}

export function savePaperReadingProgress(
  request: PaperReadingProgressRequest
): Promise<ReadingProgressResult> {
  return invoke('reading:paper-progress', request)
}

export function searchLibrary(query: string): Promise<LibrarySearchResults> {
  return invoke('library:search', { query })
}

/** 全局搜索：一次查询同时给出词条与文章两组命中；只读，不触发全局栏计数失效。 */
export function searchEverything(query: string): Promise<GlobalSearchResults> {
  return invoke('search:global', { query })
}

/** 搜索框为空时的最近文章与最近词条；只在覆盖层空态读一次。 */
export function loadSearchShortcuts(): Promise<SearchShortcuts> {
  return invoke('search:shortcuts')
}

/** 只改文章显示名；语料刷新后仍沿用这个名字。 */
export function renameArticle(request: RenameArticleRequest): Promise<RenameArticleResult> {
  return invoke('library:rename', request)
}

/** 删除前的影响面：原句关联、受影响/消失词条、学习内容与挂在本篇的钉住。 */
export function loadArticleDeletionPreview(
  articleId: string
): Promise<ArticleDeletionPreview | null> {
  return invoke('library:delete-preview', { articleId })
}

/** 删除文章；请求带上确认弹层看到的那份影响面，变了主进程会拒绝并带回最新一份。 */
export function deleteArticle(request: DeleteArticleRequest): Promise<DeleteArticleResult> {
  return invoke('library:delete', request)
}

/** 存为文章：把当前这一版已完成的回答存成生成文章，正文与来源由主进程读。 */
export function saveGeneratedArticle(
  request: SaveGeneratedArticleRequest
): Promise<SaveGeneratedArticleResult> {
  return invoke('library:save-generated', request)
}

/** 打开一篇文章：换回正文、生效设置与上次读到的位置，同时记下「最近打开」。 */
export function openReadingView(articleId: string): Promise<ReadingView | null> {
  return invoke('reading:open', { articleId })
}

/**
 * 集中整理：从整卷或单篇读同一份视图，按卷面顺序给出实际收下的词与计数。
 * 纯查询，不写完成时间、不记最近打开、不改阅读位置与本篇阅读设置。
 */
export function loadWordsView(request: {
  articleId?: string | null
  paperId?: string | null
}): Promise<WordsView | null> {
  return invoke('reading:words', request)
}

/**
 * 显式标记这一篇已读完：只写完成时间、只写一次。由阅读页底部的显式手势发出，
 * 成功后才进本篇选词；命令失败就原地报错，不拿乐观的 100% 冒充已读完。
 */
export function completeArticleReading(
  articleId: string
): Promise<MarkArticleCompletedResult> {
  return invoke('reading:complete', { articleId })
}

/**
 * 收回「已读完」：只清完成时间，保留阅读位置、本篇设置与已收原句。
 * 幂等，重复收回返回 changed:false；结果带回清掉之后的真实进度。
 */
export function uncompleteArticleReading(
  articleId: string
): Promise<MarkArticleUncompletedResult> {
  return invoke('reading:uncomplete', { articleId })
}

/** 记下读到哪一段、哪一句。 */
export function saveReadingPoint(request: ReadingProgressRequest): Promise<ReadingProgressResult> {
  return invoke('reading:progress', request)
}

/** 记住这一篇的字号、行距与注释开关。 */
export function saveReadingSettings(
  request: ReadingSettingsRequest
): Promise<ReadingSettingsResult | null> {
  return invoke('reading:settings', request)
}

/** 读不分篇的静默圈词 / 页边眉批 / 轻遮重读偏好。 */
export function loadReadingGlobalPreferences(): Promise<ReadingGlobalPreferences> {
  return invoke('reading:global-preferences')
}

/** 保存整份全局阅读偏好；只写 setting 表，不影响旧的本篇字号行距。 */
export function saveReadingGlobalPreferences(
  preferences: ReadingGlobalPreferences
): Promise<ReadingGlobalPreferencesResult> {
  return invoke('reading:global-preferences-save', { preferences })
}

/** 收下一次选词：当场建原句、归词条，并拿回这一篇最新的标记。 */
export function collectSelection(
  request: CollectSelectionRequest
): Promise<CollectSelectionResult> {
  return invoke('reading:collect', request)
}

/** 收下一段卷面文字：题干、选项、词库项、说明、给定句或非文章单元正文。 */
export function collectPaperSelection(
  request: CollectPaperSelectionRequest
): Promise<CollectPaperSelectionResult> {
  return invoke('reading:collect-paper', request)
}

/** 查内置离线词典：不联网、不调用模型。 */
export function lookupDictionary(word: string): Promise<DictionaryLookup> {
  return invoke('dictionary:lookup', { word })
}

/** 点开一个已收集的词，读它的词条卡与原句；带当前篇时故人重逢只取别篇。 */
export function loadWordEntryCard(
  entryId: string,
  articleId?: string
): Promise<WordEntryCard | null> {
  return invoke('entries:card', articleId === undefined ? { entryId } : { entryId, articleId })
}

/** 删掉一条原句；词条只剩这一条时连词条一起删。 */
export function deleteEntrySentence(entrySentenceId: string): Promise<DeleteEntrySentenceResult> {
  return invoke('entries:delete-sentence', { entrySentenceId })
}

/** 删掉一条卷面出处；删的是最后一处时词条一起删除。 */
export function deleteEntryPaperSource(
  entryPaperSourceId: string
): Promise<DeleteEntryPaperSourceResult> {
  return invoke('entries:delete-paper-source', { entryPaperSourceId })
}

/** 撤销删除非最后一条原句：按删除时返回的不可变快照原样恢复。 */
export function restoreEntrySentence(
  snapshot: EntrySentenceSnapshot
): Promise<RestoreEntrySentenceResult> {
  return invoke('entries:restore-sentence', { snapshot })
}

/** 撤销删除一条卷面出处：按删除时返回的快照原样恢复。 */
export function restoreEntryPaperSource(
  snapshot: EntryPaperSnapshot
): Promise<RestoreEntryPaperSourceResult> {
  return invoke('entries:restore-paper-source', { snapshot })
}

/** 手动把一处待重新关联的旧出处接回候选位置；只迁这一条，不新增收集。 */
export function relinkEntryRequest(request: RelinkEntryRequest): Promise<RelinkEntryResult> {
  return invoke('entries:relink', request)
}

/** 取消一处待重新关联：只丢旧出处快照，词条与学习内容保留。 */
export function dismissEntryRelink(pendingId: string): Promise<DismissRelinkResult> {
  return invoke('entries:dismiss-relink', { pendingId })
}

/** 词条页左栏：计数、搜索、排序与筛选。 */
export function loadEntryList(request: EntryListRequest): Promise<EntryListResult> {
  return invoke('entries:list', request)
}

/** 词条页的一整页：主词形、按文章分组的原句与学习内容。 */
export function loadEntryPage(entryId: string): Promise<EntryPage | null> {
  return invoke('entries:page', { entryId })
}

/** 阅读页从词条跳过来时要定位的原句。 */
export function loadEntrySentenceTarget(
  entrySentenceId: string
): Promise<EntrySentenceTarget | null> {
  return invoke('entries:sentence', { entrySentenceId })
}

/** 词条页点卷面出处「回到原文」时的目标。 */
export function loadEntryPaperTarget(
  entryPaperSourceId: string
): Promise<EntryOccurrenceTarget | null> {
  return invoke('entries:paper-target', { entryPaperSourceId })
}

/** 合并两个词条，源词条的原句与学习内容迁到目标。 */
export function mergeEntries(request: MergeEntriesRequest): Promise<MergeEntriesResult> {
  return invoke('entries:merge', request)
}

/** 换主词形，只能从已收集的词形里选。 */
export function changeEntryMainForm(
  request: ChangeMainFormRequest
): Promise<ChangeMainFormResult> {
  return invoke('entries:main-form', request)
}

/** 把一条原句拆到别的词条或新词条。 */
export function moveEntrySentence(
  request: MoveEntrySentenceRequest
): Promise<MoveEntrySentenceResult> {
  return invoke('entries:move-sentence', request)
}

/** 重新圈定原句范围。 */
export function reselectEntrySentence(
  request: ReselectEntrySentenceRequest
): Promise<ReselectEntrySentenceResult> {
  return invoke('entries:reselect-sentence', request)
}

/** 重新圈定一条卷面出处：只在同一段题干、选项、词库项、说明或段落里换范围。 */
export function reselectEntryPaperSource(
  request: { entryPaperSourceId: string; start: number; end: number }
): Promise<ReselectEntryPaperSourceResult> {
  return invoke('entries:reselect-paper-source', request)
}

/** 标记或取消「稍后看」；只改独立标记，不新建词条、不动收集。 */
export function setEntryLater(
  request: SetEntryLaterRequest
): Promise<SetEntryLaterResult> {
  return invoke('entries:later', request)
}

export function createLearningNote(
  request: CreateLearningNoteRequest
): Promise<LearningNoteResult> {
  return invoke('entries:create-note', request)
}

export function updateLearningNote(
  request: UpdateLearningNoteRequest
): Promise<LearningNoteResult> {
  return invoke('entries:update-note', request)
}

export function pinLearningNote(request: PinLearningNoteRequest): Promise<LearningNoteResult> {
  return invoke('entries:pin-note', request)
}

export function deleteLearningNote(noteId: string): Promise<LearningNoteResult> {
  return invoke('entries:delete-note', { noteId })
}

export function moveLearningNote(request: MoveLearningNoteRequest): Promise<LearningNoteResult> {
  return invoke('entries:move-note', request)
}

/** 已保存的学习指令，按更新时间倒序；六条内置示例不走这张表。 */
export function loadLearningInstructions(): Promise<LearningInstructionList> {
  return invoke('instructions:list')
}

/** 把当前输入存成一条命名指令。 */
export function createLearningInstruction(
  request: CreateLearningInstructionRequest
): Promise<LearningInstructionResult> {
  return invoke('instructions:create', request)
}

/** 同时改名称与正文；创建时间不动。 */
export function updateLearningInstruction(
  request: UpdateLearningInstructionRequest
): Promise<LearningInstructionResult> {
  return invoke('instructions:update', request)
}

/** 复制成一条独立的新指令，之后互不影响。 */
export function copyLearningInstruction(
  request: CopyLearningInstructionRequest
): Promise<LearningInstructionResult> {
  return invoke('instructions:copy', request)
}

/** 真删一条自己保存的指令。 */
export function deleteLearningInstruction(
  request: DeleteLearningInstructionRequest
): Promise<LearningInstructionResult> {
  return invoke('instructions:delete', request)
}

/** 左栏线程列表。 */
export function loadThreads(): Promise<ThreadListResult> {
  return invoke('chat:list')
}

/** 打开一条线程：主对象、上下文与这一路的对话。 */
export function loadThread(threadId: string): Promise<ChatThreadView | null> {
  return invoke('chat:thread', { threadId })
}

export function deleteThread(threadId: string): Promise<DeleteThreadResult> {
  return invoke('chat:delete', { threadId })
}

/** 按主对象开一条线程：词条 / 原句 / 文章 / 不挂。 */
export function createThread(request: CreateThreadRequest): Promise<CreateThreadResult> {
  return invoke('chat:create', request)
}

/** 「用这些词学习」：一次选中的词开一条新线程，主对象为空。 */
export function createGroupThread(
  request: CreateGroupThreadRequest
): Promise<CreateGroupThreadResult> {
  return invoke('chat:create-group', request)
}

/**
 * 把本篇未整理学习内容的词连同它们在本文的原句打包成一条新对话。
 * 只读筛选与组线程；全部整理好时返回 empty，不创建空对话。
 */
export function packArticleWords(
  request: PackArticleWordsRequest
): Promise<PackArticleWordsResult> {
  return invoke('chat:pack-article', request)
}

/** 按主对象复用最近线程，或明确新开一条。 */
export function openThreadForMainRequest(request: OpenThreadForMainRequest): Promise<OpenThreadForMainResult> {
  return invoke('chat:open-for-main', request)
}

/** 提一个新问题，回答稍后由 chat:answer 落库。 */
export function askThread(request: AskThreadRequest): Promise<QuestionResult> {
  return invoke('chat:ask', request)
}

/** 改上一条提问：新提问走新分支，旧回答保留可切回。 */
export function editThreadQuestion(request: EditQuestionRequest): Promise<QuestionResult> {
  return invoke('chat:edit-question', request)
}

/** 一次生成结束时把回答写成新版本。 */
export function saveThreadAnswer(request: SaveAnswerRequest): Promise<SaveAnswerResult> {
  return invoke('chat:answer', request)
}

/** 继续生成接在当前回答这一路的最后一段后面。 */
export function saveThreadContinuation(
  request: SaveContinuationRequest
): Promise<SaveAnswerResult> {
  return invoke('chat:continue', request)
}

/** 整体替换这一路对话带上的学习上下文。 */
export function updateThreadContext(
  request: UpdateThreadContextRequest
): Promise<UpdateThreadContextResult> {
  return invoke('chat:context', request)
}

/** 这次还能往上下文里加什么。 */
export function loadThreadContextCandidates(
  threadId: string
): Promise<ThreadContextCandidates> {
  return invoke('chat:candidates', { threadId })
}

export function loadArticleContextMaterials(articleId: string): Promise<ArticleContextMaterials> {
  return invoke('chat:article-context', { articleId })
}

/** 切到另一提问版本，整支回答跟着换。 */
export function switchThreadQuestion(
  request: SwitchQuestionRequest
): Promise<SwitchThreadResult> {
  return invoke('chat:switch-question', request)
}

/** 切到另一回答版本。 */
export function switchThreadAnswer(request: SwitchAnswerRequest): Promise<SwitchThreadResult> {
  return invoke('chat:switch-answer', request)
}

/** 把一条线程导出成 JSONL；主进程弹保存对话框并写文件。 */
export function exportThreadJsonl(threadId: string): Promise<ExportThreadResult> {
  return invoke('chat:export-jsonl', { threadId })
}

/* ---------- 钉住与钉板 ---------- */

/** 选中一段回答钉住；落点来自主对象推导或用户手动改过。 */
export function createPin(request: CreatePinRequest): Promise<CreatePinResult> {
  return invoke('pins:create', request)
}

/** 钉板：这条线程已归位的 + 全局未归档。 */
export function loadPinBoard(threadId: string | null): Promise<PinBoard> {
  return invoke('pins:board', { threadId })
}

/** 改一条钉住的落点（移动，不复制）。 */
export function movePin(request: MovePinRequest): Promise<PinResult> {
  return invoke('pins:move', request)
}

/** 真删一条钉住；落到词条时连学习内容一起删。 */
export function deletePin(pinId: string): Promise<DeletePinResult> {
  return invoke('pins:delete', { pinId })
}

/** 未归档全部归到一个落点。 */
export function fileAllUnfiled(request: FileAllUnfiledRequest): Promise<FileAllUnfiledResult> {
  return invoke('pins:file-all', request)
}

/** 撤销丢弃：按快照把钉住放回去。 */
export function restorePins(request: RestorePinsRequest): Promise<RestorePinsResult> {
  return invoke('pins:restore', request)
}

/** 从学习内容点「来源」：拿到线程与这条回答在不在当前分支。 */
export function loadPinSource(pinId: string): Promise<PinSourceResult> {
  return invoke('pins:source', { pinId })
}

/* ---------- 设置 ---------- */

/** 设置页一次读全：只读 provider 列表、阅读默认、主题、版本与数据目录。 */
export function loadSettingsOverview(): Promise<SettingsOverview> {
  return invoke('settings:overview')
}

/** 从内置目录添加一套提供商；保存不联网，密钥只写不读。 */
export function addBuiltinProvider(
  request: AddBuiltinProviderRequest
): Promise<AddBuiltinProviderResult> {
  return invoke('settings:provider-add', request)
}

/** 从「自定义 API」入口创建一套 provider；至少要带一个模型。 */
export function createCustomProvider(
  request: CreateCustomProviderRequest
): Promise<CreateCustomProviderResult> {
  return invoke('settings:provider-create', request)
}

/** 只改显示名与地址；Provider ID 与协议创建后不可改。 */
export function updateProvider(
  request: UpdateProviderRequest
): Promise<UpdateProviderResult> {
  return invoke('settings:provider-update', request)
}

/** 手加一条模型行；目录外的 ID 也允许。 */
export function addProviderModel(
  request: AddProviderModelRequest
): Promise<ProviderModelWriteResult> {
  return invoke('settings:provider-model-add', request)
}

/** 改模型行的 ID、显示名与容量。 */
export function updateProviderModel(
  request: UpdateProviderModelRequest
): Promise<ProviderModelWriteResult> {
  return invoke('settings:provider-model-update', request)
}

/** 删一条模型行：默认模型与最后一条会被主进程拒绝。 */
export function deleteProviderModel(
  request: DeleteProviderModelRequest
): Promise<ProviderModelWriteResult> {
  return invoke('settings:provider-model-delete', request)
}

/** 保存完整模型顺序；缺行或过期顺序会被拒绝。 */
export function reorderProviderModels(
  request: ReorderProviderModelsRequest
): Promise<ProviderModelWriteResult> {
  return invoke('settings:provider-model-reorder', request)
}

/** 选这个 provider 的默认模型；模型行的增删改由上面的独立 channel 处理。 */
export function setDefaultProviderModel(
  request: SetDefaultProviderModelRequest
): Promise<SetDefaultProviderModelResult> {
  return invoke('settings:provider-default-model', request)
}

/** 切换使用中的提供商：只写选择，之后的调用才用它。 */
export function activateProvider(
  request: ActivateProviderRequest
): Promise<ActivateProviderResult> {
  return invoke('settings:provider-activate', request)
}

/** 删除提供商；删到使用中的那套时选择会被明确清空。 */
export function deleteProvider(
  request: DeleteProviderRequest
): Promise<DeleteProviderResult> {
  return invoke('settings:provider-delete', request)
}

/**
 * 编辑一套 provider 的密钥来源：本机 / 环境变量、变量名、新密钥，
 * 以及从本机切到环境时清除已存密文的显式确认。
 */
export function updateProviderCredential(
  request: UpdateProviderCredentialRequest
): Promise<UpdateProviderCredentialResult> {
  return invoke('settings:provider-credential', request)
}

/**
 * 获取可用模型：请求带表单当前地址/协议/凭据草稿，只读返回候选。
 * 内置目录身份零 HTTP；勾选结果由调用方自己保存，本调用不写库。
 */
export function fetchProviderModels(
  request: FetchProviderModelsRequest
): Promise<FetchProviderModelsResult> {
  return invoke('settings:provider-models-fetch', request)
}

/**
 * 显式的「测试连接」：按 provider 自己的协议发一次最小请求。
 * 成功转已验证；失败保留原配置与原密钥，并带回原因与 request id。
 */
export function testProviderConnection(
  request: ProviderTestRequest
): Promise<ProviderTestResult> {
  return invoke('settings:provider-test', request)
}

/** 改全局阅读默认；单篇覆盖不受影响。 */
export function saveReadingPreferences(
  preferences: ReadingPreferences
): Promise<ReadingPreferencesResult> {
  return invoke('settings:reading-save', { preferences })
}

/** 浅色 / 深色 / 跟随系统。 */
export function saveTheme(theme: ThemePreference): Promise<SaveThemeResult> {
  return invoke('settings:theme-save', { theme })
}

export function openDataDirectory(): Promise<OpenDataDirectoryResult> {
  return invoke('settings:open-data-directory')
}

/** 一键备份：主进程弹保存对话框，把整库副本写到选定位置。 */
export function createBackup(): Promise<CreateBackupResult> {
  return invoke('settings:backup-create')
}

/** 从备份恢复第一步：选文件，并看清版本与时间。 */
export function pickRestoreFile(): Promise<PickRestoreResult> {
  return invoke('settings:restore-pick')
}

/** 从备份恢复第二步：确认后整体替换，替换前自动留快照。 */
export function restoreBackup(file: string): Promise<RestoreBackupResult> {
  return invoke('settings:restore', { file })
}

/** 从文章库选择本机四六级 PDF（仅选文件，不写任何正式资料）。 */
export function pickLocalPdf(): Promise<PdfPickFileResult> {
  return invoke('pdf:pick-file')
}

/** 离线识别并生成安全预览；支持按 requestId 取消与防乱序。 */
export function startPdfPreview(request: PdfPreviewStartRequest): Promise<PdfPreviewStartResult> {
  return invoke('pdf:preview-start', request)
}

/** 取消进行中的 PDF 离线解析。 */
export function cancelPdfPreview(request: PdfPreviewCancelRequest): Promise<PdfPreviewCancelResult> {
  return invoke('pdf:preview-cancel', request)
}

/** 读取当前预览会话已核验原件或已导入原件的字节，供离线原页对照渲染。 */
export function readVerifiedPdfBytes(request: PdfReadBytesRequest): Promise<PdfReadBytesResult> {
  return invoke('pdf:read-bytes', request)
}

/** 确认导入前比对现有资料库，获取新增、保留、补缺、待核对与冲突范围。 */
export function loadPdfImportPlan(request: PdfImportPlanRequest): Promise<PdfImportPlanResult> {
  return invoke('pdf:import-plan', request)
}

/** 一次确认将预览的四六级试卷原子写入文章库。 */
export function confirmPdfImportRequest(
  request: PdfImportConfirmRequest
): Promise<PdfImportConfirmResult> {
  return invoke('pdf:import-confirm', request)
}

/** 确认导入前：对预览中的校对改动执行结构校验与差异预览。 */
export function previewPdfProofreadRequest(
  request: PdfPreviewProofreadPreviewRequest
): Promise<PdfPreviewProofreadPreviewResult> {
  return invoke('pdf:preview-proofread-preview', request)
}

/** 确认导入前：应用通过校验的预览校对并刷新导入比对。 */
export function applyPdfProofreadRequest(
  request: PdfPreviewProofreadApplyRequest
): Promise<PdfPreviewProofreadApplyResult> {
  return invoke('pdf:preview-proofread-apply', request)
}

/** 导入后/重启后：加载单条已保存待核对项的原页校对上下文。 */
export function loadPaperReviewContext(
  request: PaperReviewLoadRequest
): Promise<PaperReviewProofreadContext | null> {
  return invoke('paper:review-load', request)
}

/** 导入后：保存前预览差异、结构再校验与学习记录影响。 */
export function previewPaperReviewProofread(
  request: PaperReviewPreviewRequest
): Promise<PaperReviewPreviewResult> {
  return invoke('paper:review-preview', request)
}

/** 导入后：确认并原位补回待核对内容。 */
export function applyPaperReviewProofread(
  request: PaperReviewApplyRequest
): Promise<PaperReviewApplyResult> {
  return invoke('paper:review-apply', request)
}

/** 原 PDF 缺失或移动时重新指定并校验指纹（不修改原 PDF）。 */
export function relocatePaperReviewSource(
  request: PaperReviewRelocateSourceRequest
): Promise<PaperReviewRelocateSourceResult> {
  return invoke('paper:review-relocate-source', request)
}

/** 导入后主动校对任意单元：读出当前正式内容与版本指纹。 */
export function loadPaperUnitProofread(
  request: PaperUnitProofreadLoadRequest
): Promise<PaperUnitProofreadContext | null> {
  return invoke('paper:unit-proofread-load', request)
}

/** 主动校对提交前：差异、结构校验、影响范围与版本指纹。 */
export function previewPaperUnitProofread(
  request: PaperUnitProofreadPreviewRequest
): Promise<PaperReviewPreviewResult> {
  return invoke('paper:unit-proofread-preview', request)
}

/** 主动校对提交：单事务写入，版本已变时拒绝。 */
export function applyPaperUnitProofread(
  request: PaperUnitProofreadApplyRequest
): Promise<PaperReviewApplyResult> {
  return invoke('paper:unit-proofread-apply', request)
}
