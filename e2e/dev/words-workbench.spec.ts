import type { Page } from '@playwright/test'
import { startSseStub } from '../../src/testing/sse-stub'
import { openDatabase } from '../../src/main/db/database'
import { expect, test } from '../fixtures/app'
import { databasePath } from '../fixtures/database'
import { seedWords } from '../fixtures/paper-words'

/**
 * 08 · 本卷与本篇集中整理。
 *
 * 从整卷进入默认「本卷」，从单篇进入默认「本篇」，本篇包含所属题目；
 * 两个范围读同一份收集，切换范围不清草稿；每处可就地展开本卷其他语境；
 * 词条数与处数分开算；从选项发起轻问时材料可见可移除，只在明确发送后调用模型；
 * 查看与切换从不写「已读完」。
 */

const PAPER_ID = 'cet6-2026-06-s1'
const READING_UNIT_ID = 'cet6-2026-06-s1-c1'
const LONG_MATCH_ID = 'cet6-2026-06-s1-b'
const CLOZE_ID = 'cet6-2026-06-s1-cloze'
const TITLE = '六级 · 2026年6月 · 第1套'
const ARTICLE_TITLE = '2026年6月 · 第1套 · 仔细阅读 Passage One'
const OPTION_TEXT =
  'The more frequently they interact on social media, the more they experience harassment.'

type CompletedAt = string | null

function readCompletion(userDataDirectory: string, articleId: string): CompletedAt {
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    const row = database
      .prepare('SELECT completed_at FROM article WHERE id = ?')
      .get(articleId) as { completed_at: string | null } | undefined
    return row?.completed_at ?? null
  } finally {
    database.close()
  }
}

function countRows(userDataDirectory: string, sql: string, ...params: string[]): number {
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    return (database.prepare(sql).get(...params) as { count: number }).count
  } finally {
    database.close()
  }
}

async function openPaper(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '文章库' })
    .click()
  await expect(page.getByRole('heading', { name: '文章库', level: 1 })).toBeVisible()
  await page.locator(`[data-paper-open="${PAPER_ID}"]`).click()
  await expect(page.getByRole('heading', { name: TITLE, level: 1 })).toBeVisible()
}

async function openPaperWords(page: Page): Promise<void> {
  await openPaper(page)
  await page.getByRole('button', { name: '本卷选词' }).click()
  await expect(page.locator('[data-words-workbench="true"]')).toBeVisible()
  await expect(page.locator('[data-words-workbench="true"]')).toHaveAttribute(
    'data-words-scope',
    'paper'
  )
}

function cardOf(page: Page, unitId: string, mainForm: string) {
  return page
    .locator(`[data-unit-id="${unitId}"] .article-words-entry`)
    .filter({ hasText: mainForm })
    .first()
}

test('从整卷进入默认本卷：按章节与卷面顺序、分开计数、就地对照其他语境，切到本篇再回来草稿还在', async ({
  launch,
  userDataDirectory
}) => {
  seedWords(userDataDirectory, {
    articleWords: [
      { articleId: LONG_MATCH_ID, needle: 'people', at: '2026-11-18T08:00:00.000Z' },
      { articleId: READING_UNIT_ID, needle: 'harassment', at: '2026-11-18T08:05:00.000Z' },
      { articleId: READING_UNIT_ID, needle: 'people', at: '2026-11-18T08:10:00.000Z' }
    ],
    paperWords: [
      {
        paperId: PAPER_ID,
        unitId: READING_UNIT_ID,
        target: {
          kind: 'option',
          questionId: `${READING_UNIT_ID}:q-2`,
          optionId: `${READING_UNIT_ID}:q-2:A`
        },
        needle: 'harassment',
        at: '2026-11-18T08:15:00.000Z'
      },
      {
        paperId: PAPER_ID,
        unitId: CLOZE_ID,
        target: { kind: 'word-bank', wordBankItemId: `${CLOZE_ID}:wb-L` },
        needle: 'notwithstanding',
        at: '2026-11-18T08:20:00.000Z'
      }
    ]
  })
  const first = await launch()
  const page = first.page
  await openPaperWords(page)

  // 地址记住卷：刷新或重启后仍从本卷开始整理。
  expect(await page.evaluate(() => window.location.hash)).toContain(
    `#/reading/paper/${PAPER_ID}/words`
  )
  await expect(page.getByRole('heading', { name: TITLE, level: 1 })).toBeVisible()
  await expect(page.locator('.article-words-summary')).toHaveText('3 个词条 · 5 处')

  // 按章节与卷面顺序：选词填空 → 长篇匹配 → 仔细阅读。没有收词的单元不出现。
  const groupIds = await page
    .locator('.article-words-paragraph')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.groupId))
  expect(groupIds).toEqual([CLOZE_ID, LONG_MATCH_ID, READING_UNIT_ID])

  // 同一个词条的两处分别展示：正文原句在选项之前，出处行逐条说清。
  const harassment = cardOf(page, READING_UNIT_ID, 'harassment')
  await expect(harassment.locator('.article-words-occurrence')).toHaveCount(2)
  await expect(harassment.locator('.article-words-occurrence').nth(0)).toHaveAttribute(
    'data-occurrence-kind',
    'sentence'
  )
  await expect(harassment.locator('.article-words-occurrence').nth(1)).toHaveAttribute(
    'data-occurrence-kind',
    'paper'
  )
  await expect(harassment.locator('.article-words-source').nth(1)).toHaveText('第 47 题 A 项')
  await expect(harassment.locator('.article-words-sentence').nth(1)).toHaveText(OPTION_TEXT)
  // 同一个词条本卷共收几处，在卡头一眼能看见。
  await expect(harassment.locator('.article-words-total')).toHaveText('本卷共 2 处')

  // 同一个词条在另一章收过：就地展开、收起，被点的那张卡停在原位。
  const people = cardOf(page, LONG_MATCH_ID, 'people')
  await people.scrollIntoViewIfNeeded()
  const before = await people.evaluate((node) => node.getBoundingClientRect().top)
  await people.getByRole('button', { name: '本卷另有 1 处' }).click()
  const other = people.locator('.article-words-other')
  await expect(other).toHaveCount(1)
  await expect(other.locator('.article-words-other-source')).toContainText('仔细阅读')
  await expect
    .poll(() => people.evaluate((node) => node.getBoundingClientRect().top))
    .toBeLessThanOrEqual(before + 2)
  await expect
    .poll(() => people.evaluate((node) => node.getBoundingClientRect().top))
    .toBeGreaterThanOrEqual(before - 2)
  await people.getByRole('button', { name: '收起其他语境' }).click()
  await expect(other).toHaveCount(0)

  // 在 harassment 卡上写草稿：本篇与本卷共用同一份草稿，切范围回来还在。
  await harassment.getByRole('button', { name: '写学习内容' }).click()
  const draft = harassment.getByRole('textbox', { name: '为 harassment 写学习内容' })
  await draft.fill('harassment 是骚扰；这里是社交媒体上的骚扰。')
  await expect(draft).toBeFocused()
  // 记住光标选区与列表位置，切范围回来都要还在。
  await draft.evaluate((element) => {
    const node = element as HTMLTextAreaElement
    node.focus()
    node.setSelectionRange(2, 6)
    node.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
  })
  await expect
    .poll(() =>
      draft.evaluate((element) => {
        const node = element as HTMLTextAreaElement
        return `${node.selectionStart}:${node.selectionEnd}`
      })
    )
    .toBe('2:6')
  // 先失焦再记列表位置：焦点带来的自动滚动不能冒充「切换前的位置」。
  await draft.evaluate((element) => (element as HTMLTextAreaElement).blur())
  await page.waitForTimeout(50)
  const scroll = page.locator('.reading-scroll')
  await scroll.evaluate((element) => {
    element.scrollTop = Math.min(180, element.scrollHeight - element.clientHeight)
  })

  await page.getByRole('button', { name: '本篇选词' }).click()
  await expect(page.locator('[data-words-workbench="true"]')).toHaveAttribute(
    'data-words-scope',
    'article'
  )
  expect(await page.evaluate(() => window.location.hash)).toContain('scope=article')
  await expect(page.getByRole('heading', { name: ARTICLE_TITLE, level: 1 })).toBeVisible()
  // 本篇包含所属题目：正文 people / harassment 与第 47 题 A 项都算进来。
  await expect(page.locator('.article-words-summary')).toHaveText('2 个词条 · 3 处')
  await expect(page.locator('[data-group-kind="questions"]')).toHaveCount(1)
  await expect(page.locator('[data-group-kind="questions"]')).toContainText('本篇题目')
  const articleDraft = page
    .getByRole('textbox', { name: '为 harassment 写学习内容' })
    .first()
  await expect(articleDraft).toHaveValue('harassment 是骚扰；这里是社交媒体上的骚扰。')
  await expect(articleDraft).toBeFocused()
  await expect
    .poll(() =>
      articleDraft.evaluate((element) => {
        const node = element as HTMLTextAreaElement
        return `${node.selectionStart}:${node.selectionEnd}`
      })
    )
    .toBe('2:6')

  await page.getByRole('button', { name: '本卷选词' }).click()
  await expect(page.locator('[data-words-workbench="true"]')).toHaveAttribute(
    'data-words-scope',
    'paper'
  )
  await expect(
    page.getByRole('textbox', { name: '为 harassment 写学习内容' }).first()
  ).toHaveValue('harassment 是骚扰；这里是社交媒体上的骚扰。')
  // 列表位置按范围各记各的：切回本卷仍停在正文深处，而不是回到开头。
  await expect
    .poll(() => scroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(100)

  // 只显式保存才写学习内容：两处都变成已整理。
  await page.getByRole('button', { name: '保存学习内容' }).click()
  await expect(page.getByRole('status').filter({ hasText: '学习内容已保存' })).toBeVisible()
  await expect(
    cardOf(page, READING_UNIT_ID, 'harassment')
      .locator('.article-words-organized')
      .nth(0)
  ).toHaveAttribute('data-organized', 'true')
  await expect(
    cardOf(page, READING_UNIT_ID, 'harassment')
      .locator('.article-words-organized')
      .nth(1)
  ).toHaveAttribute('data-organized', 'true')

  // 刷新：草稿已随显式保存清空，学习内容仍在。
  await page.reload()
  await expect(page.locator('[data-words-workbench="true"]')).toBeVisible()
  await expect(
    cardOf(page, READING_UNIT_ID, 'harassment').locator('.article-words-entry-status')
  ).toHaveText('有学习内容')
  await expect(
    page.getByRole('textbox', { name: '为 harassment 写学习内容' })
  ).toHaveCount(0)

  // 查看、切换与保存学习内容都不写「已读完」、不记单篇最近打开。
  await first.close()
  expect(readCompletion(userDataDirectory, READING_UNIT_ID)).toBeNull()
  expect(
    countRows(userDataDirectory, 'SELECT COUNT(*) AS count FROM article_reading_setting')
  ).toBe(0)
  expect(countRows(userDataDirectory, 'SELECT COUNT(*) AS count FROM learning_note')).toBe(1)
  expect(
    countRows(
      userDataDirectory,
      'SELECT COUNT(*) AS count FROM article WHERE last_opened_at IS NOT NULL'
    )
  ).toBe(0)
})

test('从选项发起轻问：材料身份可见可移除，只在明确发送后调用模型；钉住后重启仍能回看', async ({
  launch,
  userDataDirectory
}) => {
  seedWords(userDataDirectory, {
    articleWords: [
      { articleId: READING_UNIT_ID, needle: 'harassment', at: '2026-11-18T08:00:00.000Z' }
    ],
    paperWords: [
      {
        paperId: PAPER_ID,
        unitId: READING_UNIT_ID,
        target: {
          kind: 'option',
          questionId: `${READING_UNIT_ID}:q-2`,
          optionId: `${READING_UNIT_ID}:q-2:A`
        },
        needle: 'harassment',
        at: '2026-11-18T08:05:00.000Z'
      }
    ]
  })
  const stub = await startSseStub({
    kind: 'stream',
    text: ['这里的 harassment 指不受欢迎的骚扰；unwanted attention 是它的近义说法。']
  })
  const environment = {
    DEEPSEEK_BASE_URL: stub.baseUrl,
    DEEPSEEK_API_KEY: 'e2e-test-key',
    DEEPSEEK_MODEL: 'deepseek-flash'
  }
  try {
    const first = await launch({ env: environment })
    const page = first.page
    await openPaperWords(page)

    // 切到本篇：harassment 的两处分别是正文原句与第 47 题 A 项。
    await page.getByRole('button', { name: '本篇选词' }).click()
    await expect(page.locator('[data-words-scope="article"]')).toBeVisible()
    const questions = page.locator('[data-group-kind="questions"]')
    await expect(questions).toHaveCount(1)
    const optionCard = questions.locator('.article-words-entry').filter({ hasText: 'harassment' })
    await optionCard
      .locator('.article-words-occurrence[data-occurrence-kind="paper"]')
      .getByRole('button', { name: '问模型' })
      .click()

    const ask = page.locator('[data-ask-panel]')
    await expect(ask).toBeVisible()
    const materials = ask.locator('.reading-drawer-material')
    await expect(materials).toHaveCount(2)
    await expect(materials.nth(0)).toContainText('词')
    await expect(materials.nth(0)).toContainText('harassment')
    await expect(materials.nth(1)).toContainText('摘录')
    await expect(materials.nth(1)).toContainText('第 47 题 A 项')
    // 打开轻问本身不发请求：只在明确发送后才调用模型。
    expect(stub.requests).toHaveLength(0)

    // 材料可逐项移除：移除的词不再交给模型，留下的这一处仍有完整身份。
    await ask.getByRole('button', { name: '移除材料：harassment' }).click()
    await expect(materials).toHaveCount(1)
    await expect(materials.nth(0)).toContainText('第 47 题 A 项')

    await ask.getByRole('textbox', { name: '轻问输入' }).fill('这里的 harassment 是什么用法？')
    await ask.getByRole('button', { name: '发送' }).click()
    await expect(ask.locator('.assistant-text')).toContainText('不受欢迎的骚扰')
    expect(stub.requests).toHaveLength(1)
    const prompt = String(
      ((stub.requests[0]?.body.messages ?? []) as { role: string; content: string }[])[0]
        ?.content ?? ''
    )
    // 材料实际身份与范围：只带这一处选项与词条本身，不带整卷，也不把选项当作者观点。
    expect(prompt).toContain('[摘录]')
    expect(prompt).toContain(OPTION_TEXT)
    expect(prompt).toContain('第 47 题 A 项')
    expect(prompt).not.toContain('[词] harassment')
    expect(prompt).not.toContain('[原句]')

    // 从回答里选一段钉到默认词条；出处保留，重启后还能回看原对话。
    await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('.reading-drawer-answer .assistant-text')
      if (!root) throw new Error('没有回答')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const nodes: { node: Text; start: number }[] = []
      let full = ''
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        nodes.push({ node, start: full.length })
        full += node.textContent ?? ''
      }
      const target = 'unwanted attention'
      const start = full.indexOf(target)
      if (start < 0) throw new Error('回答里没有要钉住的那段')
      const locate = (offset: number): [Text, number] => {
        for (const entry of nodes) {
          const length = entry.node.textContent?.length ?? 0
          if (offset >= entry.start && offset <= entry.start + length) {
            return [entry.node, offset - entry.start]
          }
        }
        throw new Error('没有文字节点')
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
      document
        .querySelector('.reading-drawer-body')
        ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    const capsule = page.locator('.selection-capsule')
    await expect(capsule).toBeVisible()
    await capsule.getByRole('button', { name: '钉住' }).click()
    const dialog = page.getByRole('dialog', { name: '钉到哪儿' })
    await expect(dialog.getByRole('button', { name: /词条 · harassment/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await dialog.getByRole('button', { name: '钉住', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: '已钉到词条 harassment' })
    ).toBeVisible()

    await first.close()

    const second = await launch({ userDataDirectory, env: environment })
    const restarted = second.page
    await restarted
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '对话' })
      .click()
    await expect(restarted.getByRole('textbox', { name: '输入问题' })).toBeVisible()
    await restarted
      .locator('.thread-list-item')
      .filter({ hasText: 'harassment' })
      .first()
      .locator('.thread-row')
      .click()
    await expect(restarted.locator('.assistant-text')).toContainText('不受欢迎的骚扰')
    await restarted.getByRole('button', { name: /^钉板 / }).click()
    const pinCard = restarted.locator('.pin-card').first()
    await expect(pinCard).toContainText('unwanted attention')
    await expect(pinCard).toContainText('第 1 轮')
    await second.close()

    // 钉住也进了词条的学习内容，出处还能回到原对话。
    const third = await launch({ userDataDirectory, env: environment })
    const entries = third.page
    await entries
      .getByRole('navigation', { name: '全局导航' })
      .getByRole('button', { name: '词条' })
      .click()
    await expect(entries.getByRole('heading', { name: '词条', level: 1 })).toBeVisible()
    await entries.locator('.entries-row').filter({ hasText: 'harassment' }).first().click()
    await entries.getByRole('button', { name: /^词典与学习内容/ }).click()
    const rail = entries.locator('.entries-rail-open')
    await expect(rail.locator('.entry-note-body')).toContainText('unwanted attention')
    await rail.getByRole('button', { name: /看原对话/ }).first().click()
    await expect(entries.getByRole('heading', { name: 'harassment', level: 1 })).toBeVisible()
    await expect(entries.locator('.assistant-text')).toContainText('不受欢迎的骚扰')
  } finally {
    await stub.close()
  }
})

test('保存失败时保留草稿并说清原因，不写学习内容', async ({ launch, userDataDirectory }) => {
  seedWords(userDataDirectory, {
    articleWords: [
      { articleId: READING_UNIT_ID, needle: 'harassment', at: '2026-11-18T08:00:00.000Z' }
    ]
  })
  const { page } = await launch()
  await openPaperWords(page)
  await page.getByRole('button', { name: '本篇选词' }).click()

  const card = cardOf(page, READING_UNIT_ID, 'harassment')
  await card.getByRole('button', { name: '写学习内容' }).click()
  const draft = card.getByRole('textbox', { name: '为 harassment 写学习内容' })
  await draft.fill('这条草稿要留下。')

  // 模拟词条在保存前被删掉：命令被拒绝，界面不假成功、也不清草稿。
  const database = openDatabase(databasePath(userDataDirectory))
  try {
    database.prepare("DELETE FROM word_entry WHERE main_form = 'harassment'").run()
  } finally {
    database.close()
  }
  await page.getByRole('button', { name: '保存学习内容' }).click()
  await expect(card.locator('.article-words-draft-error')).toHaveText('这个词条已经不在了。')
  await expect(draft).toHaveValue('这条草稿要留下。')
  expect(countRows(userDataDirectory, 'SELECT COUNT(*) AS count FROM learning_note')).toBe(0)
})
