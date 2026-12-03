import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureArticle, writeCorpusDirectory } from '../../src/testing/corpus-fixture'
import { startSseStub } from '../../src/testing/sse-stub'
import { expect, test } from '../fixtures/app'
import { seedWordEntries } from '../fixtures/entries'
import { clickAway, selectText } from '../fixtures/reading'

const article = fixtureArticle({
  id: 'fixture-reading-exits',
  sentences: [
    ['Employers approach hiring differently.'],
    ['Approaching a new desk takes patience.']
  ],
  annotations: [{ surface: 'approach', gloss: '接近', paragraph: 0, sentence: 0 }]
})

let corpusDirectory: string

test.beforeAll(async () => {
  corpusDirectory = await mkdtemp(join(tmpdir(), 'english-learning-reading-exits-'))
  writeCorpusDirectory(corpusDirectory, [article])
})

test.afterAll(async () => {
  await rm(corpusDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** 阅读页的问模型现在先在右侧轻问抽屉就地打开；旧的全页断言前显式展开。 */
async function expandDrawer(page: import('@playwright/test').Page): Promise<void> {
  const drawer = page.locator('[data-question-drawer="true"]')
  await expect(drawer).toBeVisible()
  await drawer.getByRole('button', { name: '在对话页展开' }).click()
}

test('阅读页留在统一侧栏外壳里，来自词条时顶栏下方给定位回跳条，回词条原路返回', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  const nav = page.getByRole('navigation', { name: '全局导航' })
  await nav.getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()

  // 常规阅读没有返回首页 / 文章库的按钮：换页走左边这条统一侧栏。
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(nav).toBeVisible()
  await expect(page.getByRole('button', { name: /^返回/ })).toHaveCount(0)

  // 从词条「回到原文」：顶栏下方出现定位回跳条，回词条一次到位。
  await nav.getByRole('button', { name: '词条' }).click()
  await page.locator('.entries-row').filter({ hasText: 'approach' }).click()
  await page.getByRole('button', { name: '回到原文' }).first().click()
  const bar = page.locator('.reading-context')
  await expect(bar).toContainText('来自词条 approach')
  await bar.getByRole('button', { name: '回词条' }).click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await expect(
    page.getByRole('region', { name: '词条内容' }).getByRole('heading', { name: 'approach', level: 2 })
  ).toBeVisible()
})

test('重启后定位回跳条仍在，回词条并定位所选原句', async ({ launch, userDataDirectory }) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const first = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await first.page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '词条' }).click()
  await first.page.locator('.entries-row').filter({ hasText: 'approach' }).click()
  const sentence = first.page.locator('.entry-sentence')
    .filter({ hasText: 'Employers approach hiring differently.' })
  await sentence.getByRole('button', { name: '回到原文' }).click()
  await expect(first.page.locator('.reading-context')).toContainText('来自词条 approach')
  await first.close()

  const second = await launch({ userDataDirectory, env: { CORPUS_DIRECTORY: corpusDirectory } })
  await expect(second.page.locator('.reading-context')).toContainText('来自词条 approach')
  await second.page.locator('.reading-context').getByRole('button', { name: '回词条' }).click()
  await expect(second.page.getByRole('heading', { name: 'approach', level: 2 })).toBeVisible()
  const restored = second.page.locator('.entry-sentence')
    .filter({ hasText: 'Employers approach hiring differently.' })
  await expect(restored).toHaveAttribute('data-focused', 'true')
  await expect(restored).toBeInViewport()
})

test('没有读过文章时从首页进入空阅读页，仍在统一侧栏里并可从左栏回首页', async ({
  launch
}) => {
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  const nav = page.getByRole('navigation', { name: '全局导航' })
  await nav.getByRole('button', { name: '阅读' }).click()
  await expect(page.locator('.reading-empty')).toContainText('先挑一篇')
  await expect(nav).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/reading?from=home')
  await nav.getByRole('button', { name: '首页' }).click()
  await expect(page.getByRole('heading', { name: '先读一篇' })).toBeVisible()
})

test('重启后没有来源的阅读页不再显示回跳条，也不会被 Esc 踢出去', async ({
  launch,
  userDataDirectory
}) => {
  const first = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await first.page.evaluate((id) => { window.location.hash = `#/reading/${id}` }, article.id)
  await expect(first.page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(first.page.locator('.reading-context')).toHaveCount(0)
  await first.close()

  const second = await launch({ userDataDirectory, env: { CORPUS_DIRECTORY: corpusDirectory } })
  await expect(second.page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(second.page.locator('.reading-context')).toHaveCount(0)
  await second.page.keyboard.press('Escape')
  await expect(second.page.locator('[data-reading-page="true"]')).toBeVisible()
  await second.page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '首页' }).click()
  await expect(second.page.getByRole('region', { name: '继续阅读' })).toBeVisible()
})

test('专注模式隐藏侧栏并把顶边切成画布色，Esc 逐层退出、切页自动退出，Ctrl+B 在阅读页可用', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const { page, electronApp } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  if (electronApp === null) throw new Error('需要开发版 Electron 进程')
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()

  const nav = page.getByRole('navigation', { name: '全局导航' })
  const shell = page.locator('.app')
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')
  await expect(nav).toBeVisible()

  // Ctrl+B 在阅读页可用：222 → 58 → 222。
  await page.keyboard.press('Control+b')
  await expect(shell).toHaveAttribute('data-sidebar-width', '58')
  await page.keyboard.press('Control+b')
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')

  // 专注模式：侧栏让出画布，顶边与原生 titleBarOverlay 切画布色。
  await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) throw new Error('没有主窗口')
    const calls: unknown[] = []
    ;(globalThis as unknown as { __overlayCalls: unknown[] }).__overlayCalls = calls
    const original = window.setTitleBarOverlay.bind(window)
    window.setTitleBarOverlay = (options) => {
      calls.push(options)
      original(options)
    }
  })
  await page.getByRole('button', { name: '专注', exact: true }).click()
  await expect(shell).toHaveAttribute('data-sidebar-width', '0')
  await expect(nav).toHaveCount(0)
  await expect(page.locator('.titlebar')).toHaveAttribute('data-surface', 'canvas')
  await expect
    .poll(() =>
      electronApp.evaluate(
        () =>
          (globalThis as unknown as { __overlayCalls?: unknown[] }).__overlayCalls?.at(-1) ??
          null
      )
    )
    .toMatchObject({ color: '#FAF9F5' })

  // 专注模式 + 轻问抽屉 + 排版浮层三层同开：Esc 严格逐层关闭，一次绝不击穿两层。
  await page.getByRole('button', { name: '问模型' }).click()
  await expect(page.locator('[data-question-drawer="true"]')).toBeVisible()
  await page.getByRole('button', { name: '排版' }).click()
  const settingsRegion = page.getByRole('region', { name: '阅读排版' })
  await expect(settingsRegion).toBeVisible()

  // 第 1 次 Esc：只关排版浮层，轻问抽屉与专注模式都还在。
  await page.keyboard.press('Escape')
  await expect(settingsRegion).toHaveCount(0)
  await expect(page.locator('[data-question-drawer="true"]')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '0')

  // 第 2 次 Esc：只关轻问抽屉，专注模式还在。
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-question-drawer="true"]')).toHaveCount(0)
  await expect(shell).toHaveAttribute('data-sidebar-width', '0')

  // 第 3 次 Esc：退出专注模式，人仍留在阅读页；顶边回到 L 型底盘色。
  await page.keyboard.press('Escape')
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect
    .poll(() =>
      electronApp.evaluate(
        () =>
          (globalThis as unknown as { __overlayCalls?: unknown[] }).__overlayCalls?.at(-1) ??
          null
      )
    )
    .toMatchObject({ color: '#EBE7E0' })

  // 专注模式里按 Ctrl+B 等于「退出专注并把左栏还给用户」。
  await page.getByRole('button', { name: '专注', exact: true }).click()
  await expect(shell).toHaveAttribute('data-sidebar-width', '0')
  await page.keyboard.press('Control+b')
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()

  // 再进专注，切到「本篇选词」自动退出。
  await page.getByRole('button', { name: '专注', exact: true }).click()
  await expect(shell).toHaveAttribute('data-sidebar-width', '0')
  await page.getByRole('button', { name: '查看本篇已拾词' }).click()
  await expect(page.locator('[data-article-words="true"]')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')
  await expect(nav).toBeVisible()
})

test('轻问抽屉在 <1440 视口把展开的侧栏临时收成 58px，关闭还原且不改写持久化偏好', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const { page, electronApp } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  if (electronApp === null) throw new Error('需要开发版 Electron 进程')
  const nav = page.getByRole('navigation', { name: '全局导航' })
  const shell = page.locator('.app')
  await nav.getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page
    .getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' })
    .click()
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')

  // 默认 1280 视口 < 1440：打开抽屉，展开的侧栏临时收成图标轨；关闭后还原。
  await page.getByRole('button', { name: '问模型' }).click()
  await expect(page.locator('.reading-drawer')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '58')
  await page.locator('.reading-drawer').getByRole('button', { name: '收回轻问' }).click()
  await expect(page.locator('.reading-drawer')).toHaveCount(0)
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')

  // 视口 ≥ 1440：抽屉滑入但不占侧栏的宽度。
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1501, 900)
  })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1500)
  await page.getByRole('button', { name: '问模型' }).click()
  await expect(page.locator('.reading-drawer')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '222')

  // 用户本来就收起时，抽屉开关都停在 58：让位没有把偏好改写成展开。
  await page.keyboard.press('Escape')
  await expect(page.locator('.reading-drawer')).toHaveCount(0)
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1281, 900)
  })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(1440)
  await page.getByRole('button', { name: '收起侧栏' }).click()
  await expect(shell).toHaveAttribute('data-sidebar-width', '58')
  await page.getByRole('button', { name: '问模型' }).click()
  await expect(page.locator('.reading-drawer')).toBeVisible()
  await expect(shell).toHaveAttribute('data-sidebar-width', '58')
  await page.locator('.reading-drawer').getByRole('button', { name: '收回轻问' }).click()
  await expect(page.locator('.reading-drawer')).toHaveCount(0)
  await expect(shell).toHaveAttribute('data-sidebar-width', '58')
})

test('刚收下与已收集的词都能直接打开选中的词条', async ({ launch }) => {
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()

  await selectText(page, 0, 'approach')
  await page.getByRole('complementary', { name: '选词结果' })
    .getByRole('button', { name: '查看词条' }).click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'approach', level: 2 })).toBeVisible()

  await page.goBack()
  await expect(page.locator('.reading-collected')).toHaveCount(1)
  await clickAway(page)
  await page.locator('.reading-collected').first().click()
  await page.getByRole('complementary', { name: '词条' })
    .getByRole('button', { name: '打开词条' }).click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'approach', level: 2 })).toBeVisible()
})

test('就正文里点中的词提问时带上该词与那条原句', async ({ launch, userDataDirectory }) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [
      { entry: article, paragraphIndex: 0, needle: 'approach' },
      { entry: article, paragraphIndex: 1, needle: 'Approaching' }
    ]
  })
  const stub = await startSseStub({ kind: 'stream', text: ['好的。'] })
  try {
    const { page } = await launch({ env: {
      CORPUS_DIRECTORY: corpusDirectory,
      DEEPSEEK_BASE_URL: stub.baseUrl,
      DEEPSEEK_API_KEY: 'e2e-test-key',
      DEEPSEEK_MODEL: 'deepseek-flash'
    } })
    await page.getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '文章库' }).click()
    await page.locator('.library-row').first().click()
    await page.getByRole('complementary', { name: '文章详情' })
      .getByRole('button', { name: '继续阅读' }).click()
    await page.locator('.reading-collected').filter({ hasText: 'approach' }).first().click()
    await page.getByRole('complementary', { name: '词条' })
      .getByRole('button', { name: '问模型' }).click()
    await expandDrawer(page)

    await expect(page.getByRole('heading', { name: 'approach · 原句', level: 1 })).toBeVisible()
    await expect(page.locator('.context-chip-label')).toHaveText(['approach', 'Employers approach hiring differently.'])
    await page.getByRole('textbox', { name: '输入问题' }).fill('这句怎么理解？')
    await page.getByRole('button', { name: '发送' }).click()
    await expect(page.getByText('好的。')).toBeVisible()
    await expect(page.getByRole('button', { name: '重新生成' })).toBeVisible()
    const messages = (stub.requests[0]?.body.messages ?? []) as { role: string; content: string }[]
    expect(messages[0]?.content).toContain('[原句] Employers approach hiring differently.')
    expect(messages[0]?.content).not.toContain('Approaching a new desk takes patience.')

    const firstThread = await page.evaluate(() => window.location.hash)
    await page.getByRole('button', { name: '添加上下文' }).click()
    await page.getByRole('group', { name: '可加入的上下文' })
      .locator('.context-candidate[data-context-kind="sentence"]')
      .filter({ hasText: 'Approaching a new desk takes patience.' }).click()
    await page.getByRole('button', { name: '收起上下文' }).click()
    await page.getByRole('button', { name: '移除上下文：approach', exact: true }).click()
    await page.getByRole('button', { name: '移除上下文：Employers approach hiring differently.', exact: true }).click()
    await expect(page.locator('.context-chip-label')).toHaveText(['Approaching a new desk takes patience.'])
    await page.reload()
    await expect(page.locator('.context-chip-label')).toHaveText(['Approaching a new desk takes patience.'])

    await page.goBack()
    await page.locator('.reading-collected').filter({ hasText: 'approach' }).first().click()
    await page.getByRole('complementary', { name: '词条' })
      .getByRole('button', { name: '问模型' }).click()
    await expandDrawer(page)
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(firstThread)
    await expect(page.locator('.context-chip-label')).toHaveText(['Approaching a new desk takes patience.', 'approach', 'Employers approach hiring differently.'])
    await page.reload()
    await expect(page.locator('.context-chip-label')).toHaveText(['Approaching a new desk takes patience.', 'approach', 'Employers approach hiring differently.'])
    await page.goBack()
    await page.locator('.reading-collected').filter({ hasText: 'approach' }).first().click()
    await page.getByRole('complementary', { name: '词条' })
      .getByRole('button', { name: '问模型' }).click()
    await expandDrawer(page)
    await expect(page.locator('.context-chip-label')).toHaveText(['Approaching a new desk takes patience.', 'approach', 'Employers approach hiring differently.'])

    await page.goBack()
    await page.locator('.reading-collected').filter({ hasText: 'approach' }).first().click()
    const panel = page.getByRole('complementary', { name: '词条' })
    await expect(panel.getByRole('button', { name: '新建对话' })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '为这句新建对话' })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '问模型' })).toBeVisible()
  } finally {
    await stub.close()
  }
})

test('文章对话把完整正文和准确摘要带给模型', async ({ launch }) => {
  const stub = await startSseStub({ kind: 'stream', text: ['好的。'] })
  try {
    const { page } = await launch({ env: {
      CORPUS_DIRECTORY: corpusDirectory,
      DEEPSEEK_BASE_URL: stub.baseUrl,
      DEEPSEEK_API_KEY: 'e2e-test-key',
      DEEPSEEK_MODEL: 'deepseek-flash'
    } })
    await page.getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '文章库' }).click()
    await page.locator('.library-row').first().click()
    await page.getByRole('complementary', { name: '文章详情' })
      .getByRole('button', { name: '继续阅读' }).click()
    const title = await page.locator('.reading-bar-title').innerText()
    await page.getByRole('button', { name: '问模型' }).click()
    await expandDrawer(page)
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    const fullText = '1. Employers approach hiring differently.\n\n2. Approaching a new desk takes patience.'
    await expect(page.getByTestId('context-summary')).toHaveText(`1 篇全文 · 约 ${Array.from(fullText).length} 字`)
    await page.getByRole('textbox', { name: '输入问题' }).fill('概括全文')
    await page.getByRole('button', { name: '发送' }).click()
    await expect(page.getByText('好的。')).toBeVisible()
    const messages = (stub.requests[0]?.body.messages ?? []) as { role: string; content: string }[]
    expect(messages[0]?.content).toContain(fullText)
  } finally {
    await stub.close()
  }
})

test('已有较多上下文时保留原内容并加入所选词句，也可以新建对话', async ({ launch, userDataDirectory }) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()
  await page.locator('.reading-collected').first().click()
  await page.getByRole('complementary', { name: '词条' })
    .getByRole('button', { name: '问模型' }).click()
  await expandDrawer(page)
  const firstHash = await page.evaluate(() => window.location.hash)
  const threadId = decodeURIComponent(firstHash.slice('#/chat/'.length))
  await page.evaluate(async (id) => {
    const api = (window as unknown as { api: { invoke(channel: string, payload: unknown): Promise<unknown> } }).api
    const items = Array.from({ length: 100 }, (_, index) => ({
      id: `note:${index}`, kind: 'note', label: `内容 ${index}`, text: `内容 ${index}`, source: ''
    }))
    await api.invoke('chat:context', { threadId: id, items })
  }, threadId)
  await page.goBack()
  await page.locator('.reading-collected').first().click()
  const panel = page.getByRole('complementary', { name: '词条' })
  await panel.getByRole('button', { name: '问模型' }).click()
  await expandDrawer(page)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(firstHash)
  await expect(page.locator('.context-chip-label').getByText('approach', { exact: true })).toBeVisible()
  const remaining = await page.evaluate(async (id) => {
    const api = (window as unknown as { api: { invoke(channel: string, payload: unknown): Promise<unknown> } }).api
    return api.invoke('chat:thread', { threadId: id }) as Promise<{ context: { id: string }[] }>
  }, threadId)
  expect(remaining.context).toHaveLength(102)
  expect(remaining.context.slice(0, 100).map((item) => item.id)).toEqual(
    Array.from({ length: 100 }, (_, index) => `note:${index}`)
  )
  await page.goBack()
  await page.locator('.reading-collected').first().click()
  const reopenedPanel = page.getByRole('complementary', { name: '词条' })
  await expect(reopenedPanel.getByRole('button', { name: '为这句新建对话' })).toHaveCount(0)
  await expect(reopenedPanel.getByRole('button', { name: '问模型' })).toBeVisible()
})

test('注释开关显示当前状态，并与正文的注释一致', async ({ launch }) => {
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()
  const hide = page.getByRole('button', { name: '隐藏原文注释' })
  await expect(hide).toHaveText('原卷注释')
  await expect(hide).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.reading-notes')).toBeVisible()
  await hide.click()
  const show = page.getByRole('button', { name: '显示原文注释' })
  await expect(show).toHaveText('原卷注释')
  await expect(show).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.reading-notes')).toBeHidden()
  await show.click()
  await expect(hide).toHaveText('原卷注释')
  await expect(page.locator('.reading-notes')).toBeVisible()
})

test('阅读页复用文章最近线程，不再并排新开入口', async ({ launch }) => {
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()
  await page.getByRole('button', { name: '问模型' }).click()
  await expandDrawer(page)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toMatch(/^#\/chat\//)
  const firstThread = await page.evaluate(() => window.location.hash)
  await page.goBack()
  await page.getByRole('button', { name: '问模型' }).click()
  await expandDrawer(page)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(firstThread)
  await page.goBack()
  await expect(page.getByRole('button', { name: '新开一条文章对话' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '新开一条' })).toHaveCount(0)
  await page.getByRole('button', { name: '问模型' }).click()
  await expandDrawer(page)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(firstThread)
})

test('打开文章线程失败时留在阅读页并提示', async ({ launch }) => {
  const { page, electronApp } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  if (electronApp === null) throw new Error('需要开发版 Electron 进程')
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()
  await electronApp.evaluate(({ ipcMain }) => ipcMain.removeHandler('chat:open-for-main'))
  const action = page.getByRole('button', { name: '问模型' })
  await action.click()
  await expect(page.getByRole('alert')).toContainText(/没能开对话|没能就着原文打开轻问/)
  await expect(page.locator('[data-question-drawer="true"]')).toHaveCount(0)
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()
  await expect(action).toBeEnabled()
})

test('阅读顶栏在窄窗口仍可见且不横向溢出', async ({ launch }) => {
  const { page, electronApp } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  if (electronApp === null) throw new Error('需要开发版 Electron 进程')
  await page.getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page.getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' }).click()
  for (const requested of [900, 1000, 1100]) {
    await electronApp.evaluate(({ BrowserWindow }, width) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (!window) throw new Error('没有主窗口')
      // 融合标题栏在部分 DPI 下留 1px 非客户区：多要 1px 才是目标内容宽。
      window.setContentSize(width + 1, 820)
    }, requested)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(requested)
    const measurements = await page.evaluate(() => {
      const reading = document.querySelector<HTMLElement>('.reading')!
      const buttons = Array.from(document.querySelectorAll<HTMLElement>('.reading-bar button'))
      return {
        width: window.innerWidth,
        scrollWidth: reading.scrollWidth,
        clientWidth: reading.clientWidth,
        buttons: buttons.map((button) => {
          const box = button.getBoundingClientRect()
          return { left: box.left, right: box.right, width: box.width }
        })
      }
    })
    expect(measurements.scrollWidth).toBeLessThanOrEqual(measurements.clientWidth + 1)
    for (const button of measurements.buttons) {
      expect(button.width).toBeGreaterThan(0)
      expect(button.left).toBeGreaterThanOrEqual(0)
      expect(button.right).toBeLessThanOrEqual(measurements.width + 1)
    }
  }
})
