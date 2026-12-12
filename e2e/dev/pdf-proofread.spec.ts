import type { ElectronApplication, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSampleCetPdf } from '../../src/testing/pdf-fixture'
import { expect, test } from '../fixtures/app'

let workspace: string

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'shici-pdf-proofread-e2e-'))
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

test.describe('对照原页校对解析结果与补回待核对内容 (#120)', () => {
  test('导入前校对：双栏错序重排、跨页断句/拆并段、题号改归属、取消不变与排除项无放行捷径', async ({
    launch
  }) => {
    const pdfBytes = buildSampleCetPdf({
      examType: 'cet6',
      header: '2027 年 6 月大学英语六级考试真题（第 1 套）',
      doubleColumnOptions: true,
      crossPageHyphen: true,
      appendAnswerBooklet: true,
      injectInlineAnswerLeak: true
    })
    const originalSha = createHash('sha256').update(pdfBytes).digest('hex')
    const pdfPath = join(workspace, 'cet6-pre-proofread.pdf')
    await writeFile(pdfPath, pdfBytes)

    const { page, electronApp } = await launch()
    if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')

    await openLibrary(page)
    await stubOpenPdfDialog(electronApp, pdfPath)
    await page.getByRole('button', { name: '预览本地 PDF' }).click()

    const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(dialog).toContainText('六级 · 2027年6月 · 第1套')

    // 1. 已排除答案区无放行捷径
    await dialog.getByRole('tab', { name: /排除与隔离/ }).click()
    await expect(dialog).toContainText('不提供一键放行')
    await expect(dialog.getByRole('button', { name: /放行|忽略异常|去校对/ })).toHaveCount(0)

    // 2. 切回试卷结构：校对双栏选项（先取消验证不改资料，再重试保存）
    await dialog.getByRole('tab', { name: /试卷结构/ }).click()
    await dialog.getByRole('button', { name: /听力/ }).first().click()
    await dialog.getByRole('button', { name: '校对本题' }).first().click()

    const editor = dialog.getByRole('region', { name: '原页校对编辑区' })
    await expect(editor).toBeVisible()
    // 先把选项 B 上移到第一项，预览差异后取消
    await editor.getByRole('button', { name: '上移选项 B' }).click()
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await expect(editor.getByText('校验通过，可保存')).toBeVisible()
    await editor.getByRole('button', { name: '取消校对' }).click()
    await expect(editor).toBeHidden()

    // 再次进入校对，修改选项内容并重排后确认保存
    await dialog.getByRole('button', { name: '校对本题' }).first().click()
    await editor.getByRole('button', { name: '上移选项 B' }).click()
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await editor.getByRole('button', { name: '确认保存' }).click()
    await expect(editor).toBeHidden()

    // 3. 校对仔细阅读 Passage One：修正跨页断句并把第 47 题改归属到 Passage Two
    await dialog.getByRole('button', { name: /仔细阅读 Passage One/ }).click()
    await dialog.getByRole('button', { name: '校对正文' }).first().click()
    await expect(editor).toBeVisible()
    const firstParaInput = editor.getByRole('textbox', { name: '第 1 段正文' })
    await firstParaInput.fill(
      'Proofread cross-page sentence restored cleanly without stray watermark.'
    )
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await editor.getByRole('button', { name: '确认保存' }).click()
    await expect(editor).toBeHidden()

    // 调整题目归属：将 Passage One 里的第 47 题改归属到 Passage Two
    const q47Item = dialog.locator('.pdf-question-item', { hasText: '第 47 题' })
    await q47Item.getByRole('button', { name: '校对本题' }).click()
    await expect(editor).toBeVisible()
    await editor.getByRole('combobox', { name: '题目归属单元' }).click()
    await dialog.getByRole('option', { name: /Passage Two/ }).click()
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await expect(editor.getByText('调整归属')).toBeVisible()
    await editor.getByRole('button', { name: '确认保存' }).click()
    await expect(editor).toBeHidden()

    // 4. 确认导入并打开整卷验证：跨页正文已修正，第 47 题已归属到 Passage Two 且不在 Passage One
    await dialog.getByRole('button', { name: /确认导入/ }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: '整卷连读' }).click()
    await expect(page.locator('body')).toContainText(
      'Proofread cross-page sentence restored cleanly without stray watermark.'
    )
    await expect(page.locator('[data-paper-unit="cet6-2027-06-s1-c2"]')).toContainText(
      'What is suggested about future compliance?'
    )
    await expect(page.locator('[data-paper-unit="cet6-2027-06-s1-c1"]')).not.toContainText(
      'What is suggested about future compliance?'
    )

    // 原 PDF 字节绝未被修改
    const afterSha = createHash('sha256').update(await readFile(pdfPath)).digest('hex')
    expect(afterSha).toBe(originalSha)
  })

  test('部分导入缺选项 → 重启后校对（拦截未补齐与答案泄露、取消与重试）→ 原位补回且再解析保留', async ({
    launch,
    userDataDirectory
  }) => {
    const pdfBytes = buildSampleCetPdf({
      examType: 'cet6',
      header: '2027 年 12 月大学英语六级考试真题（第 1 套）',
      missingOption46D: true
    })
    const originalSha = createHash('sha256').update(pdfBytes).digest('hex')
    const pdfPath = join(workspace, 'cet6-missing-opt.pdf')
    await writeFile(pdfPath, pdfBytes)

    // 1. 首次启动：部分导入，第 46 题因缺 D 项被隔离留待核对
    const firstRun = await launch({ userDataDirectory })
    if (firstRun.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
    await openLibrary(firstRun.page)
    await stubOpenPdfDialog(firstRun.electronApp, pdfPath)
    await firstRun.page.getByRole('button', { name: '预览本地 PDF' }).click()
    const previewDialog = firstRun.page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(previewDialog).toContainText('先收可靠部分')
    await previewDialog.getByRole('button', { name: '确认导入可靠部分' }).click()
    await expect(previewDialog).toBeHidden()
    await firstRun.close()

    // 2. 重启应用：回到已保存的待核对项进入校对
    const secondRun = await launch({ userDataDirectory })
    if (secondRun.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
    await openLibrary(secondRun.page)
    await secondRun.page.locator('[data-paper-open="cet6-2027-12-s1"]').click()

    const reviewBtn = secondRun.page.getByRole('button', { name: /待核对 \(1\)/ })
    await expect(reviewBtn).toBeVisible()
    await reviewBtn.click()

    const reviewDialog = secondRun.page.getByRole('dialog', { name: '本卷待核对项原页对照' })
    await expect(reviewDialog).toBeVisible()
    await reviewDialog.getByRole('button', { name: '开始校对' }).click()

    const editor = reviewDialog.getByRole('region', { name: '原页校对编辑区' })
    await expect(editor).toBeVisible()

    // 2a. 未补齐第 4 个选项直接预览 → 结构再校验不通过，继续待核对，确认保存保持禁用
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await expect(editor.getByText('继续待核对')).toBeVisible()
    await expect(editor.getByRole('button', { name: '确认保存' })).toBeDisabled()

    // 2b. 补齐 D 项，但故意混入【参考答案】→ 答案泄露拦截生效
    await editor.getByRole('button', { name: '+ 添加选项' }).click()
    const optDInput = editor.getByRole('textbox', { name: '选项 D 内容' })
    await optDInput.fill('Restored option D 【参考答案】D')
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await expect(editor.getByText(/疑似答案或解析/)).toBeVisible()
    await expect(editor.getByRole('button', { name: '确认保存' })).toBeDisabled()

    // 2c. 改为干净原卷文字，先取消验证资料不变，再重试并确认保存
    await optDInput.fill('Solar rooftops cut peak demand.')
    await editor.getByRole('button', { name: '取消校对' }).click()
    await expect(editor).toBeHidden()
    await expect(reviewDialog.getByRole('button', { name: '开始校对' })).toBeVisible()

    await reviewDialog.getByRole('button', { name: '开始校对' }).click()
    await editor.getByRole('button', { name: '+ 添加选项' }).click()
    await editor.getByRole('textbox', { name: '选项 D 内容' }).fill('Solar rooftops cut peak demand.')
    await editor.getByRole('button', { name: '预览差异与影响' }).click()
    await expect(editor.getByText('校验通过，可保存')).toBeVisible()
    await editor.getByRole('button', { name: '确认保存' }).click()
    await expect(reviewDialog).toBeHidden()

    // 第 46 题原位补全且只出现一次，待核对角标清零
    await expect(secondRun.page.getByRole('button', { name: /待核对/ })).toHaveCount(0)
    await expect(secondRun.page.getByText('Solar rooftops cut peak demand.')).toHaveCount(1)

    // 3. 再次重启并重新解析同一 PDF：已确认的修正完整保留，不会复活待核对项
    await secondRun.close()
    const thirdRun = await launch({ userDataDirectory })
    if (thirdRun.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
    await openLibrary(thirdRun.page)
    await stubOpenPdfDialog(thirdRun.electronApp, pdfPath)
    await thirdRun.page.getByRole('button', { name: '预览本地 PDF' }).click()
    const reparseDialog = thirdRun.page.getByRole('dialog', { name: '本地 PDF 安全预览' })
    await expect(reparseDialog).toContainText('已有相同原件，保留不建副本')
    await reparseDialog.getByRole('button', { name: '打开已有整卷' }).click()
    await expect(reparseDialog).toBeHidden()

    await thirdRun.page.getByRole('button', { name: '整卷连读' }).click()
    await expect(thirdRun.page.getByRole('button', { name: /待核对/ })).toHaveCount(0)
    await expect(thirdRun.page.getByText('Solar rooftops cut peak demand.')).toHaveCount(1)

    // 原 PDF 始终只读
    const afterSha = createHash('sha256').update(await readFile(pdfPath)).digest('hex')
    expect(afterSha).toBe(originalSha)
    await thirdRun.close()
  })
})
