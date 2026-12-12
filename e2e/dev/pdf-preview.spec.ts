import type { ElectronApplication, Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSampleCetPdf, buildSyntheticPdf } from '../../src/testing/pdf-fixture'
import { expect, test } from '../fixtures/app'

let workspace: string

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'shici-pdf-preview-e2e-'))
})

test.afterAll(async () => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function stubOpenPdfDialog(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [filePath]
    })) as unknown as typeof dialog.showOpenDialog
  }, file)
}

async function openLibrary(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' })
    .click()
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
}

test.describe('本机四六级 PDF 离线识别与安全预览', () => {
  test('混排与答案隔离样本：结构识别、异常直达原页、排除答案、关闭后不改正式资料', async ({
    launch
  }) => {
    const samplePdf = join(workspace, 'renamed-cet4-mixed.pdf')
    await writeFile(
      samplePdf,
      buildSampleCetPdf({
        examType: 'cet4',
        doubleColumnOptions: true,
        crossPageHyphen: true,
        missingQuestion48: true,
        incompleteWordBank: true,
        appendAnswerBooklet: true,
        injectInlineAnswerLeak: true
      })
    )

    const { page, electronApp } = await launch()
    if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(page)
    const countBefore = await page.locator('.library-count').textContent()

    await stubOpenPdfDialog(electronApp, samplePdf)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()

    const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('四级 · 2027年6月 · 第1套')
    await expect(dialog).toContainText('仅结构兼容')
    await expect(dialog).toContainText('5 页')

    // 展开写作与翻译确认给定句、Answer Sheet 与翻译中文保留可见
    await dialog.getByRole('button', { name: /写作 · Part I Writing/ }).click()
    await expect(dialog).toContainText('Campus robots are changing student life.')
    await expect(dialog).toContainText('Answer Sheet 1')

    await dialog.getByRole('button', { name: /翻译 · Part IV Translation/ }).click()
    await expect(dialog).toContainText('科技进步使中国的医疗事业得到快速发展')

    // 确认标准答案与疑似泄露未混入试卷结构区
    await expect(dialog).not.toContainText('First and foremost, this model essay')

    // 切到待核对异常，点击跨页断词直达原页第 2 页并出现高亮区域
    await dialog.getByRole('tab', { name: /待核对异常/ }).click()
    await dialog.getByRole('button', { name: /跨页断词拼接「collaboration」/ }).click()
    await expect(dialog.getByTestId('pdf-viewer-page')).toContainText('第 2 / 5 页')
    await expect(dialog.getByTestId('pdf-region-highlight')).toBeVisible()

    // 切到排除与隔离，确认无一键放行按钮
    await dialog.getByRole('tab', { name: /排除与隔离/ }).click()
    await expect(dialog).toContainText('疑似混入 · 已隔离')
    await expect(dialog).toContainText('不提供一键放行')
    await expect(dialog.getByRole('button', { name: /放行|全部通过/ })).toHaveCount(0)

    // 关闭预览后，文章库计数、搜索结果和正式资料完全不变
    await dialog.getByRole('button', { name: '关闭预览' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.library-count')).toHaveText(countBefore ?? '')
    await page.getByRole('searchbox', { name: '搜篇名或正文' }).fill('Campus robots are changing')
    await expect(page.getByText('没有找到')).toBeVisible()
    await page.getByRole('searchbox', { name: '搜篇名或正文' }).fill('')
  })

  test('损坏、扫描件与换文件切换：说明原因、不建空卷、可重试并切到正常卷', async ({
    launch
  }) => {
    const corruptPdf = join(workspace, 'broken.pdf')
    const scanPdf = join(workspace, 'scan-only.pdf')
    const validPdf = join(workspace, 'valid-cet6-set3.pdf')

    await writeFile(corruptPdf, Buffer.from('BROKEN_FILE_CONTENT', 'utf8'))
    await writeFile(scanPdf, buildSyntheticPdf([{ imageOnly: true }]))
    await writeFile(
      validPdf,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2027 年 6 月大学英语六级考试真题（第 3 套）',
        omitListening: true
      })
    )

    const { page, electronApp } = await launch()
    if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(page)
    const countBefore = await page.locator('.library-count').textContent()

    // 1. 损坏文件
    await stubOpenPdfDialog(electronApp, corruptPdf)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toContainText('PDF 文件已损坏或格式无效')
    await expect(dialog).toContainText('未创建空卷')

    // 重试仍报损坏
    await dialog.getByRole('button', { name: '重试' }).click()
    await expect(dialog).toContainText('PDF 文件已损坏或格式无效')

    // 2. 换文件到纯图扫描件
    await stubOpenPdfDialog(electronApp, scanPdf)
    await dialog.getByRole('button', { name: '换一个文件' }).first().click()
    await expect(dialog).toContainText('检测到纯图片扫描件')
    await expect(dialog).toContainText('未创建空卷')

    // 3. 换文件到正常第 3 套（听力省略）
    await stubOpenPdfDialog(electronApp, validPdf)
    await dialog.getByRole('button', { name: '换一个文件' }).first().click()
    await expect(dialog).toContainText('六级 · 2027年6月 · 第3套')
    await expect(dialog).toContainText('未发现明显异常')
    await expect(dialog).toContainText('原卷省略')

    await dialog.getByRole('button', { name: '关闭预览' }).click()
    await expect(page.locator('.library-count')).toHaveText(countBefore ?? '')
  })

  test('本机真实六级 PDF（如存在）可识别为已验证样本并离线渲染原页', async ({ launch }) => {
    const realPdf = join(process.cwd(), '真题PDF', '六级', '2026年6月英语六级真题(第1套).pdf')
    test.skip(!existsSync(realPdf), '未检测到本机真实六级 PDF')

    const { page, electronApp } = await launch()
    if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(page)
    await stubOpenPdfDialog(electronApp, realPdf)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()

    const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toContainText('六级 · 2026年6月 · 第1套')
    await expect(dialog).toContainText('已验证样本')
    await expect(dialog).toContainText('8 页')
    await expect(dialog.getByTestId('pdf-viewer-page')).toContainText('/ 8 页')
    await expect(dialog.locator('canvas.pdf-canvas')).toBeVisible()
  })
})
