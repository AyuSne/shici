import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures/app'

/**
 * 安全修订与旧出处重连：
 * - 主动校对修正正文后，已收原句按唯一对应对接回新位置，条数不变；
 * - 所选词被改掉时保留旧文、词形与范围，重启后仍能手动接回；
 * - 接回沿用原记录与收集时间，不多算一处。
 */

const paperId = 'cet6-2026-06-s1'

/** 在某个元素内部精确圈出一段文字，再补一次 mouseup，走页面真实的选区处理。 */
async function selectWithin(page: Page, selector: string, text: string): Promise<void> {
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

async function openLibraryPaper(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' })
    .click()
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  const sessionToggle = page.getByRole('button', { name: /2026年6月/ })
  if ((await sessionToggle.getAttribute('aria-expanded')) !== 'true') {
    await sessionToggle.click()
  }
  await page
    .locator('.library-set')
    .filter({ hasText: '六级 · 第1套' })
    .first()
    .getByRole('button', { name: '整卷', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: '六级 · 2026年6月 · 第1套', level: 2 })
  ).toBeVisible()
}

async function openEntry(page: Page, mainForm: string): Promise<void> {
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

async function startProofread(page: Page): Promise<void> {
  await openLibraryPaper(page)
  await page.getByRole('button', { name: '主动校对' }).click()
  const dialog = page.getByRole('dialog', { name: '主动校对整卷单元' })
  await expect(dialog).toBeVisible()
  await dialog
    .locator('.pdf-anomaly-card')
    .filter({ hasText: '仔细阅读 Passage One' })
    .getByRole('button', { name: '开始校对' })
    .click()
  await expect(page.getByRole('region', { name: '原页校对编辑区' })).toBeVisible()
}

async function closeProofread(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '主动校对整卷单元' })
  await dialog.getByRole('button', { name: '关闭校对' }).click()
  await expect(dialog).toBeHidden()
}

test('校对后唯一对应的原句接回新位置；所选词改变时保留待重新关联并可重启后接回', async ({
  launch,
  userDataDirectory
}) => {
  const first = await launch({ userDataDirectory })
  const page = first.page

  // 1) 打开随包整卷，在仔细阅读第一篇第 2 段收下 harassment
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' })
    .click()
  const sessionToggle = page.getByRole('button', { name: /2026年6月/ })
  if ((await sessionToggle.getAttribute('aria-expanded')) !== 'true') {
    await sessionToggle.click()
  }
  await page
    .locator('.library-set')
    .filter({ hasText: '六级 · 第1套' })
    .first()
    .getByRole('button', { name: '整卷', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: '六级 · 2026年6月 · 第1套', level: 2 })
  ).toBeVisible()
  await page.locator(`[data-paper-open="${paperId}"]`).click()
  const bodySelector = `[data-paper-unit="${paperId}-c1"] [data-paragraph-id="2"]`
  await selectWithin(page, bodySelector, 'harassment')
  await expect(
    page.getByRole('complementary', { name: '选词结果' }).locator('.reading-panel-word')
  ).toHaveText('harassment')
  await page
    .getByRole('complementary', { name: '选词结果' })
    .getByRole('button', { name: '关闭' })
    .click()

  // 2) 主动校对：在段首加一个词，让原句整体后移，但所选词仍在
  await startProofread(page)
  const editor = page.getByRole('region', { name: '原页校对编辑区' })
  const paragraph = editor.getByLabel('第 2 段正文')
  const originalText = await paragraph.inputValue()
  expect(originalText).toContain('harassment')
  await paragraph.fill(`Recently ${originalText}`)
  await editor.getByRole('button', { name: '预览差异与影响' }).click()
  const impact = editor.getByLabel('校对差异与影响预览')
  await expect(impact).toContainText('自动接回新位置')
  await expect(editor.getByLabel('受影响的已有记录')).toContainText('harassment')
  await expect(impact).toContainText('校验通过，可保存')
  await editor.getByRole('button', { name: '确认保存' }).click()
  await expect(page.locator('.toast')).toContainText('自动重新关联 1 处')
  await closeProofread(page)

  // 3) 词条仍是一条原句，正文已经换成校对后的新句子
  await openEntry(page, 'harassment')
  const entryMain = page.getByRole('region', { name: '词条内容' })
  await expect(entryMain).toContainText('已收集 1 条原句')
  await expect(entryMain.locator('.entry-sentence-text').first()).toContainText('harassment')

  // 4) 再次主动校对，把所选词本身改掉：旧出处转为待重新关联
  await startProofread(page)
  const editAgain = page.getByRole('region', { name: '原页校对编辑区' })
  const paragraphAgain = editAgain.getByLabel('第 2 段正文')
  await paragraphAgain.fill((await paragraphAgain.inputValue()).replace('harassment', 'discrimination'))
  await editAgain.getByRole('button', { name: '预览差异与影响' }).click()
  await expect(
    editAgain.getByLabel('受影响的已有记录')
  ).toContainText('保留待重新关联')
  await editAgain.getByRole('button', { name: '确认保存' }).click()
  await expect(page.locator('.toast')).toContainText('1 处保留待重新关联')
  await closeProofread(page)

  // 5) 待重新关联带着旧文与旧词形出现在词条页
  await openEntry(page, 'harassment')
  const pendingSection = page.getByRole('region', { name: '待重新关联的旧出处' })
  await expect(pendingSection).toBeVisible()
  await expect(pendingSection).toContainText('harassment')
  await expect(pendingSection).toContainText('所选词已改变')

  // 6) 重启后仍保留，再手动接回；接回后仍是一条原句
  await first.close()
  const second = await launch({ userDataDirectory })
  await openEntry(second.page, 'harassment')
  const pendingAfterRestart = second.page.getByRole('region', { name: '待重新关联的旧出处' })
  await expect(pendingAfterRestart).toBeVisible()
  await pendingAfterRestart.getByRole('button', { name: /接回此处/ }).first().click()
  await expect(second.page.getByText('已接回原处')).toBeVisible()
  await expect(
    second.page.getByRole('region', { name: '词条内容' })
  ).toContainText('已收集 1 条原句')
  await expect(
    second.page.getByRole('region', { name: '待重新关联的旧出处' })
  ).toHaveCount(0)
  await second.close()
})
