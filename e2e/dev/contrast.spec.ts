import type { Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/db/database'
import { migrate } from '../../src/main/db/migrations'
import { fixtureArticle, writeCorpusDirectory } from '../../src/testing/corpus-fixture'
import { startSseStub, type SseStub } from '../../src/testing/sse-stub'
import { expect, test } from '../fixtures/app'
import { selectAnswerText } from '../fixtures/answer-selection'
import {
  expectReadableText,
  hexContrast,
  type ContrastSample
} from '../fixtures/contrast'
import { databasePath } from '../fixtures/database'
import { seedWordEntries } from '../fixtures/entries'
import { clickAway, selectText } from '../fixtures/reading'

/**
 * 深色验收：关键文字与状态不是靠肉眼说「能看见」，而是从真实渲染的
 * computed style 取色、逐层合成底色、按 WCAG 公式算比值，逐项断言 ≥4.5:1。
 */

const ANSWER = '第一段：approach 指接近。\n\n第二段：也可以指处理问题的方法。'

/** 加长到能滚动，首页「继续阅读」才有上次停下的句子。 */
function paragraph(lead: string): string {
  return `${lead} The passage keeps going so that the reading column really scrolls instead of sitting still on the first screen.`
}

const article = fixtureArticle({
  id: 'fixture-contrast-2026-06-s1-b',
  year: 2026,
  month: 6,
  set: 1,
  kind: 'long_match',
  sentences: [
    [paragraph('Readers approach a long passage with patience.'), paragraph('Patience and attention are what the reading habit is made of.')],
    [paragraph('Annotations sit beside the text in a quiet column.'), paragraph('A collected word shines amber on the page.')],
    [paragraph('The third paragraph keeps the page tall enough to scroll.'), paragraph('It also gives the reading position somewhere to go.')],
    [paragraph('A fourth paragraph follows without changing the layout.'), paragraph('The column stays six hundred and twenty pixels wide.')],
    [paragraph('The fifth paragraph is here for the same practical reason.'), paragraph('Reading position needs a few screens of text.')],
    [paragraph('The sixth paragraph adds more sentences to the page.'), paragraph('Nothing about the typography changes from one to the next.')],
    [paragraph('The seventh paragraph is nearly the last one.'), paragraph('The reading footer reports the position written back.')],
    [paragraph('The eighth paragraph closes the fixture article.'), paragraph('Every page keeps the same contrast rules.')]
  ],
  annotations: [{ surface: 'patience', gloss: '耐心', paragraph: 0, sentence: 0 }]
})

const articleTitle = '2026年6月 · 第1套 · 长篇匹配'

let corpusDirectory: string
const stubs: SseStub[] = []

test.beforeAll(async () => {
  corpusDirectory = await mkdtemp(join(tmpdir(), 'english-learning-contrast-corpus-'))
  writeCorpusDirectory(corpusDirectory, [article])
})

test.afterAll(async () => {
  await rm(corpusDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

test.afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()))
})

async function createStub(text: readonly string[], thinking: readonly string[] = []): Promise<SseStub> {
  const stub = await startSseStub({ kind: 'stream', text, thinking })
  stubs.push(stub)
  return stub
}

/** 在启动前按指定主题入库，并从 fixture 语料建一本有词条的小库。 */
function seedLibrary(userDataDirectory: string, theme: 'light' | 'dark'): void {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }],
    notes: [{ entryMainForm: 'approach', body: '先记下这个词的常见搭配。' }]
  })
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    migrate(database)
    database
      .prepare(
        `INSERT INTO setting (key, value) VALUES ('theme', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`
      )
      .run(theme)
  } finally {
    database.close()
  }
}

function environment(baseUrl: string): Record<string, string> {
  return {
    CORPUS_DIRECTORY: corpusDirectory,
    DEEPSEEK_BASE_URL: baseUrl,
    DEEPSEEK_API_KEY: 'e2e-contrast-key',
    DEEPSEEK_MODEL: 'deepseek-flash'
  }
}

async function nav(page: Page, label: string): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: label, exact: true })
    .click()
}

async function openArticle(page: Page): Promise<void> {
  await nav(page, '文章库')
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  await page.locator('.library-row').first().click()
  await page
    .getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' })
    .click()
  await expect(page.getByRole('heading', { name: articleTitle, level: 1 })).toBeVisible()
}

const HOME_SAMPLES: ContrastSample[] = [
  { label: '首页大标题', selector: '.home-title' },
  { label: '首页说明', selector: '.home-lede' },
  { label: '区块小标签', selector: '.section-label' },
  { label: '空态小字', selector: '.empty-line' },
  { label: '文章库入口', selector: '.home-library' },
  { label: '主按钮', selector: '.button-primary' },
  { label: '当前导航项', selector: '.nav-item[aria-current="page"]' },
  { label: '普通导航项', selector: '.nav-item:not([aria-current])' },
  { label: '全局栏脚注', selector: '.nav-foot' }
]

const LIBRARY_SAMPLES: ContrastSample[] = [
  { label: '文章库计数', selector: '.library-count' },
  { label: '文章行篇名', selector: '.library-row-name' },
  { label: '文章行元信息', selector: '.library-row-meta' },
  { label: '文章行进度', selector: '.library-row-progress' },
  { label: '文章详情篇名', selector: '.library-detail-title' },
  { label: '详情字段名', selector: '.library-meta dt' },
  { label: '详情字段值', selector: '.library-meta dd' }
]

async function runMainPagesContrast(page: Page): Promise<void> {
  await expectReadableText(page, HOME_SAMPLES)

  await nav(page, '文章库')
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  await expect(page.locator('.library-detail-title')).toBeVisible()
  await expect(page.locator('.library-meta dt').first()).toBeVisible()
  await expect(page.locator('.library-meta dd').first()).toBeVisible()
  await expectReadableText(page, LIBRARY_SAMPLES)

  // 搜索结果里的命中高亮也是文字状态。
  await page.getByRole('searchbox', { name: '搜篇名或正文' }).fill('approach')
  await expect(page.locator('.library-snippet mark').first()).toBeVisible()
  await expectReadableText(page, [
    { label: '搜索命中行元信息', selector: '.library-row-search .library-row-meta' },
    { label: '搜索命中片段', selector: '.library-snippet' },
    { label: '搜索命中高亮', selector: '.library-snippet mark' }
  ])
  await page.getByRole('searchbox', { name: '搜篇名或正文' }).fill('')

  // 全局搜索结果的分组计数、命中类型与片段都是承载信息的文字，不能落到 --ink-3。
  await page.getByRole('button', { name: '全局搜索' }).click()
  const searchDialog = page.getByRole('dialog', { name: '全局搜索' })
  await expect(searchDialog).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索词条与文章' }).fill('approach')
  await expect(page.locator('.global-search-group-count').first()).toBeVisible()
  await expectReadableText(page, [
    { label: '搜索分组计数', selector: '.global-search-group-count' },
    { label: '搜索命中类型', selector: '.global-search-hit-kind' },
    { label: '搜索片段', selector: '.global-search-snippet' },
    { label: '搜索命中高亮', selector: '.global-search-snippet mark' }
  ])
  await page.keyboard.press('Escape')
  await expect(searchDialog).toHaveCount(0)

  await openArticle(page)
  await expectReadableText(page, [
    { label: '阅读正文', selector: '.reading-paragraph' },
    { label: '段落字母', selector: '.reading-letter' },
    { label: '页边注', selector: '.reading-note' },
    { label: '页边注词形', selector: '.reading-note-word' },
    { label: '阅读顶栏篇名', selector: '.reading-bar-title' },
    { label: '阅读工具栏按钮', selector: '.reading-tool' }
  ])

  // 本次选中（麦底）与已收集（琥珀 + 下划线）两种词状态。
  await selectText(page, 0, 'approach')
  await expectReadableText(page, [{ label: '本次选中的词', selector: '.reading-selected' }])

  // 刚收下时的划词卡带只读词典，先等词典结果到齐再取样。
  const collectedPanel = page.getByRole('complementary', { name: '选词结果' })
  await expect(collectedPanel).toBeVisible()
  await expect(collectedPanel.locator('.reading-panel-phonetic')).toBeVisible()
  await expectReadableText(page, [
    { label: '选词卡词形', selector: '.reading-panel-word' },
    { label: '选词卡音标', selector: '.reading-panel-phonetic' },
    { label: '选词卡计数', selector: '.reading-panel-meta' },
    { label: '选词卡原句', selector: '.reading-panel-sentence' },
    { label: '词典释义', selector: '.dictionary-sense-text' }
  ])

  await clickAway(page)
  await expectReadableText(page, [{ label: '已收集的词', selector: '.reading-collected' }])

  // 点已收集的词打开词条卡。
  await page.locator('.reading-collected').first().click()
  const panel = page.getByRole('complementary', { name: '词条' })
  await expect(panel).toBeVisible()
  await expectReadableText(page, [
    { label: '词条卡词形', selector: '.reading-panel-word' },
    { label: '词条卡计数', selector: '.reading-panel-meta' },
    { label: '词条卡原句', selector: '.reading-panel-sentence' },
    { label: '词条卡出处', selector: '.reading-panel-source' }
  ])
  await panel.getByRole('button', { name: '关闭' }).click()

  // 首页继续阅读：回到文章库再回首页，读到哪一句也要看得清。
  await page.locator('.reading-scroll').evaluate((element) => {
    element.scrollTop = 600
  })
  await page.waitForTimeout(900)
  await nav(page, '文章库')
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  await nav(page, '首页')
  await expect(page.locator('.home-continue')).toBeVisible()
  await expectReadableText(page, [
    { label: '继续阅读标题', selector: '.home-continue .home-title' },
    { label: '继续阅读元信息', selector: '.home-meta' },
    { label: '上次停下的位置', selector: '.home-position' },
    { label: '上次停下的原句', selector: '.home-sentence' }
  ])

  // 词条页：原句与词典、学习内容。
  await nav(page, '词条')
  await page.locator('.entries-row').first().click()
  await expect(page.getByRole('heading', { name: 'approach', level: 2 })).toBeVisible()
  await expect(page.locator('.entries-dict-sense')).toBeVisible()
  await expectReadableText(page, [
    { label: '词条名', selector: '.entries-title' },
    { label: '词条计数', selector: '.entries-meta' },
    { label: '词条音标速览', selector: '.entries-dict-phonetic' },
    { label: '词条词典速览', selector: '.entries-dict-sense' },
    { label: '词条学习内容徽标', selector: '.entries-rail-badge' },
    { label: '词条行词形', selector: '.entries-row-name' },
    { label: '词条行元信息', selector: '.entries-row-meta' },
    { label: '筛选下拉按钮', selector: '.entries-filter .custom-select-btn' },
    { label: '筛选标签', selector: '.entries-filter-label' },
    { label: '原句文字', selector: '.entry-sentence-text' },
    { label: '原句里的词形', selector: '.entry-surface' },
    { label: '原句出处', selector: '.entry-sentence-source' },
    { label: '文章分组名', selector: '.entry-group-head' }
  ])

  // 自绘下拉的选项也是承载信息的文字。
  await page.getByRole('combobox', { name: '按学习内容筛选', exact: true }).click()
  await expect(page.locator('.custom-select-opt').first()).toBeVisible()
  await expectReadableText(page, [{ label: '自绘下拉选项', selector: '.custom-select-opt' }])
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: /^词典与学习内容/ }).click()
  await expect(page.locator('.entry-note-body')).toBeVisible()
  await expectReadableText(page, [
    { label: '学习内容正文', selector: '.entry-note-body' },
    { label: '右栏分区标签', selector: '.entries-rail-open .section-label' },
    { label: '右栏小节链接', selector: '.entries-rail-open .section-link' },
    { label: '主词形当前项', selector: '.entry-form-current' }
  ])

  // 设置页：导航、说明、提示与空态。
  await nav(page, '设置')
  await expect(page.getByText('还没有模型提供商')).toBeVisible()
  await expectReadableText(page, [
    { label: '设置当前分区', selector: '.settings-nav-item[aria-current="location"]' },
    { label: '设置说明', selector: '.settings-desc' },
    { label: '空态说明', selector: '.settings-empty' }
  ])
  await page
    .getByRole('complementary', { name: '设置分区' })
    .getByRole('button', { name: '数据' })
    .click()
  await expect(page.getByRole('heading', { name: '数据' })).toBeVisible()
  await expectReadableText(page, [
    { label: '设置提示', selector: '.settings-hint' },
    { label: '数据行', selector: '.data-line' },
    { label: '数据卡片标题', selector: '.data-card-title' },
    { label: '数据路径', selector: '.data-path' }
  ])
}

async function runChatPinsContrast(page: Page, stub: SseStub): Promise<void> {
  await nav(page, '对话')
  await expect(page.getByRole('heading', { name: '新的学习' })).toBeVisible()
  await page.getByRole('textbox', { name: '输入问题' }).fill('approach 怎么用？')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.locator('.assistant-text')).toContainText('approach 指接近')

  await expectReadableText(page, [
    { label: '线程标题', selector: '.chat-title' },
    { label: '线程副标题', selector: '.chat-subtitle' },
    { label: '用户提问', selector: '.chat-message-user' },
    { label: '助手标签', selector: '.assistant-label' },
    { label: '回答正文', selector: '.assistant-text' },
    { label: '思维链折叠行', selector: '.thinking-toggle' },
    { label: '输入框', selector: '.composer-input' },
    { label: '输入提示', selector: '.composer-hint' }
  ])

  // 展开的思维链正文也是灰字。
  await page.locator('.thinking-toggle').click()
  await expectReadableText(page, [{ label: '思维链正文', selector: '.thinking-body' }])

  // 钉住一段到词条：角标、钉板卡片两种状态。
  await selectAnswerText(page, 'approach 指接近')
  await page
    .locator('.selection-capsule')
    .getByRole('button', { name: '钉住', exact: true })
    .click()
  const pinDialog = page.getByRole('dialog', { name: '钉到哪儿' })
  await pinDialog.getByRole('button', { name: '词条 · approach' }).click()
  await pinDialog.getByRole('button', { name: '钉住', exact: true }).click()
  await expect(page.locator('.pin-badge')).toContainText('已钉 · approach')
  await expectReadableText(page, [
    { label: '钉住角标', selector: '.pin-badge' },
    { label: '被钉段落底色上的正文', selector: '.assistant-text p.is-pinned' }
  ])

  // 钉板拉手在收起态也要读得清：计数与竖排文字都承载信息。
  await expectReadableText(page, [
    { label: '钉板拉手计数', selector: '.pin-board-count' },
    { label: '钉板拉手文字', selector: '.pin-board-label' }
  ])

  await page.getByRole('button', { name: /^钉板 / }).click()
  await expect(page.locator('.pin-card')).toBeVisible()
  await expectReadableText(page, [
    { label: '钉板卡片摘录', selector: '.pin-card-excerpt' },
    { label: '钉板卡片出处', selector: '.pin-card-provenance' },
    { label: '钉板落点标签', selector: '.pin-card-target' },
    { label: '钉板卡片动作', selector: '.pin-card-action' },
    { label: '钉板分类 tab', selector: '.pin-board-tab[aria-selected="true"]' },
    { label: '钉板页脚', selector: '.pin-board-foot-text' }
  ])
  await page.getByRole('button', { name: '关闭钉板' }).click()

  // 侧栏未归档计数在有 1 条未归档或普通态都需达标，这里顺便验证对话页错误块与上下文选择器。
  stub.setScript({ kind: 'status', status: 401 })
  await page.getByRole('textbox', { name: '输入问题' }).fill('再问一次')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.locator('.message-error-title')).toContainText('密钥无效')
  await expectReadableText(page, [
    { label: '错误标题', selector: '.message-error-title' },
    { label: '错误说明', selector: '.message-error-detail' },
    { label: '错误下一步', selector: '.message-error-action' }
  ])

  await page.getByRole('button', { name: '添加上下文' }).click()
  await expectReadableText(page, [
    { label: '上下文完成按钮', selector: '.context-picker-done' },
    { label: '上下文选中分类', selector: '.context-picker-tab[aria-selected="true"]' },
    { label: '上下文未选中分类', selector: '.context-picker-tab[aria-selected="false"]' }
  ])
  await page.getByRole('tab', { name: '文章与段落' }).click()
  await expectReadableText(page, [
    { label: '上下文文章标题', selector: '.context-article-title' },
    { label: '上下文加全文按钮', selector: '.context-article-quick' }
  ])
  await page.locator('.context-article-toggle').first().click()
  await expectReadableText(page, [
    { label: '上下文文章段落', selector: '.context-paragraph' }
  ])
  await page.locator('.context-article-quick').first().click()
  await expectReadableText(page, [
    { label: '上下文已加全文标签', selector: '.context-article-quick.is-added' }
  ])
  await page.getByRole('button', { name: '收起上下文' }).click()

  // 来源回跳：学习内容来源行、对话顶部横条与被高亮段落。
  await nav(page, '词条')
  await page.locator('.entries-row').first().click()
  await expect(page.getByRole('heading', { name: 'approach', level: 2 })).toBeVisible()
  await page.getByRole('button', { name: /^词典与学习内容/ }).click()
  await expect(
    page.locator('.entry-note-body').filter({ hasText: 'approach 指接近' })
  ).toBeVisible()
  await expectReadableText(page, [
    { label: '学习内容正文', selector: '.entry-note-body' },
    { label: '学习内容出处', selector: '.entry-note-source' },
    { label: '看原对话链接', selector: '.entry-source-link' }
  ])
  await page.getByRole('button', { name: '看原对话' }).click()
  await expect(page.locator('.pin-source-banner')).toBeVisible()
  await expectReadableText(page, [
    { label: '来源横条', selector: '.pin-source-banner' },
    { label: '来源提示', selector: '.pin-source-hint' },
    {
      label: '被回跳高亮段落里的正文',
      selector: '.assistant-text p.is-source-hit'
    }
  ])
}

const EXPECTED_TOKENS: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--bg-chassis': '#ebe7e0',
    '--bg-canvas': '#faf9f5',
    '--bg-elevated': '#ffffff',
    '--bg-subtle': '#f2efe9',
    '--paper': '#faf9f5',
    '--panel': '#ffffff',
    '--sunken': '#f2efe9',
    '--ink': '#1b1a17',
    '--ink-2': '#635f56',
    '--accent': '#955612',
    '--amber': '#955612',
    '--amber-underline': '#8a6a28',
    '--blue': '#2a5ca5',
    '--bed-select': '#f2e4be',
    '--bed-pin': '#fbf2dc',
    '--danger': '#b83d27',
    '--danger-bed': '#fdf4ee',
    '--success': '#21734c'
  },
  dark: {
    '--bg-chassis': '#0f0f11',
    '--bg-canvas': '#17171a',
    '--bg-elevated': '#202024',
    '--bg-subtle': '#1c1c20',
    '--paper': '#17171a',
    '--panel': '#202024',
    '--sunken': '#1c1c20',
    '--ink': '#eeeae1',
    '--ink-2': '#a39e95',
    '--accent': '#e2aa4e',
    '--amber': '#e2aa4e',
    '--amber-underline': '#c9a15a',
    '--blue': '#7fa9ec',
    '--bed-select': '#4a3b1e',
    '--bed-pin': '#332a15',
    '--danger': '#e6826b',
    '--danger-bed': '#2e1f1a',
    '--success': '#5ac490'
  }
}

test.describe('收官验收 · 浅色与深色 WCAG 对比度', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme === 'light' ? '浅色' : '深色'} · 首页、文章库、阅读、词条与设置的关键文字达到 4.5:1`, async ({
      launch,
      userDataDirectory
    }) => {
      const stub = await createStub(['答'])
      seedLibrary(userDataDirectory, theme)
      const { page } = await launch({ env: environment(stub.baseUrl) })
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await runMainPagesContrast(page)
    })

    test(`${theme === 'light' ? '浅色' : '深色'} · 对话、错误、钉住、来源回跳与设置报错的状态可辨`, async ({
      launch,
      userDataDirectory
    }) => {
      const stub = await createStub([ANSWER], ['先看语境。'])
      seedLibrary(userDataDirectory, theme)
      const { page } = await launch({ env: environment(stub.baseUrl) })
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await runChatPinsContrast(page, stub)
    })
  }

  test('浅色与深色 token 数值与两两对比度对照校准表（全员 ≥ 4.5:1）', async ({ launch }) => {
    const stub = await createStub(['答'])
    const { page } = await launch({ env: environment(stub.baseUrl) })

    const pairs: Array<[string, string, string]> = [
      ['正文在底盘', '--ink', '--bg-chassis'],
      ['正文在画布', '--ink', '--bg-canvas'],
      ['正文在卡片', '--ink', '--bg-elevated'],
      ['正文在沉底', '--ink', '--bg-subtle'],
      ['次级文字在底盘', '--ink-2', '--bg-chassis'],
      ['次级文字在画布', '--ink-2', '--bg-canvas'],
      ['次级文字在卡片', '--ink-2', '--bg-elevated'],
      ['次级文字在沉底', '--ink-2', '--bg-subtle'],
      ['已收集琥珀在底盘', '--accent', '--bg-chassis'],
      ['已收集琥珀在画布', '--accent', '--bg-canvas'],
      ['已收集琥珀在卡片', '--accent', '--bg-elevated'],
      ['已收集琥珀在沉底', '--accent', '--bg-subtle'],
      ['钉住标签琥珀在底色', '--accent', '--bed-pin'],
      ['已收集虚线下划线', '--amber-underline', '--bg-canvas'],
      ['稍后看蓝字在底盘', '--blue', '--bg-chassis'],
      ['稍后看蓝字在画布', '--blue', '--bg-canvas'],
      ['稍后看蓝字在卡片', '--blue', '--bg-elevated'],
      ['危险文字在画布', '--danger', '--bg-canvas'],
      ['危险文字在错误底色', '--danger', '--danger-bed'],
      ['成功文字在底盘', '--success', '--bg-chassis'],
      ['成功文字在画布', '--success', '--bg-canvas'],
      ['本次选中的正文', '--ink', '--bed-select'],
      ['钉住摘要的正文', '--ink', '--bed-pin']
    ]

    for (const theme of ['light', 'dark'] as const) {
      const tokens = await page.evaluate((targetTheme) => {
        document.documentElement.dataset.theme = targetTheme
        const style = getComputedStyle(document.documentElement)
        const names = [
          '--bg-chassis',
          '--bg-canvas',
          '--bg-elevated',
          '--bg-subtle',
          '--paper',
          '--panel',
          '--sunken',
          '--ink',
          '--ink-2',
          '--accent',
          '--amber',
          '--amber-underline',
          '--blue',
          '--bed-select',
          '--bed-pin',
          '--danger',
          '--danger-bed',
          '--success'
        ]
        return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]))
      }, theme)

      expect(tokens).toMatchObject(EXPECTED_TOKENS[theme])
      for (const [label, foreground, background] of pairs) {
        const ratio = hexContrast(tokens[foreground]!, tokens[background]!)
        expect(
          ratio,
          `${theme} ${label}：${foreground} 在 ${background} 上只有 ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(4.5)
      }
    }

    // 深色主画布不是纯黑，层次靠表面亮度区分而不是把暗色一压到底。
    expect(EXPECTED_TOKENS.dark['--bg-canvas']).not.toBe('#000000')
    expect(hexContrast(EXPECTED_TOKENS.dark['--ink']!, EXPECTED_TOKENS.dark['--bg-canvas']!)).toBeGreaterThan(10)
  })
})
