import type { ElectronApplication, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSampleCetPdf } from '../../src/testing/pdf-fixture'
import { startSseStub, type SseStub } from '../../src/testing/sse-stub'
import { expect, test } from '../fixtures/app'

/**
 * #121 题目、轻问与原卷对照共用的阅读抽屉（真实窗口 + 本机模拟模型）：
 * - 独立阅读长篇匹配和仔细阅读时正文下方不追加题目，题目从顶栏「本篇题目」进抽屉；
 *   整卷连读始终保留题目，听力选项与词库仍直接可见。
 * - 三块面板共用一处抽屉：各自的滚动位置、选中与草稿在切换后都还在，生成中的回答不会
 *   重发请求；换文章 / 换卷不套用上一份状态。
 * - 原卷对照按核验过的原件定位题目、选项区域，原句只退到物理页并说明；缺少原件仍可读，
 *   重新指定按 SHA-256 核验，绝不自动翻到答案附页。
 * - 宽窗正文平滑让位、窄窗覆盖，开关抽屉不改正文垂直阅读点，Esc 收起后焦点回到入口。
 */

let workspace: string
const stubs: SseStub[] = []

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'shici-reading-drawer-e2e-'))
})

test.afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()))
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

/** 用真实的预览 + 确认导入把一份合成试卷写进本机库，拿到稳定卷号与单元号。 */
async function importSamplePaper(
  page: Page,
  app: ElectronApplication,
  file: string
): Promise<void> {
  await openLibrary(page)
  await stubOpenPdfDialog(app, file)
  await page.getByRole('button', { name: '预览本地 PDF' }).click()
  const dialog = page.getByRole('dialog', { name: '本地 PDF 安全预览' })
  await expect(dialog).toContainText('导入比对：新增整卷')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(dialog).toBeHidden()
}

async function gotoHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = next
  }, hash)
  await expect(page.locator('[data-reading-page="true"], .paper-reading')).toBeVisible()
  await page.waitForTimeout(300)
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  await page.waitForTimeout(250)
}

function readingDrawer(page: Page) {
  return page.locator('[data-reading-drawer="true"]')
}

/** 在抽屉里精确选中一段 AI 正文，并把 mouseup 交给抽屉正文（与真实划词同路）。 */
async function selectInDrawer(page: Page, containerSelector: string, text: string): Promise<void> {
  await page.evaluate(
    ({ containerSelector: selector, text: target }) => {
      const container = document.querySelector(selector)
      if (!container) throw new Error(`没有 ${selector}`)
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      let node: Node | null = null
      let index = -1
      for (let next = walker.nextNode(); next; next = walker.nextNode()) {
        const found = (next as Text).data.indexOf(target)
        if (found >= 0) {
          node = next
          index = found
          break
        }
      }
      if (node === null || index < 0) throw new Error(`没有可选文字 ${target}`)
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + target.length)
      const selection = window.getSelection()
      if (!selection) throw new Error('没有选区')
      selection.removeAllRanges()
      selection.addRange(range)
      document
        .querySelector('.reading-drawer-body')
        ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    },
    { containerSelector, text }
  )
}

function layout(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string): { left: number; right: number } | null => {
      const element = document.querySelector<HTMLElement>(selector)
      if (element === null) return null
      const rect = element.getBoundingClientRect()
      return { left: rect.left, right: rect.right }
    }
    const sheet = document.querySelector<HTMLElement>('.reading-sheet')
    return {
      viewport: window.innerWidth,
      body: box('.reading-paragraph'),
      drawer: box('.reading-drawer'),
      sheetTranslated: sheet !== null && getComputedStyle(sheet).transform !== 'none',
      sidebarWidth: Number(
        document.querySelector('.app')?.getAttribute('data-sidebar-width') ?? '0'
      ),
      scrollTop: document.querySelector<HTMLElement>('.reading-scroll')?.scrollTop ?? 0
    }
  })
}

async function resize(app: ElectronApplication, page: Page, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, targetWidth) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) throw new Error('主窗口不存在')
    window.setContentSize(targetWidth + 1, 900)
  }, width)
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(width)
  await page.waitForTimeout(450)
}

/** 等两帧再用真实滚动：首屏定位的 rAF 还没跑完就设 scrollTop 会把阅读点抢回去。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  await page.waitForTimeout(200)
}

async function setReadingPointAndSettle(page: Page, scrollTop: number): Promise<void> {
  await settle(page)
  await page.locator('.reading-scroll').evaluate((element, top) => {
    element.scrollTop = top
  }, scrollTop)
  await expect
    .poll(() => page.locator('.reading-scroll').evaluate((element) => element.scrollTop))
    .toBe(scrollTop)
}

test('独立单元不追加题目：题目抽屉、原卷题目/选项精确落点、原句退到物理页且不翻答案附页', async ({
  launch
}) => {
  const pdfPath = join(workspace, 'cet6-2027-06-s1-drawer.pdf')
  await writeFile(
    pdfPath,
    buildSampleCetPdf({
      examType: 'cet6',
      header: '2027 年 6 月大学英语六级考试真题（第 1 套）',
      appendAnswerBooklet: true
    })
  )

  const { page, electronApp } = await launch()
  if (electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
  await importSamplePaper(page, electronApp, pdfPath)

  const paperId = 'cet6-2027-06-s1'
  const unitId = `${paperId}-c1`

  // 独立阅读仔细阅读：正文在，正文下方没有任何常驻题目。
  await gotoHash(page, `#/reading/paper/${paperId}?unit=${unitId}&mode=unit`)
  await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'unit')
  await expect(page.locator('[data-paper-unit]')).toHaveCount(1)
  await expect(page.locator('.reading-body .paper-unit-questions')).toHaveCount(0)
  await expect(page.locator('.paper-unit-paragraphs')).toContainText('Workplace harassment')
  await expect(page.getByRole('button', { name: '本篇题目' })).toBeVisible()
  await expect(readingDrawer(page)).toHaveCount(0)

  // 打开题目抽屉：四道题与选项都在，正文仍然没有追加题目。
  await page.getByRole('button', { name: '本篇题目' }).click()
  await expect(readingDrawer(page)).toBeVisible()
  await expect(readingDrawer(page).getByRole('tab', { name: '题目' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect(readingDrawer(page).locator('.paper-question-item')).toHaveCount(4)
  await expect(page.locator('.reading-body .paper-unit-questions')).toHaveCount(0)

  // 点第 46 题，从题目直接到原卷对照：落到这一题的真实区域，不是附近的另一题。
  await readingDrawer(page)
    .locator('[data-question-number="46"] .paper-question-pick')
    .click()
  await expect(readingDrawer(page).locator('.reading-questions-picked-label')).toHaveText(
    '第 46 题'
  )
  await readingDrawer(page).getByRole('button', { name: '在原卷对照中查看' }).click()
  await expect(readingDrawer(page).getByRole('tab', { name: '原卷对照' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect(readingDrawer(page).getByTestId('pdf-viewer-focus-label')).toContainText(
    '已定位：第 46 题'
  )
  await expect(readingDrawer(page).getByTestId('pdf-viewer-page')).toContainText('第 3 / 5 页')
  await expect(readingDrawer(page).getByTestId('pdf-region-highlight')).toBeVisible()
  await expect(readingDrawer(page).locator('canvas.pdf-canvas')).toBeVisible()

  // 切回题目：选中的还是第 46 题，题目列表滚动位置也还在。
  await readingDrawer(page)
    .locator('[data-questions-scroll]')
    .evaluate((element) => {
      element.scrollTop = 90
    })
  const questionsScroll = await readingDrawer(page)
    .locator('[data-questions-scroll]')
    .evaluate((element) => element.scrollTop)
  await readingDrawer(page).getByRole('tab', { name: '题目' }).click()
  await expect(
    readingDrawer(page).locator('[data-question-number="46"] .paper-question-pick')
  ).toHaveAttribute('aria-pressed', 'true')
  expect(
    await readingDrawer(page)
      .locator('[data-questions-scroll]')
      .evaluate((element) => element.scrollTop)
  ).toBe(questionsScroll)

  // 选项也能精确落点：第 46 题 B 项。
  await readingDrawer(page)
    .locator('[data-question-number="46"] .paper-question-option')
    .nth(1)
    .locator('button')
    .click()
  await readingDrawer(page).getByRole('button', { name: '在原卷对照中查看' }).click()
  await expect(readingDrawer(page).getByTestId('pdf-viewer-focus-label')).toContainText(
    '已定位：第 46 题 B 项'
  )

  // 原句只退到整块区域 / 物理页：从正文「正在读」切过去时明确说明没有精确版面坐标。
  await readingDrawer(page).getByRole('button', { name: /^正在读：/ }).click()
  await expect(readingDrawer(page).locator('.reading-source-note')).toContainText(
    '原句没有精确版面坐标'
  )
  await expect(readingDrawer(page).locator('.reading-source-note')).toContainText(
    '本单元整块区域'
  )
  await expect(readingDrawer(page).getByTestId('pdf-viewer-focus-label')).toContainText(
    'Part III Reading · Section C Passage One'
  )
  await expect(readingDrawer(page).getByTestId('pdf-viewer-page')).toContainText('第 3 / 5 页')
  // 绝不自动打开答案与解析附页（合成卷第 5 页）。
  await expect(readingDrawer(page).getByTestId('pdf-viewer-page')).not.toContainText('第 5 /')

  // Esc 收起：焦点回到打开抽屉的顶栏按钮。
  await page.keyboard.press('Escape')
  await expect(readingDrawer(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '本篇题目' })).toBeFocused()
})

test('整卷连读始终保留题目；听力选项与词库直接可见，抽屉只提供轻问与原卷对照', async ({
  launch
}) => {
  const { page } = await launch()

  await gotoHash(page, '#/reading/paper/cet6-2026-06-s1')
  await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'paper')
  // 整卷在正文里连续显示题目，独立单元才收进抽屉。
  await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-c1"] .paper-unit-questions')).toBeVisible()
  await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-cloze"] .paper-wordbank-grid')).toBeVisible()
  await expect(page.locator('[data-paper-unit="cet6-2026-06-s1-listening-a"] .paper-question-option').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '本篇题目' })).toHaveCount(0)

  await page.getByRole('button', { name: '问模型' }).click()
  await expect(readingDrawer(page)).toBeVisible()
  await expect(readingDrawer(page).getByRole('tab', { name: '题目' })).toHaveCount(0)
  await expect(readingDrawer(page).getByRole('tab', { name: '轻问' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await readingDrawer(page).getByRole('tab', { name: '原卷对照' }).click()
  await expect(readingDrawer(page).locator('.reading-source-missing')).toContainText(
    '还没有本机原卷'
  )
})

test('生成中切面板不重发请求：草稿、回答与请求数都对得上；换卷不套用上一卷状态', async ({
  launch
}) => {
  const stub = await startSseStub({
    kind: 'stream',
    text: ['第一段答案。'.repeat(120), '第二段答案还在路上。'],
    firstChunkDelayMs: 300,
    textDelayMs: 1200,
    chunkDelayMs: 400
  })
  stubs.push(stub)
  const { page } = await launch({
    env: {
      DEEPSEEK_BASE_URL: stub.baseUrl,
      DEEPSEEK_API_KEY: 'e2e-test-key',
      DEEPSEEK_MODEL: 'deepseek-flash'
    }
  })

  // 2026年6月 第1套 仔细阅读 Passage One：从题目面板切到轻问。
  await gotoHash(page, '#/reading/cet6-2026-06-s1-c1')
  await page.getByRole('button', { name: '本篇题目' }).click()
  await readingDrawer(page)
    .locator('[data-question-number="46"] .paper-question-pick')
    .click()
  await readingDrawer(page).getByRole('tab', { name: '轻问' }).click()
  await expect(readingDrawer(page).locator('.reading-drawer-subtitle')).toContainText('1 篇全文')

  const draft = '还没发出去的草稿'
  await readingDrawer(page).getByRole('textbox', { name: '轻问输入' }).fill(draft)
  await readingDrawer(page).getByRole('textbox', { name: '轻问输入' }).fill('这段在讲什么？')
  await readingDrawer(page).getByRole('button', { name: '发送' }).click()
  await expect(readingDrawer(page).getByText('第一段答案。')).toBeVisible()
  await expect.poll(() => stub.requests.length).toBe(1)

  // 生成中切到题目再切回来：回答还在，输入框里的草稿还在，请求数仍是 1。
  await readingDrawer(page).getByRole('textbox', { name: '轻问输入' }).fill(draft)
  await readingDrawer(page).getByRole('tab', { name: '题目' }).click()
  await expect(
    readingDrawer(page).locator('[data-question-number="46"] .paper-question-pick')
  ).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(700)
  await readingDrawer(page).getByRole('tab', { name: '轻问' }).click()
  await expect(readingDrawer(page).getByRole('textbox', { name: '轻问输入' })).toHaveValue(draft)
  await expect(readingDrawer(page).getByText('第一段答案。')).toBeVisible()
  await expect.poll(() => stub.requests.length).toBe(1)

  // 回答写完后：轻问的滚动位置在切走再回来时保持不变（不会自己跳回末尾）。
  await expect(readingDrawer(page).getByText('第二段答案还在路上。')).toBeVisible()
  await expect(readingDrawer(page).getByRole('button', { name: '停止生成' })).toHaveCount(0)
  await page.waitForTimeout(200)
  await readingDrawer(page).locator('.reading-drawer-body').evaluate((element) => {
    element.scrollTop = 24
  })
  await readingDrawer(page).getByRole('tab', { name: '题目' }).click()
  await readingDrawer(page).getByRole('tab', { name: '轻问' }).click()
  expect(
    await readingDrawer(page).locator('.reading-drawer-body').evaluate((element) => element.scrollTop)
  ).toBe(24)

  // Esc 逐层：先关钉住弹层，抽屉还开着、不落钉。
  await readingDrawer(page).locator('.reading-drawer-body').evaluate((element) => {
    element.scrollTop = 0
  })
  await selectInDrawer(page, '.reading-drawer .assistant-text[data-answer-id]', '第一段答案。')
  await page
    .getByRole('toolbar', { name: '选中片段操作' })
    .getByRole('button', { name: '钉住' })
    .click()
  const pinDialog = page.getByRole('dialog', { name: '钉到哪儿' })
  await expect(pinDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pinDialog).toHaveCount(0)
  await expect(readingDrawer(page)).toBeVisible()
  expect(
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          api: { invoke(channel: string, payload?: unknown): Promise<unknown> }
        }
      ).api
      const board = (await api.invoke('pins:board', { threadId: null })) as {
        threadPins: unknown[]
        unfiledPins: unknown[]
      }
      return board.threadPins.length + board.unfiledPins.length
    })
  ).toBe(0)

  // 换另一套卷：抽屉收起，上一卷的题目选中、草稿与原卷落点都不套用。
  await gotoHash(page, '#/reading/cet6-2023-06-s1-c1')
  await expect(readingDrawer(page)).toHaveCount(0)
  await page.getByRole('button', { name: '本篇题目' }).click()
  await expect(readingDrawer(page).locator('.reading-questions-picked')).toHaveCount(0)

  // 回到上一套：轻问仍认自己那条对话（同一问还在），没有新建第二条。
  await gotoHash(page, '#/reading/cet6-2026-06-s1-c1')
  await page.getByRole('button', { name: '问模型' }).click()
  await expect(readingDrawer(page).getByText('这段在讲什么？')).toBeVisible()
  const threads = (await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: { invoke(channel: string, payload?: unknown): Promise<unknown> }
      }
    ).api
    return api.invoke('chat:list')
  })) as { threads: unknown[] }
  expect(threads.threads).toHaveLength(1)
})

test('原卷缺失仍可读、重新指定按指纹核验：错文件不改来源，对文件核验后按区域打开', async ({
  launch,
  userDataDirectory
}) => {
  const pdfPath = join(workspace, 'cet6-2027-06-s1-relocate.pdf')
  const pdfBytes = buildSampleCetPdf({
    examType: 'cet6',
    header: '2027 年 6 月大学英语六级考试真题（第 1 套）'
  })
  await writeFile(pdfPath, pdfBytes)
  const originalSha = createHash('sha256').update(pdfBytes).digest('hex')

  const wrongPath = join(workspace, 'wrong-paper.pdf')
  await writeFile(
    wrongPath,
    buildSampleCetPdf({
      examType: 'cet6',
      header: '2028 年 6 月大学英语六级考试真题（第 1 套）'
    })
  )

  const first = await launch({ userDataDirectory })
  if (first.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
  await importSamplePaper(first.page, first.electronApp, pdfPath)
  await gotoHash(first.page, '#/reading/cet6-2027-06-s1-c1')

  // 原件被移走：抽屉说明缺少原件，已保存的正文照常可读。
  await rename(pdfPath, `${pdfPath}.moved`)
  await first.page.getByRole('button', { name: '原卷对照' }).click()
  await expect(readingDrawer(first.page).locator('.pdf-viewer-error')).toContainText(
    '已不存在或被移动'
  )
  await expect(first.page.locator('.reading-paragraph').first()).toContainText(
    'Workplace harassment'
  )

  // 指定另一份卷：指纹不一致，不改来源，仍停在缺失说明上。
  await stubOpenPdfDialog(first.electronApp, wrongPath)
  await readingDrawer(first.page).getByRole('button', { name: '更换原卷文件' }).click()
  await expect(readingDrawer(first.page).locator('.reading-source-error')).toContainText(
    '指纹'
  )
  await expect(readingDrawer(first.page).locator('.pdf-viewer-error')).toContainText(
    '已不存在或被移动'
  )
  await first.close()

  // 重启后仍认得这套卷，再把原件放回去：核验通过后按题目区域打开。
  const second = await launch({ userDataDirectory })
  if (second.electronApp === null) throw new Error('开发态用例拿不到主进程句柄')
  await gotoHash(second.page, '#/reading/cet6-2027-06-s1-c1')
  await second.page.getByRole('button', { name: '本篇题目' }).click()
  await readingDrawer(second.page)
    .locator('[data-question-number="47"] .paper-question-pick')
    .click()
  await readingDrawer(second.page).getByRole('button', { name: '在原卷对照中查看' }).click()
  await expect(readingDrawer(second.page).locator('.pdf-viewer-error')).toBeVisible()

  await rename(`${pdfPath}.moved`, pdfPath)
  await stubOpenPdfDialog(second.electronApp, pdfPath)
  await readingDrawer(second.page).getByRole('button', { name: '更换原卷文件' }).click()
  await expect(second.page.getByRole('status')).toContainText('已核验并重新关联原卷')
  await expect(readingDrawer(second.page).getByTestId('pdf-viewer-focus-label')).toContainText(
    '已定位：第 47 题'
  )
  await expect(readingDrawer(second.page).getByTestId('pdf-region-highlight')).toBeVisible()

  // 原 PDF 绝未被修改。
  const after = createHash('sha256').update(await readFile(pdfPath)).digest('hex')
  expect(after).toBe(originalSha)
})

test('宽窗正文让位、窄窗覆盖：开关抽屉不改正文垂直阅读点，侧栏让位不写偏好', async ({
  launch
}) => {
  const { page, electronApp } = await launch()
  if (electronApp === null) throw new Error('开发态用例拿不到主窗口句柄')
  await gotoHash(page, '#/reading/paper/cet6-2026-06-s1')
  await settle(page)
  await setReadingPointAndSettle(page, 260)

  // 宽窗：舞台够宽，正文整列平滑让位，右边是抽屉自己滚动。
  await resize(electronApp, page, 1280)
  await settle(page)
  const wideBefore = await layout(page)
  await page.getByRole('button', { name: '原卷对照' }).click()
  await expect(readingDrawer(page)).toBeVisible()
  await page.waitForTimeout(450)
  const wideOpen = await layout(page)
  expect(wideOpen.sheetTranslated).toBe(true)
  expect(wideOpen.body!.right).toBeLessThanOrEqual(wideOpen.drawer!.left + 1)
  expect(wideOpen.scrollTop).toBe(wideBefore.scrollTop)
  expect(wideOpen.sidebarWidth).toBe(58)
  await page.keyboard.press('Escape')
  await expect(readingDrawer(page)).toHaveCount(0)
  await page.waitForTimeout(350)
  const wideClosed = await layout(page)
  expect(wideClosed.scrollTop).toBe(wideBefore.scrollTop)
  expect(wideClosed.sidebarWidth).toBe(222)

  // 窄窗：抽屉按覆盖层滑入，正文不平移，也不改垂直阅读点。
  await resize(electronApp, page, 900)
  await settle(page)
  await setReadingPointAndSettle(page, 220)
  const narrowBefore = await layout(page)
  await page.getByRole('button', { name: '原卷对照' }).click()
  await expect(readingDrawer(page)).toBeVisible()
  await page.waitForTimeout(450)
  const narrowOpen = await layout(page)
  expect(narrowOpen.sheetTranslated).toBe(false)
  expect(narrowOpen.drawer!.right).toBeLessThanOrEqual(narrowOpen.viewport + 1)
  expect(narrowOpen.scrollTop).toBe(narrowBefore.scrollTop)

  // 连续调宽：抽屉一直开着从宽到窄再回宽，阅读点不跳、抽屉不越界、不横向溢出。
  for (const width of [1440, 1200, 1000, 820]) {
    await resize(electronApp, page, width)
    await settle(page)
    const state = await layout(page)
    expect(state.drawer!.left).toBeGreaterThanOrEqual(-1)
    expect(state.drawer!.right).toBeLessThanOrEqual(state.viewport + 1)
    expect(state.scrollTop).toBe(narrowOpen.scrollTop)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(1)
  }

  // 专注模式：Esc 先把抽屉收起来，仍留在专注模式；再按一次才退出专注。
  await resize(electronApp, page, 1280)
  await settle(page)
  await page.getByRole('button', { name: '专注' }).click()
  await expect(page.locator('.app')).toHaveAttribute('data-focus-mode', 'true')
  await page.getByRole('button', { name: '原卷对照' }).click()
  await expect(readingDrawer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(readingDrawer(page)).toHaveCount(0)
  await expect(page.locator('.app')).toHaveAttribute('data-focus-mode', 'true')
  await page.keyboard.press('Escape')
  await expect(page.locator('.app')).toHaveAttribute('data-focus-mode', 'false')
})
