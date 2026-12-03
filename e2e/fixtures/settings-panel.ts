import { expect, type Locator, type Page } from '@playwright/test'
import {
  listBuiltinProviderSetups,
  type BuiltinProviderId
} from '../../src/shared/model-builtin'

/**
 * 设置页 #89 收口后的语义操作助手。
 *
 * 分区改成顶部滑动分段胶囊（tablist），模型服务分成「已配置卡片 + 按需拉起的
 * 3×3 官方图标添加区」。E2E 只按用户真实会点的那几处操作，不直接改 display、
 * 不加测试旁路；定位以可见名称与 aria 状态为准。
 */

/** 顶部分段胶囊（模型服务 / 阅读 / 外观 / 数据 / 关于）。 */
export function settingsTabs(page: Page): Locator {
  return page.getByRole('tablist', { name: '设置分区' })
}

/** 切到某个设置分区，并确认它已成为选中 tab。 */
export async function openSettingsSection(page: Page, label: string): Promise<void> {
  const tab = settingsTabs(page).getByRole('tab', { name: label, exact: true })
  if ((await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click()
  }
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/** 把「添加服务」区拉到展开态：空库默认展开，有服务时由「+ 添加模型服务」拉起。 */
export async function openProviderAdd(page: Page): Promise<Locator> {
  const curtain = page.locator('.provider-add .motion-curtain').first()
  if ((await curtain.getAttribute('data-open')) !== 'true') {
    await page.getByRole('button', { name: '添加模型服务' }).click()
  }
  await expect(curtain).toHaveAttribute('data-open', 'true')
  return page.locator('.provider-add-body')
}

const BUILTIN_PROVIDER_LABELS = listBuiltinProviderSetups().map((setup) => ({
  id: setup.id,
  displayName: setup.displayName
}))

/** 在 3×3 官方图标网格里选一家内置厂商，并确认内联表单已经切到它。 */
export async function pickBuiltinProvider(
  page: Page,
  id: BuiltinProviderId
): Promise<Locator> {
  const setup = BUILTIN_PROVIDER_LABELS.find((candidate) => candidate.id === id)
  if (setup === undefined) {
    throw new Error(`内置目录里没有 ${id}`)
  }
  await openProviderAdd(page)
  // 只在厂商网格里找：自定义入口的说明文字里也出现 Anthropic / Gemini 等名字。
  const grid = page.getByRole('group', { name: '内置提供商' })
  const tile = grid.getByRole('button', { name: setup.displayName })
  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'true')
  const form = page.locator('[data-add-mode="builtin"]')
  await expect(form).toBeVisible()
  return form
}

/** 切到「自定义 API 接口」并返回它的表单。 */
export async function openCustomProviderForm(page: Page): Promise<Locator> {
  const body = await openProviderAdd(page)
  const bar = body.getByRole('button', { name: '自定义 API 接口' })
  if ((await bar.getAttribute('aria-pressed')) !== 'true') {
    await bar.click()
  }
  await expect(bar).toHaveAttribute('aria-pressed', 'true')
  const form = page.locator('[data-custom-provider-form="true"]')
  await expect(form).toBeVisible()
  return form
}

/** 新增内置提供商表单里的「查看连接详情」。 */
export async function openAddConnectionDetails(page: Page): Promise<Locator> {
  await openProviderAdd(page)
  const details = page.locator('.add-connection-details')
  const toggle = details.locator('.add-connection-details-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click()
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  return details
}

/** 某张提供商卡片里的「连接详情」拉帘。 */
export async function openProviderDetails(card: Locator): Promise<Locator> {
  const details = card.locator('.profile-details')
  const toggle = details.locator('.profile-details-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click()
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  return details
}

/** 展开某张卡片的完整模型目录编辑器（低频动作收在 ··· 菜单里）。 */
export async function openManageModels(card: Locator): Promise<void> {
  const editor = card.locator('.model-editor')
  if ((await editor.count()) === 0) {
    await openMoreMenu(card)
    await card.getByRole('button', { name: '管理模型', exact: true }).click()
  }
  await expect(card.locator('.model-editor')).toBeVisible()
}

/** 打开某张卡片的凭据编辑（同样收在 ··· 菜单里）。 */
export async function openCredentialEditor(card: Locator): Promise<Locator> {
  const editor = card.locator('[data-credential-editor-for]')
  if ((await editor.count()) === 0) {
    await openMoreMenu(card)
    await card.getByRole('button', { name: '编辑凭据', exact: true }).click()
  }
  await expect(editor).toBeVisible()
  return editor
}

/** 打开卡片右上角的「···」菜单。 */
export async function openMoreMenu(card: Locator): Promise<void> {
  const button = card.getByRole('button', { name: /^更多/ })
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click()
  }
  await expect(button).toHaveAttribute('aria-expanded', 'true')
}

/** 更多菜单里的「编辑提供商」。 */
export async function openProviderEditor(card: Locator): Promise<void> {
  await openMoreMenu(card)
  await card.getByRole('button', { name: /^编辑提供商/ }).click()
}

/** 卡片上的「设为使用中」。 */
export async function setProviderActive(card: Locator): Promise<void> {
  await card.getByRole('button', { name: '设为使用中', exact: true }).click()
}

/** 更多菜单里的删除与确认。 */
export async function deleteProvider(card: Locator): Promise<void> {
  await openMoreMenu(card)
  await card.getByRole('button', { name: /^删除提供商/ }).click()
  await card.getByRole('button', { name: '确认删除' }).click()
}

/** 记录一次复制请求 ID 的调用；只替换系统边界 navigator.clipboard。 */
export async function stubClipboard(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = window as unknown as { __copiedText?: string | null }
    store.__copiedText = null
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          store.__copiedText = text
        }
      }
    })
  })
}

export async function copiedText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const store = window as unknown as { __copiedText?: string | null }
    return store.__copiedText ?? null
  })
}
