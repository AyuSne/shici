import { describe, expect, it } from 'vitest'
import type { ChatStartResult, ChatStopResult } from '../../shared/chat'
import type { DictionaryLookup } from '../../shared/dictionary'
import type {
  ChangeMainFormResult,
  CollectPaperSelectionResult,
  CollectSelectionResult,
  DeleteEntryPaperSourceResult,
  DeleteEntrySentenceResult,
  DismissRelinkResult,
  EntryListResult,
  EntryOccurrenceTarget,
  EntryPage,
  EntrySentenceTarget,
  LearningNoteResult,
  MergeEntriesResult,
  MoveEntrySentenceResult,
  ReselectEntryPaperSourceResult,
  ReselectEntrySentenceResult,
  RelinkEntryResult,
  RestoreEntryPaperSourceResult,
  RestoreEntrySentenceResult,
  SetEntryLaterResult,
  WordEntryCard
} from '../../shared/entries'
import type { GlobalSearchResults } from '../../shared/global-search'
import type {
  ArticleDeletionPreview,
  ArticleDetail,
  DeleteArticleResult,
  HomeSummary,
  ImportReport,
  LibraryListing,
  LibrarySearchResults,
  MarkArticleCompletedResult,
  MarkArticleUncompletedResult,
  PaperDetail,
  RenameArticleResult,
  SaveGeneratedArticleResult
} from '../../shared/library'
import type {
  LearningInstructionList,
  LearningInstructionResult
} from '../../shared/learning-instructions'
import type {
  CreatePinResult,
  DeletePinResult,
  FileAllUnfiledResult,
  PinBoard,
  PinResult,
  PinSourceResult,
  RestorePinsResult
} from '../../shared/pins'
import type {
  PaperReadingView,
  ReadingGlobalPreferences,
  ReadingGlobalPreferencesResult,
  ReadingProgressResult,
  ReadingSettingsResult,
  ReadingView
} from '../../shared/reading'
import type { PaperUnitPanelContext } from '../../shared/paper'
import type { SettingsOverview } from '../../shared/settings'
import type {
  ChatThreadView,
  CreateGroupThreadResult,
  CreateThreadResult,
  ExportThreadResult,
  PackArticleWordsResult,
  QuestionResult,
  SaveAnswerResult,
  SwitchThreadResult,
  ThreadContextCandidates,
  ThreadListResult,
  UpdateThreadContextResult
} from '../../shared/threads'
import type { AppBootstrap } from '../../shared/types'
import type { WordsView } from '../../shared/words'
import type { NavCounts } from '../../shared/counts'
import { IPC_CHANNELS } from '../../shared/ipc-contract'
import {
  registerIpcHandlers,
  type IpcHandlers,
  type IpcInvokeEvent,
  type IpcMainLike
} from './register'

const bootstrap: AppBootstrap = {
  appVersion: '0.1.0',
  isPackaged: false,
  schemaVersion: 3,
  theme: 'light',
  sidebarCollapsed: false,
  chatModel: 'deepseek-flash',
  corpusImport: { total: 0, imported: 0, updated: 0, skipped: 0, failed: [] }
}

function fakeIpcMain(): {
  ipc: IpcMainLike
  registered: Map<string, (event: unknown, payload: unknown, epoch?: number) => unknown>
} {
  const registered = new Map<
    string,
    (event: unknown, payload: unknown, epoch?: number) => unknown
  >()
  const ipc: IpcMainLike = {
    handle(channel, listener) {
      registered.set(channel, listener)
    }
  }
  return { ipc, registered }
}

function chatHandlers() {
  const missingQuestion = (): QuestionResult => ({ status: 'missing' })
  return {
    'chat:start': (): ChatStartResult => ({ accepted: true }),
    'chat:stop': (): ChatStopResult => ({ stopped: false }),
    'chat:list': (): ThreadListResult => ({ threads: [] }),
    'chat:thread': (): ChatThreadView | null => null,
    'chat:create': (): CreateThreadResult => ({ status: 'rejected', reason: 'missing-main' }),
    'chat:create-group': (): CreateGroupThreadResult => ({
      status: 'rejected',
      reason: 'empty'
    }),
    'chat:pack-article': (): PackArticleWordsResult => ({ status: 'missing' }),
    'chat:delete': () => ({ status: 'missing' as const }),
    'chat:find-for-main': (): ChatThreadView | null => null,
    'chat:open-for-main': (): CreateThreadResult => ({ status: 'rejected', reason: 'missing-main' }),
    'chat:ask': missingQuestion,
    'chat:edit-question': missingQuestion,
    'chat:answer': (): SaveAnswerResult => ({ status: 'missing' }),
    'chat:continue': (): SaveAnswerResult => ({ status: 'missing' }),
    'chat:context': (): UpdateThreadContextResult => ({ status: 'missing' }),
    'chat:candidates': (): ThreadContextCandidates => ({ items: [], articles: [], libraryItems: [] }),
    'chat:article-context': () => ({ article: null, paragraphs: [] }),
    'chat:switch-question': (): SwitchThreadResult => ({ status: 'missing' }),
    'chat:switch-answer': (): SwitchThreadResult => ({ status: 'missing' }),
    'chat:export-jsonl': (): ExportThreadResult => ({ status: 'missing' })
  }
}

function libraryHandlers() {
  return {
    'home:summary': (): HomeSummary => ({
      library: { articleCount: 0, sessionCount: 0, paperCount: 0, unitCount: 0 },
      continueReading: null,
      completedArticleCount: 0,
      recentEntries: [],
      laterEntries: []
    }),
    'library:list': (): LibraryListing => ({
      articleCount: 0,
      sessionCount: 0,
      paperCount: 0,
      unitCount: 0,
      sessions: [],
      aiArticles: []
    }),
    'library:reimport': (): ImportReport => ({
      total: 0,
      imported: 0,
      updated: 0,
      skipped: 0,
      failed: []
    }),
    'library:detail': (): ArticleDetail | null => null,
    'library:paper-detail': (): PaperDetail | null => null,
    'library:search': (payload: { query: string }): LibrarySearchResults => ({
      query: payload.query,
      results: []
    }),
    'library:rename': (payload: { articleId: string; title: string }): RenameArticleResult => ({
      status: 'renamed',
      articleId: payload.articleId,
      title: payload.title
    }),
    'library:delete-preview': (): ArticleDeletionPreview | null => null,
    'library:delete': (): DeleteArticleResult => ({ status: 'missing' }),
    'library:save-generated': (): SaveGeneratedArticleResult => ({ status: 'missing' })
  }
}

function searchHandlers() {
  return {
    'search:global': (payload: { query: string }): GlobalSearchResults => ({
      query: payload.query,
      entries: [],
      articles: []
    }),
    'search:shortcuts': () => ({ recentArticles: [], recentEntries: [] })
  }
}

function readingHandlers() {
  return {
    'reading:open': (): ReadingView | null => null,
    'reading:paper-open': (): PaperReadingView | null => null,
    'reading:paper-unit': (): PaperUnitPanelContext | null => null,
    'reading:paper-progress': (): ReadingProgressResult => ({ saved: false }),
    'reading:words': (): WordsView | null => null,
    'reading:complete': (): MarkArticleCompletedResult => ({ status: 'missing' }),
    'reading:uncomplete': (): MarkArticleUncompletedResult => ({ status: 'missing' }),
    'reading:progress': (): ReadingProgressResult => ({ saved: false }),
    'reading:settings': (): ReadingSettingsResult | null => null,
    'reading:global-preferences': (): ReadingGlobalPreferences => ({
      silentCollection: false,
      marginNoteMode: 'all',
      lightMask: false
    }),
    'reading:global-preferences-save': (payload: {
      preferences: ReadingGlobalPreferences
    }): ReadingGlobalPreferencesResult => ({
      saved: true,
      preferences: payload.preferences
    }),
    'reading:collect': (): CollectSelectionResult => ({
      status: 'rejected',
      reason: 'article'
    }),
    'reading:collect-paper': (): CollectPaperSelectionResult => ({
      status: 'rejected',
      reason: 'target'
    })
  }
}

function entriesHandlers() {
  const missingNote = (): LearningNoteResult => ({ status: 'missing' })
  return {
    'entries:card': (): WordEntryCard | null => null,
    'entries:delete-sentence': (): DeleteEntrySentenceResult => ({ status: 'missing' }),
    'entries:restore-sentence': (): RestoreEntrySentenceResult => ({ status: 'missing' }),
    'entries:delete-paper-source': (): DeleteEntryPaperSourceResult => ({ status: 'missing' }),
    'entries:restore-paper-source': (): RestoreEntryPaperSourceResult => ({ status: 'missing' }),
    'entries:relink': (): RelinkEntryResult => ({ status: 'missing' }),
    'entries:dismiss-relink': (): DismissRelinkResult => ({ status: 'missing' }),
    'entries:list': (): EntryListResult => ({ total: 0, entries: [] }),
    'entries:page': (): EntryPage | null => null,
    'entries:sentence': (): EntrySentenceTarget | null => null,
    'entries:paper-target': (): EntryOccurrenceTarget | null => null,
    'entries:merge': (): MergeEntriesResult => ({ status: 'missing' }),
    'entries:main-form': (): ChangeMainFormResult => ({ status: 'missing' }),
    'entries:move-sentence': (): MoveEntrySentenceResult => ({ status: 'missing' }),
    'entries:reselect-sentence': (): ReselectEntrySentenceResult => ({ status: 'missing' }),
    'entries:reselect-paper-source': (): ReselectEntryPaperSourceResult => ({
      status: 'missing'
    }),
    'entries:later': (): SetEntryLaterResult => ({ status: 'missing' }),
    'entries:create-note': missingNote,
    'entries:update-note': missingNote,
    'entries:pin-note': missingNote,
    'entries:delete-note': missingNote,
    'entries:move-note': missingNote
  }
}

function instructionsHandlers() {
  return {
    'instructions:list': (): LearningInstructionList => ({ instructions: [] }),
    'instructions:create': (): LearningInstructionResult => ({
      status: 'rejected',
      reason: 'empty-name'
    }),
    'instructions:update': (): LearningInstructionResult => ({ status: 'missing' }),
    'instructions:copy': (): LearningInstructionResult => ({ status: 'missing' }),
    'instructions:delete': (): LearningInstructionResult => ({ status: 'missing' })
  }
}

function dictionaryHandlers() {
  return {
    'dictionary:lookup': (payload: { word: string }): DictionaryLookup => ({
      status: 'missing',
      query: payload.word.toLowerCase()
    })
  }
}

function pinsHandlers() {
  return {
    'pins:create': (): CreatePinResult => ({ status: 'rejected', reason: 'thread' }),
    'pins:board': (): PinBoard => ({
      threadId: null,
      threadPins: [],
      unfiledPins: [],
      unfiledCount: 0
    }),
    'pins:move': (): PinResult => ({ status: 'missing' }),
    'pins:delete': (): DeletePinResult => ({ status: 'missing' }),
    'pins:file-all': (): FileAllUnfiledResult => ({ status: 'filed', filed: [] }),
    'pins:restore': (): RestorePinsResult => ({ status: 'restored', pins: [] }),
    'pins:source': (): PinSourceResult => null
  }
}

const settingsOverview: SettingsOverview = {
  providers: [],
  activeProviderId: null,
  defaultModelRowId: null,
  activeModel: '',
  reading: {
    fontSize: 20,
    lineHeight: 1.8,
    annotationsVisible: true,
    weakHighlight: true
  },
  readingGlobal: {
    silentCollection: false,
    marginNoteMode: 'all',
    lightMask: false
  },
  theme: 'light',
  appVersion: '0.1.0',
  electronVersion: '45.0.0',
  dataDirectory: 'C:/data',
  lastBackup: null,
  lastSnapshot: null,
  backupDirectory: 'C:/data/backups',
  snapshotDirectory: 'C:/data/snapshots'
}

function uiHandlers() {
  return {
    'ui:preferences': () => ({ sidebarCollapsed: false }),
    'ui:sidebar': (payload: { collapsed: boolean }) => ({
      saved: true,
      collapsed: payload.collapsed
    }),
    'ui:titlebar-surface': (payload: { surface: 'chassis' | 'canvas' }) => ({
      applied: true,
      surface: payload.surface,
      theme: 'light' as const
    })
  }
}

function settingsHandlers() {
  return {
    'settings:overview': (): SettingsOverview => settingsOverview,
    'settings:provider-add': () => ({
      status: 'saved' as const,
      providerId: 'provider-1',
      providerKey: 'deepseek'
    }),
    'settings:provider-create': () => ({
      status: 'saved' as const,
      providerId: 'provider-2',
      providerKey: 'my-relay'
    }),
    'settings:provider-update': () => ({ status: 'saved' as const }),
    'settings:provider-model-add': () => ({ status: 'saved' as const }),
    'settings:provider-model-update': () => ({ status: 'saved' as const }),
    'settings:provider-model-delete': () => ({ status: 'deleted' as const }),
    'settings:provider-model-reorder': () => ({ status: 'saved' as const }),
    'settings:provider-default-model': () => ({
      status: 'saved' as const,
      defaultModelRowId: 'model-1'
    }),
    'settings:provider-activate': () => ({
      status: 'activated' as const,
      activeProviderId: 'provider-1'
    }),
    'settings:provider-delete': () => ({
      status: 'deleted' as const,
      activeCleared: false
    }),
    'settings:provider-credential': () => ({
      status: 'saved' as const,
      authMode: 'stored' as const,
      clearedStored: false
    }),
    'settings:provider-models-fetch': () => ({
      status: 'fetched' as const,
      candidates: []
    }),
    'settings:provider-test': () => ({
      status: 'verified' as const,
      checkedAt: '2026-11-21T00:00:00.000Z',
      persisted: true
    }),
    'settings:reading-save': () => ({
      saved: true,
      preferences: settingsOverview.reading
    }),
    'settings:theme-save': () => ({ saved: true, theme: 'light' as const }),
    'settings:backup-create': () => ({
      status: 'cancelled' as const,
      overview: settingsOverview
    }),
    'settings:restore-pick': () => ({ status: 'cancelled' as const }),
    'settings:restore': () => ({
      status: 'rejected' as const,
      reason: 'missing' as const,
      overview: settingsOverview
    }),
    'settings:open-data-directory': () => ({ opened: true, path: 'C:/data' }),
    'pdf:pick-file': () => ({ status: 'cancelled' as const }),
    'pdf:preview-start': (payload: { requestId: string }) => ({
      status: 'cancelled' as const,
      requestId: payload.requestId
    }),
    'pdf:preview-cancel': () => ({ cancelled: false }),
    'pdf:read-bytes': () => ({ status: 'missing' as const, message: 'missing' }),
    'pdf:import-plan': () => ({
      status: 'stale' as const,
      reason: 'preview-changed' as const,
      message: 'stale'
    }),
    'pdf:import-confirm': () => ({
      status: 'stale' as const,
      reason: 'preview-changed' as const,
      message: 'stale'
    }),
    'pdf:preview-proofread-preview': () => ({ status: 'stale' as const, message: 'stale' }),
    'pdf:preview-proofread-apply': () => ({ status: 'stale' as const, message: 'stale' }),
    'paper:review-load': () => null,
    'paper:review-preview': () => ({ status: 'missing' as const, message: 'missing' }),
    'paper:review-apply': () => ({ status: 'missing' as const, message: 'missing' }),
    'paper:review-relocate-source': () => ({ status: 'cancelled' as const }),
    'paper:unit-proofread-load': () => null,
    'paper:unit-proofread-preview': () => ({
      status: 'missing' as const,
      message: 'missing'
    }),
    'paper:unit-proofread-apply': () => ({
      status: 'missing' as const,
      message: 'missing'
    })
  }
}

describe('registerIpcHandlers', () => {
  it('按契约注册每个 channel，调用时转给对应处理函数并传入调用事件', () => {
    const { ipc, registered } = fakeIpcMain()
    const received: unknown[] = []
    const events: IpcInvokeEvent[] = []

    registerIpcHandlers(ipc, {
      ...chatHandlers(),
      ...libraryHandlers(),
      ...searchHandlers(),
      ...readingHandlers(),
      ...entriesHandlers(),
      ...instructionsHandlers(),
      ...pinsHandlers(),
      ...dictionaryHandlers(),
      ...settingsHandlers(),
      ...uiHandlers(),
      'app:bootstrap': (payload, event) => {
        received.push(payload)
        events.push(event)
        return bootstrap
      },
      'app:epoch': () => 0,
      'counts:summary': (): NavCounts => ({ entries: 0, articles: 0, unfiled: 0 })
    }, { isLibraryEpoch: () => true })

    expect([...registered.keys()].sort()).toEqual([...IPC_CHANNELS].sort())
    const listener = registered.get('app:bootstrap')
    expect(listener).toBeDefined()
    const event: IpcInvokeEvent = { sender: { send() {} } }
    expect(listener?.(event, undefined)).toEqual(bootstrap)
    expect(received).toEqual([undefined])
    expect(events).toEqual([event])
  })

  it('恢复备份后，旧文档带着旧代次的请求在进处理函数前被拒绝；新代次与领代次请求照常通过', () => {
    const { ipc, registered } = fakeIpcMain()
    let calls = 0
    registerIpcHandlers(
      ipc,
      {
        ...chatHandlers(),
        ...libraryHandlers(),
        ...searchHandlers(),
        ...readingHandlers(),
        ...entriesHandlers(),
        ...instructionsHandlers(),
        ...pinsHandlers(),
        ...dictionaryHandlers(),
        ...settingsHandlers(),
        ...uiHandlers(),
        'app:bootstrap': () => bootstrap,
        'app:epoch': () => 1,
        'counts:summary': () => {
          calls += 1
          return { entries: 1, articles: 63, unfiled: 0 }
        }
      },
      { isLibraryEpoch: (epoch) => epoch === 1 }
    )

    const event: IpcInvokeEvent = { sender: { send() {} } }
    const counts = registered.get('counts:summary')
    expect(() => counts?.(event, undefined, 0)).toThrow('本机资料库已经换过')
    // 没带代次的请求同样拒绝，不能靠省略第三个参数绕过。
    expect(() => counts?.(event, undefined)).toThrow('本机资料库已经换过')
    expect(calls).toBe(0)
    expect(counts?.(event, undefined, 1)).toEqual({ entries: 1, articles: 63, unfiled: 0 })
    expect(calls).toBe(1)

    // 旧文档也要能领到新代次（它随后会重新载入），否则恢复后永远无法重新进入界面。
    expect(registered.get('app:epoch')?.(event, undefined, 0)).toBe(1)
  })

  it('模型服务写入只走 provider 表：自定义创建与模型 CRUD 都在契约里；获取模型与显式测试连接都已接入', () => {
    expect(IPC_CHANNELS).toContain('settings:overview')
    expect(IPC_CHANNELS).toEqual(
      expect.arrayContaining([
        'settings:provider-add',
        'settings:provider-create',
        'settings:provider-update',
        'settings:provider-model-add',
        'settings:provider-model-update',
        'settings:provider-model-delete',
        'settings:provider-model-reorder',
        'settings:provider-default-model',
        'settings:provider-activate',
        'settings:provider-delete',
        'settings:provider-credential',
        'settings:provider-models-fetch',
        'settings:provider-test'
      ])
    )
    expect(
      IPC_CHANNELS.filter((channel) => channel.startsWith('settings:profile-'))
    ).toEqual([])
  })

  it('界面偏好读写与标题栏表面同步进入契约，启动值带侧栏折叠状态', () => {
    expect(IPC_CHANNELS).toEqual(
      expect.arrayContaining([
        'ui:preferences',
        'ui:sidebar',
        'ui:titlebar-surface',
        'search:shortcuts'
      ])
    )
    expect(bootstrap.sidebarCollapsed).toBe(false)
  })

  it('收回已读完进入契约，处理函数把清完成标记的结果带回', () => {
    expect(IPC_CHANNELS).toEqual(expect.arrayContaining(['reading:uncomplete']))

    const { ipc, registered } = fakeIpcMain()
    registerIpcHandlers(ipc, {
      ...chatHandlers(),
      ...libraryHandlers(),
      ...searchHandlers(),
      ...readingHandlers(),
      ...entriesHandlers(),
      ...instructionsHandlers(),
      ...pinsHandlers(),
      ...dictionaryHandlers(),
      ...settingsHandlers(),
      ...uiHandlers(),
      'app:bootstrap': () => bootstrap,
      'app:epoch': () => 0,
      'counts:summary': (): NavCounts => ({ entries: 0, articles: 0, unfiled: 0 })
    }, { isLibraryEpoch: () => true })
    expect(
      registered.get('reading:uncomplete')?.(undefined, { sender: { send() {} } })
    ).toEqual({ status: 'missing' })
  })

  it('本篇未整理词打包进入契约，处理函数带回空结果', () => {
    expect(IPC_CHANNELS).toEqual(expect.arrayContaining(['chat:pack-article']))

    const { ipc, registered } = fakeIpcMain()
    registerIpcHandlers(ipc, {
      ...chatHandlers(),
      ...libraryHandlers(),
      ...searchHandlers(),
      ...readingHandlers(),
      ...entriesHandlers(),
      ...instructionsHandlers(),
      ...pinsHandlers(),
      ...dictionaryHandlers(),
      ...settingsHandlers(),
      ...uiHandlers(),
      'app:bootstrap': () => bootstrap,
      'app:epoch': () => 0,
      'counts:summary': (): NavCounts => ({ entries: 0, articles: 0, unfiled: 0 })
    }, { isLibraryEpoch: () => true })
    expect(
      registered.get('chat:pack-article')?.(
        { articleId: 'article-1' },
        { sender: { send() {} } }
      )
    ).toEqual({ status: 'missing' })
  })

  it('阅读全局偏好读写进入契约，处理函数带回静默 / 眉批 / 轻遮三态', () => {
    expect(IPC_CHANNELS).toEqual(
      expect.arrayContaining(['reading:global-preferences', 'reading:global-preferences-save'])
    )
    const { ipc, registered } = fakeIpcMain()
    registerIpcHandlers(ipc, {
      ...chatHandlers(),
      ...libraryHandlers(),
      ...searchHandlers(),
      ...readingHandlers(),
      ...entriesHandlers(),
      ...instructionsHandlers(),
      ...pinsHandlers(),
      ...dictionaryHandlers(),
      ...settingsHandlers(),
      ...uiHandlers(),
      'app:bootstrap': () => bootstrap,
      'app:epoch': () => 0,
      'counts:summary': (): NavCounts => ({ entries: 0, articles: 0, unfiled: 0 })
    }, { isLibraryEpoch: () => true })
    expect(
      registered.get('reading:global-preferences')?.(undefined, { sender: { send() {} } })
    ).toEqual({ silentCollection: false, marginNoteMode: 'all', lightMask: false })
    expect(
      registered.get('reading:global-preferences-save')?.(
        undefined,
        { preferences: { silentCollection: true, marginNoteMode: 'mine', lightMask: true } }
      )
    ).toEqual({
      saved: true,
      preferences: { silentCollection: true, marginNoteMode: 'mine', lightMask: true }
    })
  })

  it('契约里的 channel 没有处理函数时启动即报错', () => {    const { ipc } = fakeIpcMain()

    expect(() =>
      registerIpcHandlers(
        ipc,
        { ...chatHandlers() } as unknown as IpcHandlers,
        { isLibraryEpoch: () => true }
      )
    ).toThrow(/app:bootstrap/)
  })

  it('出现契约之外的 channel 时启动即报错', () => {
    const { ipc } = fakeIpcMain()
    const handlers = {
      ...chatHandlers(),
      ...libraryHandlers(),
      ...searchHandlers(),
      ...readingHandlers(),
      ...entriesHandlers(),
      ...instructionsHandlers(),
      ...pinsHandlers(),
      ...dictionaryHandlers(),
      ...settingsHandlers(),
      ...uiHandlers(),
      'app:bootstrap': () => bootstrap,
      'app:epoch': () => 0,
      'counts:summary': (): NavCounts => ({ entries: 0, articles: 0, unfiled: 0 }),
      'app:not-in-contract': () => bootstrap
    } as unknown as IpcHandlers

    expect(() =>
      registerIpcHandlers(ipc, handlers, { isLibraryEpoch: () => true })
    ).toThrow(/app:not-in-contract/)
  })
})
