import { expect, test } from '../fixtures/app'

/**
 * 全卷英文选词：正文、题干、选项、听力、选填词库与非文章正文都能收；
 * 同一词条在不同卷面出处各留一条，重复圈同一处不增数；
 * 词条页与全局搜索都能回到卷面里的实际命中处，并只高亮真实范围。
 */

const paperId = 'cet6-2026-06-s1'
const readingUnitId = 'cet6-2026-06-s1-c1'

/** 在某个元素内部精确圈出一段文字，再补一次 mouseup，走页面真实的选区处理。 */
async function selectWithin(
  page: import('@playwright/test').Page,
  selector: string,
  text: string
): Promise<void> {
  await expect(page.locator(selector).first()).toBeAttached()
  await page.evaluate(
    ({ selector: targetSelector, text: target }) => {
      const root = document.querySelector<HTMLElement>(targetSelector)
      if (!root) throw new Error(`没有 ${targetSelector}`)
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const nodes: { node: Text; start: number }[] = []
      let full = ''
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        nodes.push({ node, start: full.length })
        full += node.textContent ?? ''
      }
      const start = full.indexOf(target)
      if (start < 0) throw new Error(`${targetSelector} 里没有 ${target}`)
      const locate = (offset: number): [Text, number] => {
        for (const entry of nodes) {
          const length = entry.node.textContent?.length ?? 0
          if (offset >= entry.start && offset <= entry.start + length) {
            return [entry.node, offset - entry.start]
          }
        }
        const last = nodes.at(-1)
        if (!last) throw new Error('没有文字节点')
        return [last.node, last.node.textContent?.length ?? 0]
      }
      const [startNode, startOffset] = locate(start)
      const [endNode, endOffset] = locate(start + target.length)
      const range = document.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)
      const selection = window.getSelection()
      if (!selection) throw new Error('没有选区')
      selection.removeAllRanges()
      selection.addRange(range)
      root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    },
    { selector, text }
  )
}

async function closeCollectedPanel(page: import('@playwright/test').Page): Promise<void> {
  const panel = page.getByRole('complementary', { name: '选词结果' })
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: '关闭' }).click()
  await expect(panel).toHaveCount(0)
}

async function openPaper(page: import('@playwright/test').Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' })
    .click()
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  await page.locator(`[data-paper-open="${paperId}"]`).click()
  await expect(
    page.getByRole('heading', { name: '六级 · 2026年6月 · 第1套', level: 1 })
  ).toBeVisible()
}

async function openEntry(
  page: import('@playwright/test').Page,
  mainForm: string
): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '词条' })
    .click()
  await expect(page.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
  await page.locator('.entries-row').filter({ hasText: mainForm }).first().click()
  await expect(
    page.getByRole('region', { name: '词条内容' }).getByRole('heading', { level: 2 })
  ).toHaveText(mainForm)
}

test('正文与第 47 题 A 项各收一处、重收不增数，从词条回到卷面实际命中处', async ({
  launch,
  userDataDirectory
}) => {
  const first = await launch()
  const page = first.page
  await openPaper(page)

  // 1) 正文认可 harassment
  const bodySelector = `[data-paper-unit="${readingUnitId}"] [data-paragraph-id="2"]`
  await selectWithin(page, bodySelector, 'harassment')
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-word')
  ).toHaveText('harassment')
  await closeCollectedPanel(page)
  await expect(page.locator(`${bodySelector} .reading-collected`)).toHaveText('harassment')

  // 2) 第 47 题 A 项再收一次：同一个词条、新增一处卷面出处
  const optionSelector = `[data-paper-target="option:${readingUnitId}:q-2:A"]`
  const optionText =
    'The more frequently they interact on social media, the more they experience harassment.'
  await selectWithin(page, optionSelector, 'harassment')
  const collected = page.getByRole('complementary', { name: '选词结果' })
  await expect(collected).toBeVisible()
  await expect(collected).toContainText('1 条原句')
  await expect(collected).toContainText('1 处卷面')
  await closeCollectedPanel(page)
  await expect(page.locator(`${optionSelector} .paper-text-mark`)).toHaveText('harassment')

  // 3) 同一处再圈一次：不新增处数
  await selectWithin(page, optionSelector, 'harassment')
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-eyebrow')
  ).toHaveText('这一处已经收过')
  await expect(page.getByText('这条出处已经收过')).toBeVisible()
  await closeCollectedPanel(page)

  // 3b) 题目抽屉与整卷同步：独立打开本篇，抽屉里同一处已有高亮；再收一次仍不增数
  await page
    .locator(`[data-paper-unit="${readingUnitId}"]`)
    .getByRole('button', { name: '独立打开' })
    .click()
  await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'unit')
  await page.getByRole('button', { name: '本篇题目' }).click()
  await expect(page.locator('.reading-questions-panel')).toBeVisible()
  const drawerOption = `[data-questions-scroll="true"] [data-paper-target="option:${readingUnitId}:q-2:A"]`
  await expect(page.locator(`${drawerOption} .paper-text-mark`)).toHaveText('harassment')
  await selectWithin(page, drawerOption, 'harassment')
  await expect(page.getByText('这条出处已经收过')).toBeVisible()
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-eyebrow')
  ).toHaveText('这一处已经收过')
  await closeCollectedPanel(page)

  // 4) 词条页：一处原句、一处卷面，文字与出处逐字对得上
  await openEntry(page, 'harassment')
  const main = page.getByRole('region', { name: '词条内容' })
  await expect(main.getByText('已收集 1 条原句 · 卷面 1 处 · 来自 1 篇', { exact: false })).toBeVisible()
  const paperGroup = main.locator('.entry-paper-group')
  await expect(paperGroup).toHaveCount(1)
  await expect(paperGroup).toContainText('第 47 题 A 项')
  await expect(paperGroup.locator('.entry-sentence-text')).toHaveText(optionText)
  await expect(paperGroup.locator('.entry-surface')).toHaveText('harassment')

  // 5) 回到原文：独立单元视图、题目抽屉自动打开，并且只有实际命中范围高亮
  await paperGroup.getByRole('button', { name: '回到原文' }).click()
  await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'unit')
  await expect(page.locator('.reading-context')).toContainText('来自词条 harassment')
  await expect(page.locator('.reading-context')).toContainText('第 47 题 A 项')
  await expect(page.locator('.reading-questions-panel')).toBeVisible()
  const focused = page.locator(
    `[data-questions-scroll="true"] [data-paper-target="option:${readingUnitId}:q-2:A"] .paper-text-mark`
  )
  await expect(focused).toHaveText('harassment')
  await expect(page.locator('.paper-text-mark.is-selected')).toHaveCount(0)

  // 6) 重启后仍是同一个词条的两处出处，且回跳还落回同一选项
  await first.close()
  const second = await launch({ userDataDirectory })
  const restarted = second.page
  await openEntry(restarted, 'harassment')
  const restartedMain = restarted.getByRole('region', { name: '词条内容' })
  await expect(
    restartedMain.getByText('已收集 1 条原句 · 卷面 1 处', { exact: false })
  ).toBeVisible()
  await restartedMain.locator('.entry-paper-group').getByRole('button', { name: '回到原文' }).click()
  await expect(
    restarted.locator(
      `[data-questions-scroll="true"] [data-paper-target="option:${readingUnitId}:q-2:A"] .paper-text-mark`
    )
  ).toHaveText('harassment')
})

test('听力选项与词库项都能收；跨选项的拖选被拒且不新增记录', async ({ launch }) => {
  const { page } = await launch()
  await openPaper(page)

  const listeningSelector = '[data-paper-target="option:cet6-2026-06-s1-listening-a:q-1:B"]'
  await selectWithin(page, listeningSelector, 'make progress')
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-word')
  ).toHaveText('make progress')
  await closeCollectedPanel(page)

  const bankSelector = '[data-paper-target="word-bank:cet6-2026-06-s1-cloze:wb-L"]'
  await selectWithin(page, bankSelector, 'notwithstanding')
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-word')
  ).toHaveText('notwithstanding')
  await closeCollectedPanel(page)

  // 从 A 项拖到 B 项：不是一段连续文字，明确拒收
  await page.evaluate(() => {
    const first = document.querySelector<HTMLElement>(
      '[data-paper-target="option:cet6-2026-06-s1-listening-a:q-1:A"]'
    )
    const second = document.querySelector<HTMLElement>(
      '[data-paper-target="option:cet6-2026-06-s1-listening-a:q-1:B"]'
    )
    if (!first || !second) throw new Error('没有听力选项')
    const range = document.createRange()
    range.selectNodeContents(first)
    range.setEnd(second, 0)
    const selection = window.getSelection()
    if (!selection) throw new Error('没有选区')
    selection.removeAllRanges()
    selection.addRange(range)
    first.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await expect(
    page.getByText('一次只圈同一段文字里的词或短语，不能跨选项或跨空缺拼接。')
  ).toBeVisible()

  // 两个词条各有一处卷面出处，选项与词库项都保留完整原文
  await openEntry(page, 'notwithstanding')
  const main = page.getByRole('region', { name: '词条内容' })
  await expect(main.locator('.entry-paper-group')).toContainText('词库 L 项')
  await expect(main.locator('.entry-sentence-text')).toHaveText('notwithstanding')

  await openEntry(page, 'make progress')
  const listening = page.getByRole('region', { name: '词条内容' })
  await expect(listening.locator('.entry-paper-group')).toContainText('第 1 题 B 项')
  await expect(listening.locator('.entry-sentence-text')).toHaveText(
    'How to make progress in one’s career.'
  )
})

test('全局搜索命中卷面出处时直接回到那一处', async ({ launch }) => {
  const { page } = await launch()
  await openPaper(page)

  const optionSelector = `[data-paper-target="option:${readingUnitId}:q-2:A"]`
  await selectWithin(page, optionSelector, 'harassment')
  await closeCollectedPanel(page)

  // Ctrl+K 打开全局搜索，搜只在该选项里出现的短语
  await page.keyboard.press('Control+k')
  const input = page.getByRole('dialog', { name: '全局搜索' }).getByRole('searchbox')
  await input.fill('social media')
  const result = page
    .getByRole('region', { name: '词条' })
    .locator('.global-search-entry[data-match="paper-source"]')
  await expect(result).toHaveCount(1)
  await expect(result.locator('.global-search-hit-kind')).toHaveText('卷面出处')
  await result.click()

  await expect(page.locator('.paper-reading')).toHaveAttribute('data-paper-mode', 'unit')
  await expect(page.locator('.reading-questions-panel')).toBeVisible()
  await expect(
    page.locator(
      `[data-questions-scroll="true"] [data-paper-target="option:${readingUnitId}:q-2:A"] .paper-text-mark`
    )
  ).toHaveText('harassment')
})
