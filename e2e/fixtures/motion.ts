import type { Page } from '@playwright/test'

/**
 * 等某个元素（含子树）上正在跑的 CSS 过渡全部结束。
 *
 * 拉帘、抽屉、FLIP 滑块都是真实过渡：量尺寸、比位置或写滚动位置之前先等它们落地，
 * 否则会量到半路的宽度/高度，或者让滚动锚点跟着补偿。没有正在跑的过渡时立即返回。
 */
export async function settleTransitions(page: Page, selector: string): Promise<void> {
  await page
    .locator(selector)
    .first()
    .evaluate(async (element) => {
      const running = element.getAnimations({ subtree: true })
      await Promise.all(
        running.map((animation) => animation.finished.catch(() => undefined))
      )
    })
}
