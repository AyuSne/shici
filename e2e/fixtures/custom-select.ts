import { expect, type Locator, type Page } from '@playwright/test'

/**
 * 驱动词条页统一的自绘下拉（combobox + listbox + option）。
 * 原生 `<select>` 已被替换，`selectOption` 不再适用：这里走真实点击路径。
 * 选项名按完整名字匹配，避免「有学习内容」误配到「没有学习内容」。
 */
export async function chooseCustomSelect(
  scope: Page | Locator,
  label: string,
  optionLabel: string
): Promise<void> {
  const trigger = scope.getByRole('combobox', { name: label, exact: true })
  await expect(trigger).toBeVisible()
  await trigger.click()
  const listbox = scope.getByRole('listbox', { name: label, exact: true })
  await expect(listbox).toBeVisible()
  await listbox.getByRole('option', { name: optionLabel, exact: true }).click()
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toContainText(optionLabel)
}

/** 用键盘在自绘下拉里选一条：ArrowDown 到目标项再 Enter。 */
export async function chooseCustomSelectByKeyboard(
  scope: Page | Locator,
  label: string,
  steps: number
): Promise<void> {
  const trigger = scope.getByRole('combobox', { name: label, exact: true })
  await expect(trigger).toBeVisible()
  await trigger.focus()
  await trigger.press('Enter')
  await expect(scope.getByRole('listbox', { name: label, exact: true })).toBeVisible()
  for (let index = 0; index < steps; index += 1) {
    await trigger.press('ArrowDown')
  }
  await trigger.press('Enter')
  await expect(scope.getByRole('listbox', { name: label, exact: true })).toHaveCount(0)
}
