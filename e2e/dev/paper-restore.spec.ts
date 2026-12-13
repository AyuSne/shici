import type { ElectronApplication, Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBackup } from '../../src/main/data/backup'
import { openDatabase } from '../../src/main/db/database'
import { buildSampleCetPdf } from '../../src/testing/pdf-fixture'
import { expect, test } from '../fixtures/app'
import { holdIpcCall } from '../fixtures/bridge'
import { databasePath } from '../fixtures/database'
import { nav, openLibrary, openPaperSet } from '../fixtures/paper-ui'
import {
  ARTICLE_ID,
  PAPER_ID,
  seedPaperVariant,
  sourceHash,
  variantSeed,
  type Variant
} from '../fixtures/paper-restore'

/**
 * 工单 #125 的备份恢复验收：
 * - 独立的 A、B 两本资料库交替恢复，整卷结构、待核对、人工修正、改名删除、
 *   原句快照与学习关联都跟着各自的库走；
 * - 恢复前自动留快照、取消不写入；
 * - 恢复后旧库晚到的保存、撤回、解析与确认不污染新库；
 * - 缺原件仍能读已确认文本、保留待核对进度，并可重新指定按 SHA-256 核验。
 */

let workspace: string
let backupA: string
let backupB: string
let previewPdf: string

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'english-learning-paper-restore-'))
  backupA = await seedAndBackup('A', 'A')
  backupB = await seedAndBackup('B', 'B')
  previewPdf = join(workspace, 'confirm-after-restore.pdf')
  await writeFile(
    previewPdf,
    buildSampleCetPdf({
      examType: 'cet6',
      header: '2029 年 6 月大学英语六级考试真题（第 1 套）'
    })
  )
})

test.afterAll(async () => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function seedAndBackup(variant: Variant, label: string): Promise<string> {
  const directory = join(workspace, `library-${label}`)
  await mkdir(directory, { recursive: true })
  const sourcePath = join(workspace, `source-${label}.pdf`)
  await writeFile(
    sourcePath,
    buildSampleCetPdf({
      examType: 'cet6',
      header: '2026 年 6 月大学英语六级考试真题（第 1 套）'
    })
  )
  seedPaperVariant(directory, variant, {
    source: { filePath: sourcePath, sha256: sourceHash(sourcePath) },
    reviewPage: 2
  })
  const database = openDatabase(databasePath(directory))
  try {
    const backup = await createBackup(database, {
      file: join(workspace, `library-${label}.db`),
      now: label === 'A' ? '2026-12-13T00:10:00.000Z' : '2026-12-13T00:11:00.000Z'
    })
    return backup.file
  } finally {
    database.close()
  }
}

async function stubOpenDialog(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [filePath]
    })) as unknown as typeof dialog.showOpenDialog
  }, file)
}

/** 从设置页走真实恢复流程；恢复成功后界面会重新载入。 */
async function restore(page: Page, app: ElectronApplication, file: string): Promise<void> {
  await stubOpenDialog(app, file)
  await nav(page, '设置').click()
  await expect(page.getByRole('heading', { name: '设置', level: 1 })).toBeVisible()
  await page
    .getByRole('tablist', { name: '设置分区' })
    .getByRole('tab', { name: '数据', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: '数据' })).toBeVisible()

  const reloaded = page.waitForEvent('load')
  await page.getByRole('button', { name: '从备份恢复…' }).click()
  const confirm = page.getByRole('alertdialog', { name: '确认恢复' })
  await expect(confirm).toContainText('恢复将替换当前资料，替换前会自动备份')
  await confirm.getByRole('button', { name: '恢复', exact: true }).click()
  await reloaded
  await expect(page.getByRole('heading', { name: '设置', level: 1 })).toBeVisible()
}

/** 逐项核对一本库恢复后应有的阅读与学习资料。 */
async function verifyVariant(page: Page, variant: Variant): Promise<void> {
  const seed = variantSeed(variant)
  const set = await openPaperSet(page)

  await expect(page.locator('.library-count')).toHaveText(
    '7 个场次 · 21 套卷 · 174 个单元 · 62 篇'
  )

  // 自定义篇名跟着库走；被主动删除的那一篇不因恢复而复活。
  await expect(set.locator('.library-row').filter({ hasText: seed.renamedTitle })).toHaveCount(1)
  const deletedKind = seed.deletedArticleId.endsWith('-c2')
    ? '仔细阅读 Passage Two'
    : '长篇匹配'
  await expect(set.locator('.library-row').filter({ hasText: deletedKind })).toHaveCount(0)

  // 整卷结构、待核对进度、人工修正与阅读位置都在这一套里。
  await set.getByRole('button', { name: '整卷', exact: true }).click()
  const detail = page.getByRole('complementary', { name: '文章详情' })
  await expect(detail.locator('.library-detail-title')).toHaveText('六级 · 2026年6月 · 第1套')
  await expect(detail.getByRole('region', { name: '本卷待核对项' })).toContainText(seed.reviewReason)
  await expect(detail.locator('.library-paper-unit-list')).toContainText(seed.writingLabel)
  await expect(detail.locator('.library-paper-unit-list')).toContainText(seed.renamedTitle)
  await expect(detail.locator('.library-meta')).toContainText('8 个单元 · 2 篇')
  await expect(detail.locator('.library-meta')).toContainText('上次停在')
  await expect(detail.locator('.library-meta')).toContainText(/第 \d+ 段第 \d+ 句/)

  // 收词、学习内容与「已读完」进度：A 库正文加选项两处，B 库只有正文一处。
  await nav(page, '词条').click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await page.locator('.entries-row').filter({ hasText: 'harassment' }).first().click()
  const entryMain = page.getByRole('region', { name: '词条内容' })
  await expect(entryMain.getByRole('heading', { level: 2 })).toHaveText('harassment')
  if (seed.collectOption) {
    await expect(entryMain.getByText(/已收集 1 条原句 · 卷面 1 处/)).toBeVisible()
  } else {
    await expect(entryMain.getByText(/已收集 1 条原句/)).toBeVisible()
    await expect(entryMain.locator('.entry-paper-group')).toHaveCount(0)
  }

  const notesToggle = page.getByRole('button', { name: /^词典与学习内容/ })
  if ((await notesToggle.getAttribute('aria-expanded')) !== 'true') {
    await notesToggle.click()
  }
  await expect(page.locator('.entry-note-body')).toContainText(seed.note)

  const pendingSection = page.getByRole('region', { name: '待重新关联的旧出处' })
  if (variant === 'A') {
    await expect(pendingSection).toBeVisible()
    await expect(pendingSection).toContainText('online harassment')
    await expect(pendingSection).toContainText('所选词所在的原文已经变化')
  } else {
    await expect(pendingSection).toHaveCount(0)
  }

  await expect(nav(page, '文章库').locator('[data-nav-count="articles"]')).toHaveText('62')
  await expect(nav(page, '词条').locator('[data-nav-count="entries"]')).toHaveText('1')
}

test('A/B 交替恢复：整卷结构、待核对、人工修正、改名删除、原句与学习内容都跟着库走', async ({
  launch
}) => {
  const target = join(workspace, 'target-alternate')
  await mkdir(target, { recursive: true })
  const { page, electronApp } = await launch({ userDataDirectory: target })
  if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

  await restore(page, electronApp, backupA)
  await verifyVariant(page, 'A')

  await restore(page, electronApp, backupB)
  await verifyVariant(page, 'B')

  // 取消恢复不写入：确认弹层里点取消后仍是 B 库，没有留下 A 的痕迹。
  await stubOpenDialog(electronApp, backupA)
  await nav(page, '设置').click()
  await page
    .getByRole('tablist', { name: '设置分区' })
    .getByRole('tab', { name: '数据', exact: true })
    .click()
  await page.getByRole('button', { name: '从备份恢复…' }).click()
  const canceled = page.getByRole('alertdialog', { name: '确认恢复' })
  await expect(canceled).toContainText('library-A.db')
  await canceled.getByRole('button', { name: '取消' }).click()
  await expect(canceled).toHaveCount(0)
  await verifyVariant(page, 'B')

  // 再换回 A：两本库各自独立，不会被上一次恢复的 B 覆盖。
  await restore(page, electronApp, backupA)
  await verifyVariant(page, 'A')
})

test('旧库晚到的保存与撤回不写进新库', async ({ launch }) => {
  const target = join(workspace, 'target-late-writes')
  await mkdir(target, { recursive: true })
  const { page, electronApp } = await launch({ userDataDirectory: target })
  if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

  await restore(page, electronApp, backupA)

  // 1. A 的学习内容保存还挂在主进程里，用户已经恢复 B。
  const noteGate = await holdIpcCall(electronApp, 'entries:create-note')
  await page.evaluate(() => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    void api
      .invoke('entries:list', { query: 'harassment' })
      .then((listing) => {
        const entryId = (listing as { entries: { id: string }[] }).entries[0]?.id
        if (entryId === undefined) throw new Error('没有 harassment 词条')
        return api.invoke('entries:create-note', {
          entryId,
          body: 'A 库迟到保存，不该写进 B'
        })
      })
      .catch(() => undefined)
  })
  await expect.poll(noteGate.pending).toBe(true)

  await restore(page, electronApp, backupB)
  await noteGate.release()
  await page.waitForTimeout(500)

  const notes = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    const listing = (await api.invoke('entries:list', { query: 'harassment' })) as {
      entries: { id: string }[]
    }
    const entryId = listing.entries[0]?.id
    if (entryId === undefined) throw new Error('没有 harassment 词条')
    const pageData = (await api.invoke('entries:page', { entryId })) as {
      notes: { body: string }[]
    }
    return pageData.notes.map((note) => note.body)
  })
  expect(notes).toEqual([variantSeed('B').note])

  // 2. A 的「收回已读完」迟到：B 的已读完不能被清掉。
  await restore(page, electronApp, backupA)
  const undoGate = await holdIpcCall(electronApp, 'reading:uncomplete')
  await page.evaluate((articleId) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    void api
      .invoke('reading:uncomplete', { articleId })
      .catch(() => undefined)
  }, ARTICLE_ID)
  await expect.poll(undoGate.pending).toBe(true)

  await restore(page, electronApp, backupB)
  await undoGate.release()
  await page.waitForTimeout(500)

  const progress = await page.evaluate(async (articleId) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    const detail = (await api.invoke('library:detail', { articleId })) as {
      progress: { state: string }
    } | null
    return detail?.progress.state ?? 'missing'
  }, ARTICLE_ID)
  expect(progress).toBe('completed')
})

test('旧库已就绪的预览确认不能把试卷写进新库', async ({ launch }) => {
  const target = join(workspace, 'target-late-confirm')
  await mkdir(target, { recursive: true })
  const { page, electronApp } = await launch({ userDataDirectory: target })
  if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

  await restore(page, electronApp, backupA)
  await stubOpenDialog(electronApp, previewPdf)
  const picked = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('pdf:pick-file', undefined)
  })
  if ((picked as { status: string }).status !== 'picked') throw new Error('没有选中预览 PDF')
  const filePath = (picked as { filePath: string }).filePath

  const started = await page.evaluate(async (targetPath) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('pdf:preview-start', {
      requestId: 'e2e-confirm-after-restore',
      filePath: targetPath
    })
  }, filePath)
  if ((started as { status: string }).status !== 'ready') throw new Error('预览没有准备好')
  const previewId = (started as { previewId: string }).previewId

  // 旧文档还挂起一次解析：换库后才放行，主进程必须在进处理函数前按代次拒绝。
  const gateKey = '__e2eLateParseRelease'
  await electronApp.evaluate(({ ipcMain }, key) => {
    type Handler = Parameters<typeof ipcMain.handle>[1]
    const handlers = (ipcMain as typeof ipcMain & {
      _invokeHandlers: Map<string, Handler>
    })._invokeHandlers
    const original = handlers.get('pdf:preview-start')
    if (!original) throw new Error('没有注册 pdf:preview-start')
    ipcMain.removeHandler('pdf:preview-start')
    ipcMain.handle('pdf:preview-start', async (...args) => {
      await new Promise<void>((resolve) => {
        ;(globalThis as Record<string, unknown>)[key] = resolve
      })
      try {
        const result = await original(...args)
        ;(globalThis as Record<string, unknown>).__e2eLateParse = { result }
        return result
      } catch (error) {
        ;(globalThis as Record<string, unknown>).__e2eLateParse = {
          error: error instanceof Error ? error.message : String(error)
        }
        throw error
      }
    })
  }, gateKey)
  await page.evaluate((targetPath) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    void api
      .invoke('pdf:preview-start', { requestId: 'e2e-late-parse', filePath: targetPath })
      .catch(() => undefined)
  }, filePath)
  await expect
    .poll(() =>
      electronApp.evaluate((_electron, key) => key in globalThis, gateKey)
    )
    .toBe(true)

  // 换库后，旧预览版本作废，迟到的确认只能返回 stale。
  await restore(page, electronApp, backupB)
  await electronApp.evaluate((_electron, key) => {
    const globals = globalThis as Record<string, unknown>
    const release = globals[key]
    if (typeof release !== 'function') throw new Error('没有待放行的解析')
    delete globals[key]
    release()
  }, gateKey)
  await expect
    .poll(() =>
      electronApp.evaluate(() => {
        const recorded = (globalThis as Record<string, unknown>).__e2eLateParse as
          | { error?: string }
          | undefined
        return recorded?.error ?? null
      })
    )
    .not.toBeNull()
  const lateParseError = await electronApp.evaluate(() => {
    const recorded = (globalThis as Record<string, unknown>).__e2eLateParse as
      | { error?: string }
      | undefined
    return recorded?.error ?? ''
  })
  expect(lateParseError).toContain('本机资料库已经换过')

  const confirm = await page.evaluate(async (id) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('pdf:import-confirm', {
      previewId: id,
      expectedPlanHash: 'whatever'
    })
  }, previewId)
  expect(confirm).toMatchObject({ status: 'stale' })

  const plan = await page.evaluate(async (id) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('pdf:import-plan', { previewId: id })
  }, previewId)
  expect(plan).toMatchObject({ status: 'stale' })

  const imported = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('library:paper-detail', { paperId: 'cet6-2029-06-s1' })
  })
  expect(imported).toBeNull()
  const listing = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('library:list', undefined)
  })
  expect(listing).toMatchObject({ paperCount: 21 })
})

test('缺原件仍可读、待核对进度保留，重新指定按 SHA-256 核验', async ({ launch }) => {
  const sourcePath = join(workspace, 'missing-source.pdf')
  const bytes = buildSampleCetPdf({
    examType: 'cet6',
    header: '2030 年 6 月大学英语六级考试真题（第 1 套）'
  })
  await writeFile(sourcePath, bytes)
  const originalHash = sourceHash(sourcePath)

  const seeded = join(workspace, 'library-missing')
  await mkdir(seeded, { recursive: true })
  seedPaperVariant(seeded, 'A', {
    source: { filePath: sourcePath, sha256: sourceHash(sourcePath) },
    reviewPage: 2
  })
  const database = openDatabase(databasePath(seeded))
  let missingBackup: string
  try {
    const backup = await createBackup(database, {
      file: join(workspace, 'library-missing.db'),
      now: '2026-12-13T00:20:00.000Z'
    })
    missingBackup = backup.file
  } finally {
    database.close()
  }
  // 备份只带来源引用，不带 PDF 本体；源件被移走后仍应能读已确认文本。
  await rm(sourcePath)

  const target = join(workspace, 'target-missing')
  await mkdir(target, { recursive: true })
  const { page, electronApp } = await launch({ userDataDirectory: target })
  if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
  await restore(page, electronApp, missingBackup)

  const set = await openPaperSet(page)
  await set.getByRole('button', { name: '整卷', exact: true }).click()
  const detail = page.getByRole('complementary', { name: '文章详情' })
  await expect(detail.getByRole('region', { name: '本卷待核对项' })).toContainText(
    variantSeed('A').reviewReason
  )

  // 正文与卷面文字仍在库里，打开整卷能读。
  await detail.getByRole('button', { name: '整卷连读' }).click()
  await expect(page.locator('.paper-reading')).toBeVisible()
  await expect(page.locator('body')).toContainText('harassment')
  await openLibrary(page)

  // 待核对项仍在原页对照里；缺件时明确说明，进度不丢。
  const setAgain = await openPaperSet(page)
  await setAgain.getByRole('button', { name: '整卷', exact: true }).click()
  const detailAgain = page.getByRole('complementary', { name: '文章详情' })
  await detailAgain.getByRole('button', { name: '核对原页' }).first().click()
  const reviewDialog = page.getByRole('dialog', { name: '本卷待核对项原页对照' })
  await expect(reviewDialog).toBeVisible()
  await expect(reviewDialog.getByRole('alert')).toContainText(
    '原 PDF 文件已不存在或被移动'
  )
  await expect(reviewDialog).toContainText(variantSeed('A').reviewReason)

  // 重新指定一份同指纹的原件：通过核验后原页恢复显示，原文件只读。
  const restoredPath = join(workspace, 'restored-source.pdf')
  await stubOpenDialog(electronApp, restoredPath)
  await writeFile(restoredPath, bytes)
  await reviewDialog.getByRole('button', { name: '重新指定原 PDF' }).click()
  await expect(page.getByRole('status')).toContainText('已核验并重新关联原 PDF')
  await expect(reviewDialog.locator('canvas.pdf-canvas')).toBeVisible()
  const relocated = await page.evaluate(async (paperId) => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('paper:review-load', {
      paperId,
      reviewItemId: `${paperId}:rev:A`
    })
  }, PAPER_ID)
  expect(relocated).toMatchObject({
    source: { filePath: restoredPath, sha256: originalHash }
  })
})
