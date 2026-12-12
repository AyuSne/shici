import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureArticle, writeCorpusDirectory } from '../../src/testing/corpus-fixture'
import { expect, test } from '../fixtures/app'
import { seedWordEntries } from '../fixtures/entries'

/**
 * #80 质感底座：统一 1.5px currentColor 线框图标、6px 暖色细滚动条
 * （词条页不再双滚动条并排）、主按钮悬停与按压反馈。
 */

const article = fixtureArticle({
  id: 'fixture-shell-craft-2026-06-s1-c1',
  year: 2026,
  month: 6,
  set: 1,
  sentences: [
    ['Employers approach hiring differently.', 'Context keeps the skill alive.'],
    ['A second paragraph keeps the entry page populated.'],
    ['A third paragraph gives the page enough height.']
  ]
})

let corpusDirectory: string

test.beforeAll(async () => {
  corpusDirectory = await mkdtemp(join(tmpdir(), 'english-learning-shell-craft-'))
  writeCorpusDirectory(corpusDirectory, [article])
})

test.afterAll(async () => {
  await rm(corpusDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function nav(page: import('@playwright/test').Page) {
  return page.getByRole('navigation', { name: '全局导航' })
}

test('全局栏与阅读工具栏使用同一套 1.5px currentColor 线框图标', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })

  const navIcons = page.locator('.globals .icon')
  await expect(navIcons).toHaveCount(8)
  const navMetrics = await navIcons.evaluateAll((icons) =>
    icons.map((icon) => {
      const style = getComputedStyle(icon)
      return {
        strokeWidth: style.strokeWidth,
        stroke: style.stroke,
        color: style.color
      }
    })
  )
  for (const metric of navMetrics) {
    expect(metric.strokeWidth).toBe('1.5px')
    expect(metric.stroke).toBe(metric.color)
  }

  await nav(page).getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page
    .getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' })
    .click()
  await expect(page.locator('[data-reading-page="true"]')).toBeVisible()

  const toolIcons = page.locator('.reading-bar-actions .icon')
  // 阅读顶栏：已拾词 / 原卷对照 / 问模型 / 原卷注释 / 轻遮重读 / 排版 / 专注。
  // 这份夹具语料没有卷内题面，所以不出现「本篇题目」；其余入口都在。
  await expect(toolIcons).toHaveCount(7)
  const toolMetrics = await toolIcons.evaluateAll((icons) =>
    icons.map((icon) => getComputedStyle(icon).strokeWidth)
  )
  expect(toolMetrics).toEqual(Array.from({ length: 7 }, () => '1.5px'))
})

test('全局滚动条是 6px 级别的暖色细条，词条页不再并排两条滚动条', async ({
  launch,
  userDataDirectory
}) => {
  const words = [
    'Employers',
    'approach',
    'hiring',
    'differently',
    'Context',
    'keeps',
    'skill',
    'alive',
    'second',
    'paragraph',
    'entry',
    'page',
    'populated',
    'third',
    'gives',
    'enough',
    'height'
  ]
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: words.map((needle, index) => ({
      entry: article,
      paragraphIndex: index < 8 ? 0 : index < 13 ? 1 : 2,
      needle
    }))
  })
  const handle = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  const { page, electronApp } = handle
  if (electronApp === null) throw new Error('需要开发版 Electron 进程')
  await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) throw new Error('没有主窗口')
    window.setContentSize(1000, 640)
  })
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBeLessThanOrEqual(642)

  await nav(page).getByRole('button', { name: '词条' }).click()
  await page.locator('.entries-row').filter({ hasText: 'Employers' }).click()
  await expect(page.getByRole('heading', { name: 'Employers', level: 2 })).toBeVisible()

  const scrollbars = await page.evaluate(() => {
    const rows = document.querySelector<HTMLElement>('.entries-rows')
    const main = document.querySelector<HTMLElement>('main')
    if (rows === null || main === null) return null
    return {
      rowsVisible: getComputedStyle(rows).scrollbarWidth,
      rowsScrollable: rows.scrollHeight > rows.clientHeight + 1,
      rowsScrollbarWidth: rows.offsetWidth - rows.clientWidth,
      mainScrollable: main.scrollHeight > main.clientHeight + 1,
      mainScrollbarWidth: main.offsetWidth - main.clientWidth
    }
  })
  // 左栏仍可独立滚动（位置会被记住），但它的滚动条藏起来：
  // 页面上只看见 <main> 这一条 6px 细滚动条（::-webkit-scrollbar，无 Windows 箭头），不再两条并排。
  expect(scrollbars).not.toBeNull()
  expect(scrollbars!.rowsScrollable).toBe(true)
  expect(scrollbars!.rowsVisible).toBe('none')
  expect(scrollbars!.rowsScrollbarWidth).toBe(0)
  expect(scrollbars!.mainScrollable).toBe(true)
  expect(scrollbars!.mainScrollbarWidth).toBeGreaterThan(0)
  expect(scrollbars!.mainScrollbarWidth).toBeLessThanOrEqual(8)
})

test('主按钮悬停与按压都有清晰反馈，不缩放不弹跳', async ({ launch }) => {
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory } })
  const button = page.locator('.home-actions .button-primary').first()
  await expect(button).toBeVisible()

  const read = () =>
    button.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        background: style.backgroundColor,
        transform: style.transform
      }
    })

  const normal = await read()
  await button.hover()
  await expect.poll(async () => (await read()).background).not.toBe(normal.background)
  const hovered = await read()

  const box = await button.boundingBox()
  if (box === null) throw new Error('按钮没有尺寸')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(async () => (await read()).background).not.toBe(hovered.background)
  const pressed = await read()
  await page.mouse.up()

  expect(pressed.background).not.toBe(normal.background)
  // 按压只允许 1px 下沉，不做缩放。
  expect(pressed.transform === 'none' || /matrix\(1, 0, 0, 1, 0, 1\)/.test(pressed.transform)).toBe(
    true
  )
})

test('随包 Source Serif 4 离线可用，英文正文用衬线且中文标题与界面保持无衬线', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks: [{ entry: article, paragraphIndex: 0, needle: 'approach' }]
  })
  const externalUrls: string[] = []
  const { page } = await launch({ env: { CORPUS_DIRECTORY: corpusDirectory, DEEPSEEK_API_KEY: '' } })
  page.on('request', (request) => {
    const url = request.url()
    if (/^https?:\/\//i.test(url) && !/^https?:\/\/(127\.0\.0\.1|localhost)/i.test(url)) {
      externalUrls.push(url)
    }
  })

  const homeFonts = await page.evaluate(() => {
    const homeTitle = document.querySelector('.home-title')
    const brand = document.querySelector('.globals .brand')
    return {
      homeTitleFont: homeTitle ? getComputedStyle(homeTitle).fontFamily : '',
      brandFont: brand ? getComputedStyle(brand).fontFamily : ''
    }
  })

  expect(homeFonts.homeTitleFont.toLowerCase()).not.toContain('source serif')
  expect(homeFonts.homeTitleFont.toLowerCase()).not.toContain('simsun')
  expect(homeFonts.brandFont.toLowerCase()).not.toContain('source serif')
  expect(homeFonts.brandFont.toLowerCase()).not.toContain('simsun')

  // 进入阅读页，验证英文正文自动触发随包 Source Serif 4（Regular + Italic）离线加载。
  await nav(page).getByRole('button', { name: '文章库' }).click()
  await page.locator('.library-row').first().click()
  await page
    .getByRole('complementary', { name: '文章详情' })
    .getByRole('button', { name: '继续阅读' })
    .click()
  const readingParagraph = page.locator('.reading-paragraph').first()
  await expect(readingParagraph).toBeVisible()

  const typography = await page.evaluate(async () => {
    await document.fonts.ready
    const autoLoadedFaces: Array<{ style: string; weight: string }> = []
    document.fonts.forEach((face) => {
      if (face.family.replace(/['"]/g, '') === 'Source Serif 4' && face.status === 'loaded') {
        autoLoadedFaces.push({ style: face.style, weight: face.weight })
      }
    })
    await document.fonts.load('italic 400 16px "Source Serif 4"', 'approach')
    const allLoadedFaces: Array<{ style: string; weight: string }> = []
    document.fonts.forEach((face) => {
      if (face.family.replace(/['"]/g, '') === 'Source Serif 4' && face.status === 'loaded') {
        allLoadedFaces.push({ style: face.style, weight: face.weight })
      }
    })
    const paragraph = document.querySelector('.reading-paragraph')
    return {
      autoLoadedCount: autoLoadedFaces.length,
      regularReady: document.fonts.check('400 16px "Source Serif 4"', 'approach'),
      italicReady: document.fonts.check('italic 400 16px "Source Serif 4"', 'approach'),
      hasItalicFace: allLoadedFaces.some((face) => face.style === 'italic'),
      readingFont: paragraph ? getComputedStyle(paragraph).fontFamily : ''
    }
  })

  expect(externalUrls).toEqual([])
  expect(typography.autoLoadedCount).toBeGreaterThanOrEqual(1)
  expect(typography.regularReady).toBe(true)
  expect(typography.italicReady).toBe(true)
  expect(typography.hasItalicFace).toBe(true)
  expect(typography.readingFont.toLowerCase()).toContain('source serif 4')
})
