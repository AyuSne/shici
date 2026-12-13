import { app, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createBootstrap } from './app-bootstrap'
import { readChatConfig, resolveChatConfig } from './chat/config'
import { threadExportFileName, writeThreadJsonl } from './chat/export'
import { createChatService } from './chat/service'
import {
  askQuestion,
  createGroupThread,
  createThread,
  deleteThread,
  editQuestion,
  findRecentThreadForMain,
  listThreads,
  openThreadForMain,
  packArticleUnorganizedWords,
  readContextCandidates,
  readArticleContextMaterials,
  readThreadView,
  saveAnswer,
  saveContinuation,
  switchAnswer,
  switchQuestion,
  threadExists,
  updateThreadContext
} from './chat/threads'
import { importCorpus } from './corpus/import'
import { readNavCounts } from './counts/counts'
import { backupDirectoryOf, inspectBackupFile } from './data/backup'
import {
  beginLibraryRestore,
  currentLibraryEpoch,
  finishLibraryRestore,
  libraryEpochAccepts
} from './data/library-epoch'
import { backupTo, restoreFrom } from './data/operations'
import type { AppDatabase } from './db/database'
import { openDatabase } from './db/database'
import { migrate } from './db/migrations'
import { readThemePreference } from './db/settings'
import { missingDictionary, openDictionary, type Dictionary } from './dictionary/dictionary'
import {
  changeEntryMainForm,
  mergeEntries,
  moveEntrySentence,
  reselectEntryPaperSource,
  reselectEntrySentence
} from './entries/curation'
import {
  createLearningNote,
  deleteLearningNote,
  moveLearningNote,
  pinLearningNote,
  updateLearningNote
} from './entries/notes'
import { readEntryList, readEntryPage } from './entries/page'
import { readWordsView } from './entries/words-view'
import { setEntryLater } from './entries/later'
import {
  collectPaperSelection,
  collectSelection,
  deleteEntryPaperSource,
  deleteEntrySentence,
  readEntryPaperOccurrenceTarget,
  readEntrySentenceTarget,
  restoreEntryPaperSource,
  readWordEntryCard
} from './entries/queries'
import { restoreEntrySentence } from './entries/sentence-undo'
import { dismissPending, relinkEntry } from './entries/pending'
import { registerIpcHandlers } from './ipc/register'
import { searchEverything } from './search/global'
import { readSearchShortcuts } from './search/shortcuts'
import {
  copyLearningInstruction,
  createLearningInstruction,
  deleteLearningInstruction,
  readLearningInstructions,
  updateLearningInstruction
} from './instructions/instructions'
import { fileStamp } from './file-stamp'
import {
  deleteArticle,
  readArticleDeletionPreview,
  renameArticle
} from './library/articles'
import { saveGeneratedArticle } from './library/generated-articles'
import {
  markArticleCompleted,
  readArticleDetail,
  readHomeSummary,
  readLibrary,
  readPaperDetail,
  searchLibrary,
  unmarkArticleCompleted
} from './library/queries'
import {
  openPaperReadingView,
  openReadingView,
  readPaperUnitPanel,
  savePaperReadingPoint,
  saveReadingPoint,
  saveReadingPreferences,
  saveReadingSettings
} from './reading/queries'
import {
  readReadingGlobalPreferences,
  saveReadingGlobalPreferences
} from './reading/global-preferences'
import { createPdfPreviewService } from './pdf-import/preview-service'
import {
  applyPaperUnitProofread,
  applyPersistedReviewProofread,
  loadPaperUnitProofreadContext,
  loadPaperReviewProofreadContext,
  previewPaperUnitProofread,
  previewPersistedReviewProofread
} from './pdf-import/proofread'
import {
  createPin,
  deletePin,
  fileAllUnfiled,
  movePin,
  readPinBoard,
  readPinSource,
  restorePins
} from './pins/pins'
import { createElectronSecretStore } from './settings/electron-secrets'
import { updateProviderCredential } from './settings/credential-writes'
import { fetchProviderModels } from './settings/model-discovery'
import { testProviderConnection } from './settings/provider-test'
import { readSettingsOverview } from './settings/operations'
import {
  addProviderModel,
  createCustomProvider,
  deleteProviderModel,
  reorderProviderModels,
  updateModelProvider,
  updateProviderModel
} from './settings/provider-editing'
import {
  addBuiltinProvider,
  activateModelProvider,
  deleteModelProvider,
  setDefaultProviderModel
} from './settings/provider-writes'
import {
  checkReasonOfChatError,
  isProviderSelectionCleared,
  markProviderVerified,
  recordProviderFailure
} from './settings/providers'
import { saveThemePreference } from './settings/theme'
import { readUiPreferences, saveSidebarPreference } from './settings/ui-preferences'
import { applyThemePreference, createMainWindow, setTitleBarSurface } from './window'

const DATABASE_FILE = 'english-learning.db'
/** 构建时把 docs/corpus 的 JSON 复制到主进程产物旁边。 */
const CORPUS_DIRECTORY_NAME = 'corpus'
/** 构建时把 assets/dictionary 的随包词典复制到主进程产物旁边。 */
const DICTIONARY_DIRECTORY_NAME = 'dictionary'
const DICTIONARY_FILE_NAME = 'ecdict.db'

let database: AppDatabase | null = null
let dictionary: Dictionary | null = null

/**
 * 开发时把仓库根目录的 .env 读进进程环境；已存在的环境变量优先，
 * 所以 E2E 用启动参数注入的 stub 配置不会被它覆盖。
 */
function loadLocalEnvironment(): void {
  if (app.isPackaged) {
    return
  }
  try {
    process.loadEnvFile(join(process.cwd(), '.env'))
  } catch {
    // 没有 .env 就按系统环境变量跑。
  }
}

/**
 * 语料随包分发在主进程产物旁边的 `corpus/`；E2E 或调试可以用环境变量指到别处。
 */
function corpusDirectory(): string {
  const override = process.env.CORPUS_DIRECTORY?.trim()
  return override ? resolve(override) : join(__dirname, CORPUS_DIRECTORY_NAME)
}

/**
 * 内置词典的位置：开发态在主进程产物旁边的 `dictionary/`，打包后放到
 * `resources/dictionary/`。词典是 SQLite 文件，better-sqlite3 读不了 asar 里的路径，
 * 所以不能留在 asar 内。E2E 与调试可以用 DICTIONARY_DIRECTORY 指到别处。
 */
function dictionaryFile(): string {
  const override = process.env.DICTIONARY_DIRECTORY?.trim()
  const directory = override
    ? resolve(override)
    : app.isPackaged
      ? join(process.resourcesPath, DICTIONARY_DIRECTORY_NAME)
      : join(__dirname, DICTIONARY_DIRECTORY_NAME)
  return join(directory, DICTIONARY_FILE_NAME)
}

function start(): void {
  loadLocalEnvironment()

  const userDataDirectory = app.getPath('userData')
  mkdirSync(userDataDirectory, { recursive: true })

  const opened = openDatabase(join(userDataDirectory, DATABASE_FILE))
  database = opened
  const outcome = migrate(opened)
  if (outcome.applied.length > 0) {
    console.log(`[db] schema ${outcome.from} → ${outcome.to}`)
  }

  // 每次启动都与清单对一遍：内容没变就跳过，坏了的那篇单独报出来，不静默丢。
  const corpusImport = importCorpus(opened, { directory: corpusDirectory() })
  if (corpusImport.failed.length > 0) {
    console.warn(
      `[corpus] ${corpusImport.failed.length} 篇没导进来：${corpusImport.failed
        .map((failure) => `${failure.id}（${failure.reason}）`)
        .join('、')}`
    )
  } else {
    console.log(
      `[corpus] 新导入 ${corpusImport.imported} 篇，更新 ${corpusImport.updated} 篇，跳过 ${corpusImport.skipped} 篇`
    )
  }

  // 密钥只经 safeStorage 加密保存；环境变量里的配置仍是没设本机配置时的退路。
  const secrets = createElectronSecretStore()
  const settingsOptions = () => ({
    secrets,
    env: process.env,
    fallbackModel: isProviderSelectionCleared(opened)
      ? ''
      : (readChatConfig(process.env)?.model ?? ''),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    dataDirectory: userDataDirectory
  })
  const chatConfig = resolveChatConfig(opened, secrets, process.env)
  const chat = createChatService({
    resolveConfig: () => resolveChatConfig(opened, secrets, process.env),
    // 回写都带着调用开始时冻结的 provider 版本：调用期间换了地址 / 密钥 /
    // 默认模型，旧结果就不会落到新配置上。
    onVerified: (providerId, providerUpdatedAt) =>
      markProviderVerified(opened, providerId, new Date().toISOString(), providerUpdatedAt),
    onError: (providerId, error, providerUpdatedAt) => {
      // 发送前的本地配置错误没有对应的服务端失败，服务层已经跳过；这里再守一道。
      if (error.code === 'not-configured') {
        return
      }
      recordProviderFailure(
        opened,
        providerId,
        {
          reason: checkReasonOfChatError(error),
          ...(error.requestId === undefined ? {} : { requestId: error.requestId })
        },
        { expectedUpdatedAt: providerUpdatedAt, revokeVerified: false }
      )
    }
  })
  /** 启动时的模型名：给启动值保存回答用，也给钉住出处兜底。 */
  const configuredModel = chatConfig?.model ?? ''

  // 词典查不到就换成「不可用」的替身：界面明说查不了，阅读与对话照常能用。
  dictionary = openDictionary(dictionaryFile())
  if (dictionary === null) {
    console.warn(`[dictionary] 内置词典没有随包加载：${dictionaryFile()}`)
  }
  const lookupDictionary = dictionary ?? missingDictionary()
  // 选词归并跟着词典走：装了词典就用 ECDICT 的 lemma，没装才退回词形规则。
  const entryDictionary = dictionary ?? undefined
  // 本机 PDF 离线预览与确认导入会话：仅读当前会话选定的文件或已导入原件，确认写入走单事务。
  const pdfPreview = createPdfPreviewService({ database: opened })

  registerIpcHandlers(ipcMain, {
    'app:bootstrap': () => createBootstrap(opened, corpusImport, configuredModel),
    'app:epoch': () => currentLibraryEpoch(),
    // 界面偏好与主题一样只落 setting 表；侧栏折叠随整库备份 / 恢复一起走。
    'ui:preferences': () => readUiPreferences(opened),
    'ui:sidebar': (payload) => saveSidebarPreference(opened, payload),
    'ui:titlebar-surface': (payload) => setTitleBarSurface(payload?.surface),
    // 左栏计数独立一条轻查询：首屏不跟它互相等，写成功后由渲染层发失效信号重查。
    'counts:summary': () => readNavCounts(opened),
    'home:summary': () => readHomeSummary(opened),
    'library:list': () => readLibrary(opened),
    // 语料随包分发；导入失败时让文章库能原地重试，而不是只能重启。
    'library:reimport': () => importCorpus(opened, { directory: corpusDirectory() }),
    'library:detail': (payload) => readArticleDetail(opened, payload.articleId),
    'library:paper-detail': (payload) => readPaperDetail(opened, payload.paperId),
    'library:search': (payload) => searchLibrary(opened, payload.query),
    // 全局搜索：词条与文章两组命中，词条复用词条页的命中契约，文章带回段落与句序。
    'search:global': (payload) => searchEverything(opened, payload.query),
    'search:shortcuts': () => readSearchShortcuts(opened),
    'library:rename': (payload) => renameArticle(opened, payload),
    'library:delete-preview': (payload) =>
      readArticleDeletionPreview(opened, payload.articleId),
    'library:delete': (payload) => deleteArticle(opened, payload),
    // 存为文章：正文与来源都由主进程从已存回答读，请求里只有对话、回答版本与可选篇名。
    'library:save-generated': (payload) => saveGeneratedArticle(opened, payload),
    'reading:open': (payload) => openReadingView(opened, payload.articleId),
    'reading:paper-open': (payload) => openPaperReadingView(opened, payload.paperId),
    'reading:paper-unit': (payload) => readPaperUnitPanel(opened, payload),
    'reading:paper-progress': (payload) => savePaperReadingPoint(opened, payload),
    // 集中整理：整卷或单篇进入同一份只读视图，按卷面顺序给出实际收下的词与计数。
    'reading:words': (payload) => readWordsView(opened, payload),
    'reading:complete': (payload) => markArticleCompleted(opened, payload.articleId),
    'reading:uncomplete': (payload) => unmarkArticleCompleted(opened, payload.articleId),
    'reading:progress': (payload) => saveReadingPoint(opened, payload),
    'reading:settings': (payload) => saveReadingSettings(opened, payload),
    // 静默圈词 / 页边眉批 / 轻遮重读都是不分篇的偏好，只落 setting 表。
    'reading:global-preferences': () => readReadingGlobalPreferences(opened),
    'reading:global-preferences-save': (payload) =>
      saveReadingGlobalPreferences(opened, payload.preferences),
    'reading:collect': (payload) =>
      collectSelection(opened, payload, { dictionary: entryDictionary }),
    'reading:collect-paper': (payload) =>
      collectPaperSelection(opened, payload, { dictionary: entryDictionary }),
    'dictionary:lookup': (payload) => lookupDictionary.lookup(payload.word),
    'entries:card': (payload) =>
      readWordEntryCard(opened, payload.entryId, { articleId: payload.articleId }),
    'entries:delete-sentence': (payload) => deleteEntrySentence(opened, payload.entrySentenceId),
    'entries:restore-sentence': (payload) => restoreEntrySentence(opened, payload.snapshot),
    'entries:delete-paper-source': (payload) =>
      deleteEntryPaperSource(opened, payload.entryPaperSourceId),
    'entries:restore-paper-source': (payload) =>
      restoreEntryPaperSource(opened, payload.snapshot),
    'entries:relink': (payload) => relinkEntry(opened, payload),
    'entries:dismiss-relink': (payload) => dismissPending(opened, payload.pendingId),
    'entries:list': (payload) => readEntryList(opened, payload),
    'entries:page': (payload) =>
      readEntryPage(opened, payload.entryId, { dictionary: entryDictionary }),
    'entries:sentence': (payload) => readEntrySentenceTarget(opened, payload.entrySentenceId),
    'entries:paper-target': (payload) =>
      readEntryPaperOccurrenceTarget(opened, payload.entryPaperSourceId),
    'entries:merge': (payload) => mergeEntries(opened, payload),
    'entries:main-form': (payload) =>
      changeEntryMainForm(opened, payload, { dictionary: entryDictionary }),
    'entries:move-sentence': (payload) =>
      moveEntrySentence(opened, payload, { dictionary: entryDictionary }),
    'entries:reselect-sentence': (payload) =>
      reselectEntrySentence(opened, payload, { dictionary: entryDictionary }),
    'entries:reselect-paper-source': (payload) =>
      reselectEntryPaperSource(opened, payload, { dictionary: entryDictionary }),
    'entries:later': (payload) => setEntryLater(opened, payload),
    'entries:create-note': (payload) => createLearningNote(opened, payload),
    'entries:update-note': (payload) => updateLearningNote(opened, payload),
    'entries:pin-note': (payload) => pinLearningNote(opened, payload),
    'entries:delete-note': (payload) => deleteLearningNote(opened, payload),
    'entries:move-note': (payload) => moveLearningNote(opened, payload),
    'instructions:list': () => ({ instructions: readLearningInstructions(opened) }),
    'instructions:create': (payload) => createLearningInstruction(opened, payload),
    'instructions:update': (payload) => updateLearningInstruction(opened, payload),
    'instructions:copy': (payload) => copyLearningInstruction(opened, payload),
    'instructions:delete': (payload) => deleteLearningInstruction(opened, payload),
    'chat:start': (payload, event) => {
      if (typeof payload?.threadId !== 'string' || !threadExists(opened, payload.threadId)) {
        return { accepted: false }
      }
      return chat.start(payload, (update) => event.sender.send('chat:event', update))
    },
    'chat:stop': (payload) => chat.stop(payload.streamId),
    'chat:list': () => listThreads(opened),
    'chat:thread': (payload) => readThreadView(opened, payload.threadId),
    'chat:create': (payload) => createThread(opened, payload),
    'chat:create-group': (payload) => createGroupThread(opened, payload),
    'chat:pack-article': (payload) => packArticleUnorganizedWords(opened, payload),
    'chat:delete': (payload) => {
      // 两个操作都在主进程同步判断，活跃流不得被删除，已删除的对话也不能开新流。
      return chat.hasActiveThread(payload.threadId) ? { status: 'busy' } : deleteThread(opened, payload)
    },
    'chat:find-for-main': (payload) => findRecentThreadForMain(opened, payload.main),
    'chat:open-for-main': (payload) => openThreadForMain(opened, payload),
    'chat:ask': (payload) => askQuestion(opened, payload),
    'chat:edit-question': (payload) => editQuestion(opened, payload),
    'chat:answer': (payload) => saveAnswer(opened, payload),
    'chat:continue': (payload) => saveContinuation(opened, payload),
    'chat:context': (payload) => updateThreadContext(opened, payload),
    'chat:candidates': (payload) => readContextCandidates(opened, payload.threadId),
    'chat:article-context': (payload) => readArticleContextMaterials(opened, payload.articleId),
    'chat:switch-question': (payload) => switchQuestion(opened, payload),
    'chat:switch-answer': (payload) => switchAnswer(opened, payload),
    'chat:export-jsonl': async (payload) => {
      const thread = readThreadView(opened, payload.threadId)
      if (thread === null) {
        return { status: 'missing' as const }
      }
      const chosen = await dialog.showSaveDialog({
        title: '导出对话为 JSONL',
        defaultPath: join(
          app.getPath('downloads'),
          threadExportFileName(thread.title, new Date())
        ),
        filters: [{ name: 'JSONL', extensions: ['jsonl'] }]
      })
      if (chosen.canceled || !chosen.filePath) {
        return { status: 'cancelled' as const }
      }
      return writeThreadJsonl(thread, { file: chosen.filePath })
    },
    'pins:create': (payload) =>
      createPin(opened, payload, {
        model: resolveChatConfig(opened, secrets, process.env)?.model ?? ''
      }),
    'pins:board': (payload) => readPinBoard(opened, payload.threadId),
    'pins:move': (payload) => movePin(opened, payload),
    'pins:delete': (payload) => deletePin(opened, payload),
    'pins:file-all': (payload) => fileAllUnfiled(opened, payload),
    'pins:restore': (payload) => restorePins(opened, payload),
    'pins:source': (payload) => readPinSource(opened, payload.pinId),
    'settings:overview': () => readSettingsOverview(opened, settingsOptions()),
    'settings:provider-add': (payload) => addBuiltinProvider(opened, secrets, payload),
    'settings:provider-create': (payload) =>
      createCustomProvider(opened, secrets, payload),
    'settings:provider-update': (payload) => updateModelProvider(opened, payload),
    'settings:provider-model-add': (payload) => addProviderModel(opened, payload),
    'settings:provider-model-update': (payload) => updateProviderModel(opened, payload),
    'settings:provider-model-delete': (payload) => deleteProviderModel(opened, payload),
    'settings:provider-model-reorder': (payload) => reorderProviderModels(opened, payload),
    'settings:provider-default-model': (payload) =>
      setDefaultProviderModel(opened, payload.providerId, payload.modelRowId),
    'settings:provider-activate': (payload) =>
      activateModelProvider(opened, payload.providerId),
    'settings:provider-delete': (payload) => deleteModelProvider(opened, payload.providerId),
    'settings:provider-credential': (payload) =>
      updateProviderCredential(opened, secrets, payload),
    'settings:provider-models-fetch': (payload) =>
      fetchProviderModels(opened, secrets, process.env, payload),
    'settings:provider-test': (payload) =>
      testProviderConnection(opened, secrets, process.env, payload),
    'settings:reading-save': (payload) => saveReadingPreferences(opened, payload.preferences),
    'settings:theme-save': (payload) => {
      const result = saveThemePreference(opened, payload.theme)
      if (result.saved) {
        applyThemePreference(result.theme)
      }
      return result
    },
    'settings:open-data-directory': async () => {
      const failure = await shell.openPath(userDataDirectory)
      return { opened: failure === '', path: userDataDirectory }
    },
    'settings:backup-create': async () => {
      const options = settingsOptions()
      const chosen = await dialog.showSaveDialog({
        title: '备份本机资料库',
        defaultPath: join(
          backupDirectoryOf(userDataDirectory),
          `english-learning-backup-${fileStamp(new Date())}.db`
        ),
        filters: [{ name: '本机资料库备份', extensions: ['db'] }]
      })
      if (chosen.canceled || !chosen.filePath) {
        return {
          status: 'cancelled' as const,
          overview: readSettingsOverview(opened, options)
        }
      }
      return backupTo(opened, chosen.filePath, options)
    },
    'settings:restore-pick': async () => {
      const chosen = await dialog.showOpenDialog({
        title: '选择要恢复的备份',
        defaultPath: backupDirectoryOf(userDataDirectory),
        properties: ['openFile'],
        filters: [{ name: '本机资料库备份', extensions: ['db'] }]
      })
      const file = chosen.filePaths[0]
      if (chosen.canceled || file === undefined) {
        return { status: 'cancelled' as const }
      }
      // 先看清这份文件能不能用，确认弹层才不至于说错话。
      const inspection = inspectBackupFile(file)
      if (!inspection.ok) {
        return { status: 'rejected' as const, reason: inspection.reason }
      }
      return {
        status: 'picked' as const,
        file: resolve(file),
        schemaVersion: inspection.schemaVersion,
        bytes: inspection.bytes,
        createdAt: inspection.createdAt
      }
    },
    'settings:restore': async (payload) => {
      beginLibraryRestore()
      try {
        const result = await restoreFrom(opened, payload.file, {
          ...settingsOptions(),
          // 确认可以替换后再作废预览：被拒绝或取消的恢复不动当前会话。
          beforeReplace: () => pdfPreview.invalidate()
        })
        // 成功才推进代次；失败/回滚后旧文档仍是有效库，可以继续用。
        finishLibraryRestore(result.status === 'restored')
        return result
      } catch (error) {
        finishLibraryRestore(false)
        throw error
      }
    },
    'pdf:pick-file': async () => {
      const chosen = await dialog.showOpenDialog({
        title: '选择四六级试卷 PDF',
        properties: ['openFile'],
        filters: [{ name: 'PDF 试卷', extensions: ['pdf'] }]
      })
      const file = chosen.filePaths[0]
      if (chosen.canceled || file === undefined) {
        return { status: 'cancelled' as const }
      }
      const normalized = resolve(file)
      pdfPreview.registerPickedFile(normalized)
      return {
        status: 'picked' as const,
        filePath: normalized,
        fileName: basename(normalized)
      }
    },
    'pdf:preview-start': (payload) => pdfPreview.startPreview(payload),
    'pdf:preview-cancel': (payload) => pdfPreview.cancelPreview(payload),
    'pdf:read-bytes': (payload) => pdfPreview.readVerifiedBytes(payload),
    'pdf:import-plan': (payload) => pdfPreview.getImportPlan(payload),
    'pdf:import-confirm': (payload) => pdfPreview.confirmImport(payload),
    'pdf:preview-proofread-preview': (payload) => pdfPreview.previewProofread(payload),
    'pdf:preview-proofread-apply': (payload) => pdfPreview.applyProofread(payload),
    'paper:review-load': (payload) =>
      loadPaperReviewProofreadContext(opened, payload.paperId, payload.reviewItemId),
    'paper:review-preview': (payload) =>
      previewPersistedReviewProofread(
        opened,
        payload.paperId,
        payload.reviewItemId,
        payload.candidate
      ),
    'paper:review-apply': (payload) =>
      applyPersistedReviewProofread(
        opened,
        payload.paperId,
        payload.reviewItemId,
        payload.candidate,
        { expectedRevisionHash: payload.expectedRevisionHash }
      ),
    'paper:review-relocate-source': async (payload) => {
      const chosen = await dialog.showOpenDialog({
        title: '重新指定对应原 PDF（仅核验指纹，不修改原文件）',
        properties: ['openFile'],
        filters: [{ name: 'PDF 试卷', extensions: ['pdf'] }]
      })
      const file = chosen.filePaths[0]
      if (chosen.canceled || file === undefined) {
        return { status: 'cancelled' as const }
      }
      return pdfPreview.relocatePaperSource(payload.paperId, resolve(file))
    },
    'paper:unit-proofread-load': (payload) =>
      loadPaperUnitProofreadContext(opened, payload.paperId, payload.unitId),
    'paper:unit-proofread-preview': (payload) =>
      previewPaperUnitProofread(opened, payload.paperId, payload.unitId, payload.candidate),
    'paper:unit-proofread-apply': (payload) =>
      applyPaperUnitProofread(opened, payload.paperId, payload.unitId, payload.candidate, {
        expectedRevisionHash: payload.expectedRevisionHash
      })
  }, { isLibraryEpoch: libraryEpochAccepts })

  Menu.setApplicationMenu(null)
  createMainWindow(readThemePreference(opened))
  keepWindowBackdropInSync(opened)
}

/**
 * 跟随系统时，Windows 改了深浅后原生窗口底色也要跟着；
 * 否则下次最小化 / 缩放会闪一下旧底色。浅色与深色选择下改的是 interface 本身，
 * 这里只看 DB 里存的偏好，不跟界面的临时状态。
 */
function keepWindowBackdropInSync(database: AppDatabase): void {
  nativeTheme.on('updated', () => {
    if (readThemePreference(database) === 'system') {
      applyThemePreference('system')
    }
  })
}

function closeResources(): void {
  database?.close()
  database = null
  dictionary?.close()
  dictionary = null
}

function reportStartupFailure(error: unknown): void {
  closeResources()
  const message = error instanceof Error ? error.message : String(error)
  dialog.showErrorBox('启动失败', message)
  app.exit(1)
}

app.on('before-quit', closeResources)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.whenReady().then(
  () => {
    try {
      start()
    } catch (error) {
      reportStartupFailure(error)
    }
  },
  reportStartupFailure
)
