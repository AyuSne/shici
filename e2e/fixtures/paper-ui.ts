import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

/** 阅读 / 文章库验收共用的页面操作，避免两份 E2E 各抄一套。 */

export function nav(page: Page, label: string) {
  return page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: label, exact: true })
}

export async function openLibrary(page: Page): Promise<void> {
  await nav(page, '文章库').click()
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
}

/** 展开指定场次与套次，返回这一套的容器。 */
export async function openPaperSet(
  page: Page,
  sessionText = '2026年6月',
  setText = '六级 · 第1套'
) {
  await openLibrary(page)
  const session = page.locator('.library-session').filter({ hasText: sessionText }).first()
  const sessionToggle = session.locator('.library-session-head button')
  if ((await sessionToggle.getAttribute('aria-expanded')) !== 'true') {
    await sessionToggle.click()
  }
  const set = session.locator('.library-set').filter({ hasText: setText }).first()
  const setToggle = set.locator('.library-set-head button.library-group-toggle')
  if ((await setToggle.getAttribute('aria-expanded')) !== 'true') {
    await setToggle.click()
  }
  await expect(set.locator('.library-row').first()).toBeVisible()
  return set
}

/** 在某个元素内部精确圈出一段文字，再补一次 mouseup，走页面真实的选区处理。 */
export async function selectWithin(page: Page, selector: string, text: string): Promise<void> {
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
