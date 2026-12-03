import type { ElectronApplication, Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPin } from '../../src/main/pins/pins'
import { openDatabase } from '../../src/main/db/database'
import { fixtureArticle, writeCorpusDirectory } from '../../src/testing/corpus-fixture'
import { expect, test } from '../fixtures/app'
import { seedWordGroupThread } from '../fixtures/chat'
import { databasePath } from '../fixtures/database'
import { seedWordEntries, type SeedPick } from '../fixtures/entries'

/**
 * #88 词条页、对话页与钉板的去框与动效升级：
 * 不看截图，从真实渲染的 computed style、DOM 结构与键盘路径验证交付项。
 */

const article = fixtureArticle({
  id: 'fixture-motion-2026-06-s1-a',
  year: 2026,
  month: 6,
  set: 1,
  sentences: [
    ['Employers approach hiring differently.', 'Approaching a new desk takes patience.'],
    ['Context keeps the skill alive.', 'Repeated words stick.'],
    ['The counter stays open late.', 'Another line closes the paragraph.']
  ]
})

const picks: SeedPick[] = [
  { entry: article, paragraphIndex: 0, needle: 'approach', at: '2026-11-18T08:00:00.000Z' },
  { entry: article, paragraphIndex: 1, needle: 'Context', at: '2026-11-18T08:05:00.000Z' },
  { entry: article, paragraphIndex: 2, needle: 'counter', at: '2026-11-18T08:10:00.000Z' }
]

const ANSWER = '第一段：approach 是接近。\n\n第二段：complain 只是抱怨。'

let corpusDirectory: string

test.beforeAll(async () => {
  corpusDirectory = await mkdtemp(join(tmpdir(), 'english-learning-motion-corpus-'))
  writeCorpusDirectory(corpusDirectory, [article])
})

test.afterAll(async () => {
  await rm(corpusDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function environment(): Record<string, string> {
  return { CORPUS_DIRECTORY: corpusDirectory }
}

async function openEntries(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '词条' })
    .click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
}

/** 种一条带两条未归档钉住的对话，返回线程 id。 */
function seedThread(userDataDirectory: string): string {
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    const { threadId, answerId } = seedWordGroupThread(database, {
      entries: [],
      question: '这句怎么理解？',
      answer: ANSWER
    })
    for (const needle of ['approach 是接近', 'complain']) {
      const start = ANSWER.indexOf(needle)
      const pinned = createPin(database, {
        threadId,
        answerId,
        start,
        end: start + needle.length,
        target: { kind: 'unfiled' }
      })
      if (pinned.status !== 'pinned') throw new Error('没钉上')
    }
    return threadId
  } finally {
    database.close()
  }
}

async function resizeTo(
  page: Page,
  electronApp: ElectronApplication | null,
  width: number
): Promise<void> {
  if (electronApp !== null) {
    await electronApp.evaluate(
      ({ BrowserWindow }, size) => {
        const window = BrowserWindow.getAllWindows()[0]
        if (window === undefined) throw new Error('没有主窗口')
        window.setContentSize(size.width, size.height)
      },
      { width, height: 860 }
    )
  } else {
    await page.setViewportSize({ width, height: 860 })
  }
  await expect
    .poll(() => page.evaluate(() => window.innerWidth), { timeout: 5_000 })
    .toBeLessThanOrEqual(width + 2)
  await page.waitForTimeout(200)
}

test('词条页左栏：选中高亮是一块跟着走的滑块，↑/↓ 换词条时滑过去', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, { picks })
  const { page } = await launch({ env: environment() })
  await openEntries(page)
  await expect(page.locator('.entries-row')).toHaveCount(3)

  const indicator = page.locator('.entries-active-bg')
  await expect(indicator).toHaveCount(1)
  // 还没选词条时没有高亮。
  await expect(indicator).toHaveCSS('opacity', '0')

  await page.locator('.entries-row').first().click()
  await expect(indicator).toHaveCSS('opacity', '1')
  const firstGeometry = await indicator.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      height: element.getBoundingClientRect().height,
      transform: style.transform,
      transition: style.transitionProperty,
      duration: style.transitionDuration
    }
  })
  expect(firstGeometry.height).toBeGreaterThan(20)
  // FLIP 滑块：位置走 transform，尺寸走 height，弹簧曲线 240ms。
  expect(firstGeometry.transition).toContain('transform')
  expect(firstGeometry.transition).toContain('height')
  expect(firstGeometry.duration).toContain('0.24s')
  // 高亮只覆盖行本身，不盖到左侧多选框那一列。
  const columns = await page.evaluate(() => {
    const row = document.querySelector('.entries-row')
    const pill = document.querySelector('.entries-active-bg')
    if (row === null || pill === null) throw new Error('缺少行或高亮')
    return {
      rowLeft: Math.round(row.getBoundingClientRect().left),
      pillLeft: Math.round(pill.getBoundingClientRect().left),
      pillWidth: Math.round(pill.getBoundingClientRect().width),
      rowWidth: Math.round(row.getBoundingClientRect().width)
    }
  })
  expect(columns.pillLeft).toBe(columns.rowLeft)
  expect(Math.abs(columns.pillWidth - columns.rowWidth)).toBeLessThanOrEqual(1)

  // ↑/↓ 换词条：高亮跟着滑到下一行，地址与中栏都跟着换。
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.entries-row').nth(1)).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(async () =>
      indicator.evaluate((element) => getComputedStyle(element).transform)
    )
    .not.toBe(firstGeometry.transform)
})

test('词条页 4 处原生 select 全部换成自绘下拉，键盘方向键 / Enter / Esc 都能用', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks,
    notes: [{ entryMainForm: 'approach', body: '记：approach 是「做法」。' }]
  })
  const { page } = await launch({ env: environment() })
  await openEntries(page)

  // 页面上不再有任何原生 select。
  await expect(page.locator('select')).toHaveCount(0)

  const filter = page.getByRole('combobox', { name: '按学习内容筛选', exact: true })
  await expect(filter).toHaveCount(1)
  // Esc 关掉不选。
  await filter.focus()
  await filter.press('Enter')
  await expect(page.getByRole('listbox', { name: '按学习内容筛选', exact: true })).toBeVisible()
  await filter.press('Escape')
  await expect(page.getByRole('listbox', { name: '按学习内容筛选', exact: true })).toHaveCount(0)
  // 方向键 + Enter 选中「没有学习内容」。
  await filter.press('Enter')
  await filter.press('ArrowDown')
  await filter.press('ArrowDown')
  await filter.press('Enter')
  await expect(filter).toContainText('没有学习内容')
  await expect(page.locator('.entries-row')).toHaveCount(2)
  await filter.click()
  await page
    .getByRole('listbox', { name: '按学习内容筛选', exact: true })
    .getByRole('option', { name: '全部', exact: true })
    .click()
  await expect(page.locator('.entries-row')).toHaveCount(3)

  // 「更多」里的三处下拉同样换掉了。
  await page
    .locator('.entries-row')
    .filter({ has: page.locator('.entries-row-name', { hasText: /^approach$/ }) })
    .click()
  await page.getByRole('button', { name: /^词典与学习内容/ }).click()
  const rail = page.locator('.entries-rail-open')
  await rail.getByRole('button', { name: '词条维护' }).click()
  await rail.getByRole('menuitem', { name: '移动学习内容…' }).click()
  const moveNote = rail.getByRole('combobox', { name: '要移动的学习内容', exact: true })
  await expect(moveNote).toBeVisible()
  await expect(rail.locator('select')).toHaveCount(0)
})

test('词条页右栏：有学习内容时默认只读，点「编辑」或「写一条」才展开输入框', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, {
    picks,
    notes: [{ entryMainForm: 'approach', body: '记：approach 是「做法」。' }]
  })
  const { page } = await launch({ env: environment() })
  await openEntries(page)
  await page
    .locator('.entries-row')
    .filter({ has: page.locator('.entries-row-name', { hasText: /^approach$/ }) })
    .click()
  await page.getByRole('button', { name: /^词典与学习内容/ }).click()

  const rail = page.locator('.entries-rail-open')
  // 只读：正文在，写新一条的输入框不在。
  await expect(rail.locator('.entry-note-body')).toHaveText(['记：approach 是「做法」。'])
  await expect(rail.getByRole('textbox', { name: '写学习内容' })).toHaveCount(0)

  // 点「写一条」才展开，正文与编辑器不同屏（正文还在，输入框才出现）。
  await rail.getByRole('button', { name: '写一条' }).click()
  await expect(rail.getByRole('textbox', { name: '写学习内容' })).toBeVisible()
  await rail.getByRole('button', { name: '取消', exact: true }).click()
  await expect(rail.getByRole('textbox', { name: '写学习内容' })).toHaveCount(0)

  // 单条编辑：点「编辑」才换成输入框。
  await expect(rail.getByRole('textbox', { name: '编辑学习内容' })).toHaveCount(0)
  await rail.locator('.entry-note').first().getByRole('button', { name: '编辑' }).click()
  await expect(rail.getByRole('textbox', { name: '编辑学习内容' })).toBeVisible()
  await expect(rail.locator('.entry-note-body')).toHaveCount(0)
})

test('对话页左栏折叠走真实的宽度与透明度过渡，不再用 display: none', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, { picks })
  const { page, electronApp } = await launch({ env: environment() })
  await resizeTo(page, electronApp, 1280)
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '对话' })
    .click()
  await expect(page.getByRole('heading', { name: '新的学习' })).toBeVisible()

  const rail = page.locator('.chat-rail')
  const motion = await rail.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      display: style.display,
      property: style.transitionProperty,
      duration: style.transitionDuration
    }
  })
  expect(motion.display).toBe('flex')
  expect(motion.property).toContain('width')
  expect(motion.property).toContain('opacity')
  expect(motion.duration).toContain('0.24s')

  await page.getByRole('button', { name: '对话列表' }).click()
  await expect(page.locator('.chat-page')).toHaveAttribute('data-rail-collapsed', 'true')
  // 折叠后仍是 flex（不是 display: none），宽度真的收到 0。
  await expect
    .poll(async () => Math.round((await rail.boundingBox())?.width ?? -1))
    .toBe(0)
  expect(await rail.evaluate((element) => getComputedStyle(element).display)).toBe('flex')
})

test('钉板抽屉是纯合成层滑出，随时可打断，Esc 关闭；tab 有滑动指示器', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, { picks })
  const threadId = seedThread(userDataDirectory)
  const { page, electronApp } = await launch({ env: environment() })
  await resizeTo(page, electronApp, 1280)
  await page.evaluate((id) => {
    window.location.hash = `#/chat/${id}`
  }, threadId)
  await expect(page.locator('.assistant-text')).toContainText('approach 是接近')

  const handle = page.getByRole('button', { name: /^钉板 / })
  await handle.click()
  const drawer = page.locator('.pin-board-open')
  await expect(drawer).toBeVisible()
  const drawerMotion = await drawer.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      property: style.transitionProperty,
      duration: style.transitionDuration,
      animation: style.animationName
    }
  })
  // 纯 transform + opacity：没有自带的位移关键帧。
  expect(drawerMotion.animation).toBe('none')
  expect(drawerMotion.property).toContain('transform')
  expect(drawerMotion.property).toContain('opacity')

  // 分类 tab 有一块跟着走的指示器。
  const tabs = page.locator('.pin-board-tabs')
  const tabIndicator = tabs.locator('.motion-indicator')
  await expect(tabIndicator).toHaveCount(1)
  await expect(tabIndicator).toHaveCSS('opacity', '1')
  // 没有当前对话钉住时默认开在「未归档」，切到「当前对话」看指示器滑过去。
  const unfiledTab = page.getByRole('tab', { name: /未归档 2/ })
  await expect(unfiledTab).toHaveAttribute('aria-selected', 'true')
  const before = await tabIndicator.evaluate((element) => getComputedStyle(element).transform)
  await page.getByRole('tab', { name: /当前对话 0/ }).click()
  await expect(page.getByRole('tab', { name: /当前对话 0/ })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect
    .poll(async () => tabIndicator.evaluate((element) => getComputedStyle(element).transform))
    .not.toBe(before)

  // Esc 关闭，拉手回来。
  await page.keyboard.press('Escape')
  await expect(page.locator('.pin-board-open')).toHaveCount(0)
  await expect(handle).toBeVisible()
})

test('钉板归位后卡片先收合高度再消失，撤销后原地展开回来', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, { picks })
  const threadId = seedThread(userDataDirectory)
  const { page, electronApp } = await launch({ env: environment() })
  await resizeTo(page, electronApp, 1280)
  await page.evaluate((id) => {
    window.location.hash = `#/chat/${id}`
  }, threadId)
  await expect(page.locator('.assistant-text')).toContainText('approach 是接近')

  await page.getByRole('button', { name: /^钉板 / }).click()
  await page.getByRole('tab', { name: /未归档 2/ }).click()
  await expect(page.locator('.pin-card')).toHaveCount(2)

  // 每张卡都包在一层拉帘里：收合走 grid-template-rows 过渡。
  const curtains = page.locator('.pin-card-curtain')
  await expect(curtains).toHaveCount(2)
  const curtainMotion = await curtains.first().evaluate((element) => {
    const style = getComputedStyle(element)
    return { property: style.transitionProperty, duration: style.transitionDuration }
  })
  expect(curtainMotion.property).toContain('grid-template-rows')
  expect(curtainMotion.duration).toContain('0.24s')

  await page.locator('.pin-card').first().getByRole('button', { name: '丢弃' }).click()
  await expect(page.getByRole('status')).toContainText('已丢弃')
  // 收合动画跑完才从列表里移出。
  await expect(page.locator('.pin-card')).toHaveCount(1)

  await page.getByRole('button', { name: '撤销' }).click()
  await expect(page.locator('.pin-card')).toHaveCount(2)
  await expect(page.locator('.pin-card-curtain')).toHaveCount(2)
})

test('prefers-reduced-motion: reduce 下这些动效全部归零', async ({
  launch,
  userDataDirectory
}) => {
  seedWordEntries(userDataDirectory, corpusDirectory, { picks })
  const threadId = seedThread(userDataDirectory)
  const { page, electronApp } = await launch({ env: environment() })
  await resizeTo(page, electronApp, 1280)
  await page.emulateMedia({ reducedMotion: 'reduce' })

  await openEntries(page)
  await page.locator('.entries-row').first().click()
  const entriesMotion = await page.evaluate(() => {
    const read = (selector: string): { duration: string; animation: string } => {
      const element = document.querySelector(selector)
      if (element === null) throw new Error(`没有 ${selector}`)
      const style = getComputedStyle(element)
      return { duration: style.transitionDuration, animation: style.animationName }
    }
    return {
      indicator: read('.entries-active-bg'),
      row: read('.entries-row')
    }
  })
  expect(entriesMotion.indicator.duration.split(',')).toEqual(['0s'])
  expect(entriesMotion.row.duration.split(',')).toEqual(['0s'])

  await page.evaluate((id) => {
    window.location.hash = `#/chat/${id}`
  }, threadId)
  await expect(page.locator('.assistant-text')).toContainText('approach 是接近')
  await page.getByRole('button', { name: /^钉板 / }).click()
  await expect(page.locator('.pin-board-open')).toBeVisible()
  const chatMotion = await page.evaluate(() => {
    const read = (selector: string): string[] => {
      const element = document.querySelector(selector)
      if (element === null) throw new Error(`没有 ${selector}`)
      const style = getComputedStyle(element)
      return [style.transitionDuration, style.animationName]
    }
    return {
      rail: read('.chat-rail'),
      drawer: read('.pin-board-open'),
      card: read('.pin-card-curtain')
    }
  })
  for (const value of Object.values(chatMotion)) {
    expect(value[0].split(',')).toEqual(['0s'])
    expect(value[1]).toBe('none')
  }
})
