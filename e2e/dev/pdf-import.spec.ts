import type { ElectronApplication, Page } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSampleCetPdf } from '../../src/testing/pdf-fixture'
import { expect, test } from '../fixtures/app'

let workspace: string

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'shici-pdf-import-e2e-'))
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

test.describe('确认导入四六级试卷与异常留待核对', () => {
  test('正常导入：四六级同月同套并存、立即可读、同件改名不建副本、同名异卷仍判冲突', async ({
    launch
  }) => {
    const cet4Bytes = buildSampleCetPdf({
      examType: 'cet4',
      header: '2027 年 6 月大学英语四级考试真题（第 1 套）'
    })
    const cet4Pdf = join(workspace, 'cet4-2027-06-s1.pdf')
    const cet4Renamed = join(workspace, 'cet4-renamed-copy.pdf')
    const cet4Conflict = join(workspace, 'cet4-different-edition.pdf')
    const cet6Pdf = join(workspace, 'cet6-2027-06-s1.pdf')

    await writeFile(cet4Pdf, cet4Bytes)
    await writeFile(cet4Renamed, cet4Bytes)
    await writeFile(
      cet4Conflict,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 6 月大学英语四级考试真题（第 1 套）',
        alternateReading: true
      })
    )
    const cet4SameVersion = join(workspace, 'cet4-same-paper-new-version.pdf')
    await writeFile(
      cet4SameVersion,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 6 月大学英语四级考试真题（第 1 套）',
        doubleColumnOptions: true
      })
    )
    await writeFile(
      cet6Pdf,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2027 年 6 月大学英语六级考试真题（第 1 套）',
        omitListening: true
      })
    )

    const { page, electronApp } = await launch()
    if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(page)

    // 1. 导入四级 2027年6月 第1套
    await stubOpenPdfDialog(electronApp, cet4Pdf)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toContainText('导入比对：新增整卷')
    await expect(dialog.getByRole('list', { name: '逐单元比对范围' })).toBeVisible()
    await dialog.getByRole('button', { name: '确认导入' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: '四级 · 2027年6月 · 第1套' })).toBeVisible()

    // 立即进入整卷连读
    await page.getByRole('button', { name: '整卷连读' }).click()
    await expect(page.getByRole('heading', { name: '四级 · 2027年6月 · 第1套' })).toBeVisible()
    await expect(page.locator('.paper-wordbank-item')).toHaveCount(15)

    // 2. 回到文章库，再导入同月同套六级（含原卷听力省略）
    await openLibrary(page)
    await stubOpenPdfDialog(electronApp, cet6Pdf)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    await expect(dialog).toContainText('六级 · 2027年6月 · 第1套')
    await expect(dialog).toContainText('导入比对：新增整卷')
    await dialog.getByRole('button', { name: '确认导入' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: '六级 · 2027年6月 · 第1套' })).toBeVisible()

    // 同月同套四级与六级并存
    await expect(page.locator('[data-paper-open="cet4-2027-06-s1"]')).toBeVisible()
    await expect(page.locator('[data-paper-open="cet6-2027-06-s1"]')).toBeVisible()

    // 3. 相同文件改名再预览：识别为重复，不产生副本
    await stubOpenPdfDialog(electronApp, cet4Renamed)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    await expect(dialog).toContainText('导入比对：已有相同原件，保留不建副本')
    await expect(dialog.getByRole('button', { name: '确认导入' })).toHaveCount(0)
    await dialog.getByRole('button', { name: '打开已有整卷' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: '四级 · 2027年6月 · 第1套' })).toBeVisible()

    // 4. 同卷另一版本（结构对得上）：优先补缺并保护已有收集
    await stubOpenPdfDialog(electronApp, cet4SameVersion)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    await expect(dialog).toContainText('导入比对：同卷另一版本')
    await expect(
      dialog.getByRole('button', { name: '按新版补缺并保留收集' })
    ).toBeVisible()
    await dialog.getByRole('button', { name: '关闭预览' }).click()
    await expect(dialog).toBeHidden()

    // 5. 同名同场次同套但阅读正文完全不同：判为冲突，保住已有内容，不替换
    await stubOpenPdfDialog(electronApp, cet4Conflict)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()
    await expect(dialog).toContainText('导入比对：同场次不同版本冲突，保住已有内容')
    await expect(dialog.getByRole('button', { name: '确认导入' })).toHaveCount(0)
    await dialog.getByRole('button', { name: '关闭预览' }).click()
    await expect(dialog).toBeHidden()
  })

  test('部分导入、混排排除、重启后原页核对定位与源文件变更保护', async ({
    launch,
    userDataDirectory
  }) => {
    const mixedPdf = join(workspace, 'cet4-2027-12-s2-mixed.pdf')
    await writeFile(
      mixedPdf,
      buildSampleCetPdf({
        examType: 'cet4',
        header: '2027 年 12 月大学英语四级考试真题（第 2 套）',
        doubleColumnOptions: true,
        crossPageHyphen: true,
        missingQuestion48: true,
        incompleteWordBank: true,
        appendAnswerBooklet: true,
        injectInlineAnswerLeak: true
      })
    )

    const stalePdf = join(workspace, 'stale-check.pdf')
    await writeFile(
      stalePdf,
      buildSampleCetPdf({
        examType: 'cet6',
        header: '2028 年 6 月大学英语六级考试真题（第 2 套）'
      })
    )

    // 第 1 次启动：部分导入并验证隔离与源文件变更保护
    const first = await launch({ userDataDirectory })
    if (first.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(first.page)
    await stubOpenPdfDialog(first.electronApp, mixedPdf)
    await first.page.getByRole('button', { name: '预览本地 PDF' }).click()

    const dialog = first.page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toContainText('导入比对：先收可靠部分，异常项留待核对')
    await dialog.getByRole('button', { name: '确认导入可靠部分' }).click()
    await expect(dialog).toBeHidden()

    // 仅在本卷和详情提示待核对，全局导航无红点
    await expect(first.page.getByRole('heading', { name: '四级 · 2027年12月 · 第2套' })).toBeVisible()
    await expect(first.page.getByRole('region', { name: '本卷待核对项' })).toBeVisible()
    await expect(
      first.page.getByRole('navigation', { name: '全局导航' }).getByText(/待核对/)
    ).toHaveCount(0)

    // 排除的答案与范文绝不进入正式搜索
    await first.page
      .getByRole('searchbox', { name: '搜篇名或正文' })
      .fill('First and foremost, this model essay')
    await expect(first.page.getByText('没有找到')).toBeVisible()
    await first.page.getByRole('searchbox', { name: '搜篇名或正文' }).fill('')

    // 验证确认前源文件被改写：必须停下并自动刷新预览，不写入新卷
    await stubOpenPdfDialog(first.electronApp, stalePdf)
    await first.page.getByRole('button', { name: '预览本地 PDF' }).click()
    await expect(dialog).toContainText('六级 · 2028年6月 · 第2套')
    await writeFile(stalePdf, Buffer.from('CHANGED_BEFORE_CONFIRM', 'utf8'))
    await dialog.getByRole('button', { name: '确认导入' }).click()
    await expect(dialog.getByRole('alert')).toContainText('PDF 文件已损坏或格式无效')
    await dialog.getByRole('button', { name: '关闭预览' }).click()
    await expect(first.page.locator('[data-paper-open="cet6-2028-06-s2"]')).toHaveCount(0)

    await first.close()

    // 第 2 次启动（模拟重启）：待核对项随卷保留，可直接回到对应原页
    const second = await launch({ userDataDirectory })
    await openLibrary(second.page)
    const sessionToggle = second.page.getByRole('button', { name: /2027年12月/ })
    if ((await sessionToggle.getAttribute('aria-expanded')) !== 'true') {
      await sessionToggle.click()
    }
    await second.page
      .locator('.library-set')
      .filter({ hasText: '四级 · 第2套' })
      .getByRole('button', { name: '整卷' })
      .click()

    const reviewSection = second.page.getByRole('region', { name: '本卷待核对项' })
    await expect(reviewSection).toBeVisible()
    await reviewSection.getByRole('button', { name: '核对原页' }).first().click()

    const reviewDialog = second.page.getByRole('dialog', { name: '本卷待核对项原页对照' })
    await expect(reviewDialog).toBeVisible()
    await expect(reviewDialog.getByTestId('pdf-viewer-page')).toContainText('/ 5 页')
    await expect(reviewDialog.locator('canvas.pdf-canvas')).toBeVisible()
    await expect(reviewDialog.getByTestId('pdf-region-highlight')).toBeVisible()
    await reviewDialog.getByRole('button', { name: '关闭核对' }).click()

    await second.close()
  })
})
