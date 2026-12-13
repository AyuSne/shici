import type { Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSampleCetPdf } from '../../src/testing/pdf-fixture'
import { expect, test } from '../fixtures/app'
import { LEGACY_TITLE, seedLegacyCorpusLibrary } from '../fixtures/legacy-library'
import { nav, openPaperSet, selectWithin } from '../fixtures/paper-ui'
import { seedPaperVariant, sourceHash } from '../fixtures/paper-restore'

/**
 * 工单 #125 的打包版关键路径：
 * - 无开发环境、无模型密钥、无仓库 PDF 时离线启动，随包 21 套 / 63 篇可用；
 * - 选词、词条回查与重启后保留；
 * - 旧版资料库首次打开时升级并补齐完整试卷，自定义篇名与收词不丢；
 * - 原卷对照依赖（pdf.js 资源）可用，缺原件时明确说明、待核对进度仍在。
 *
 * 打包版无法替换系统文件选择器，因此「选择本机 PDF → 预览 → 确认导入」的完整
 * 入口仍由开发版 E2E 覆盖；打包产物只验证其依赖与已导入原卷的对照。
 */

let workspace: string

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'english-learning-packaged-acceptance-'))
})

test.afterAll(async () => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** 离线、无密钥、无开发态资源覆盖的启动环境。 */
function offlineEnvironment(): Record<string, string> {
  return {
    DEEPSEEK_API_KEY: '',
    DEEPSEEK_BASE_URL: '',
    DEEPSEEK_MODEL: '',
    CORPUS_DIRECTORY: '',
    DICTIONARY_DIRECTORY: ''
  }
}

async function openEntry(page: Page, mainForm: string): Promise<void> {
  await nav(page, '词条').click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await page.locator('.entries-row').filter({ hasText: mainForm }).first().click()
  const main = page.getByRole('region', { name: '词条内容' })
  await expect(main.getByRole('heading', { level: 2 })).toHaveText(mainForm)
}

test('打包产物离线启动：21 套可读、选词与重启后保留', async ({ launch }) => {
  const first = await launch({ packaged: true, env: offlineEnvironment() })
  const page = first.page

  await expect(page).toHaveTitle('拾词')
  await expect(page.getByRole('heading', { name: '先读一篇' })).toBeVisible()
  await expect(nav(page, '文章库').locator('[data-nav-count="articles"]')).toHaveText('63')

  const set = await openPaperSet(page)
  await expect(page.locator('.library-count')).toHaveText(
    '7 个场次 · 21 套卷 · 175 个单元 · 63 篇'
  )

  // 单篇阅读：从文章库选一篇，继续阅读能看到重排正文。
  await set.locator('.library-row').first().click()
  const articleDetail = page.getByRole('complementary', { name: '文章详情' })
  await articleDetail.getByRole('button', { name: '继续阅读' }).click()
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  const paperSet = await openPaperSet(page)

  await paperSet.locator('[data-paper-open="cet6-2026-06-s1"]').click()
  await expect(page.locator('.paper-reading')).toBeVisible()
  await expect(page.locator('body')).toContainText('六级 · 2026年6月 · 第1套')

  // 阅读正文圈词；选词卡给出词头，收起后正文高亮。
  const bodySelector = '[data-paper-unit="cet6-2026-06-s1-c1"] [data-paragraph-id="2"]'
  await selectWithin(page, bodySelector, 'harassment')
  const collected = page.getByRole('complementary', { name: '选词结果' })
  await expect(collected.locator('.reading-panel-word')).toHaveText('harassment')
  await collected.getByRole('button', { name: '关闭' }).click()
  await expect(page.locator(`${bodySelector} .reading-collected`)).toHaveText('harassment')

  // 词条页回查到原句。
  await openEntry(page, 'harassment')
  const entryMain = page.getByRole('region', { name: '词条内容' })
  await expect(entryMain.getByText(/已收集 1 条原句/)).toBeVisible()
  await entryMain.locator('.entry-sentence').first().hover()
  await entryMain
    .locator('.entry-sentence')
    .first()
    .getByRole('button', { name: '回到原文' })
    .click()
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(page.locator('.reading-context')).toContainText('来自词条 harassment')

  // 重启后仍是同一份资料库、同一条原句。
  await first.close()
  const second = await launch({
    packaged: true,
    env: offlineEnvironment(),
    userDataDirectory: first.userDataDirectory
  })
  await expect(
    nav(second.page, '文章库').locator('[data-nav-count="articles"]')
  ).toHaveText('63')
  await openEntry(second.page, 'harassment')
  await expect(
    second.page
      .getByRole('region', { name: '词条内容' })
      .getByRole('heading', { level: 2 })
  ).toHaveText('harassment')
  await expect(
    second.page.getByRole('region', { name: '词条内容' }).getByText(/已收集 1 条原句/)
  ).toBeVisible()
  await second.close()
})

test('打包产物从旧版资料库升级：补齐 21 套并保留自定义篇名与收词', async ({ launch }) => {
  const userData = join(workspace, 'legacy-upgrade')
  await mkdir(userData, { recursive: true })
  seedLegacyCorpusLibrary(userData)

  const { page } = await launch({
    packaged: true,
    userDataDirectory: userData,
    env: offlineEnvironment()
  })
  const set = await openPaperSet(page)
  await expect(page.locator('.library-count')).toHaveText(
    '7 个场次 · 21 套卷 · 175 个单元 · 63 篇'
  )

  // 自定义篇名仍在文章库里。
  await expect(set.locator('.library-row').filter({ hasText: LEGACY_TITLE })).toBeVisible()

  // 旧库收下的原句仍能回到词条页，且正文文字与出处还在。
  await openEntry(page, 'harassment')
  const main = page.getByRole('region', { name: '词条内容' })
  await expect(main.getByText(/已收集 1 条原句/)).toBeVisible()
  await expect(main.locator('.entry-sentence-text').first()).toContainText('harassment')
})

test('打包产物原卷对照：依赖可用，缺原件时说明原因并保留待核对', async ({ launch }) => {
  const userData = join(workspace, 'viewer')
  await mkdir(userData, { recursive: true })
  const sourcePath = join(workspace, 'packaged-source.pdf')
  const bytes = buildSampleCetPdf({
    examType: 'cet6',
    header: '2026 年 6 月大学英语六级考试真题（第 1 套）'
  })
  await writeFile(sourcePath, bytes)
  const originalHash = sourceHash(sourcePath)
  seedPaperVariant(userData, 'A', {
    source: { filePath: sourcePath, sha256: originalHash },
    reviewPage: 2
  })

  // 第一次：原件在，打包产物内的 pdf.js 资源能把原页画出来。
  const first = await launch({ packaged: true, userDataDirectory: userData, env: offlineEnvironment() })
  const set = await openPaperSet(first.page)
  await set.getByRole('button', { name: '整卷', exact: true }).click()
  const detail = first.page.getByRole('complementary', { name: '文章详情' })
  await expect(detail.getByRole('region', { name: '本卷待核对项' })).toBeVisible()
  await detail.getByRole('button', { name: '核对原页' }).first().click()
  const dialog = first.page.getByRole('dialog', { name: '本卷待核对项原页对照' })
  await expect(dialog.locator('canvas.pdf-canvas')).toBeVisible()
  // 打包产物里的原页校对编辑器也能打开；实际差异预览与写回由开发版 E2E 覆盖。
  await dialog.getByRole('button', { name: '开始校对' }).click()
  const editor = dialog.getByRole('region', { name: '原页校对编辑区' })
  await expect(editor).toBeVisible()
  await editor.getByRole('button', { name: '取消校对' }).click()
  await dialog.getByRole('button', { name: '关闭核对' }).click()
  await first.close()

  // 第二次：源件被移走，仍能读已确认文本，待核对进度不丢，原页明确说明缺件。
  await rm(sourcePath)
  const second = await launch({
    packaged: true,
    userDataDirectory: userData,
    env: offlineEnvironment()
  })
  const setAgain = await openPaperSet(second.page)
  await setAgain.getByRole('button', { name: '整卷', exact: true }).click()
  const detailAgain = second.page.getByRole('complementary', { name: '文章详情' })
  await expect(detailAgain.getByRole('region', { name: '本卷待核对项' })).toContainText(
    'A 库待核对'
  )
  await detailAgain.getByRole('button', { name: '核对原页' }).first().click()
  const dialogAgain = second.page.getByRole('dialog', { name: '本卷待核对项原页对照' })
  await expect(dialogAgain.getByRole('alert')).toContainText(
    '原 PDF 文件已不存在或被移动'
  )
})
