import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  startModelListStub,
  type ModelListStub,
  type ModelListScript
} from '../../src/testing/model-list-stub'
import { startSseStub, type SseStub, type StubScript } from '../../src/testing/sse-stub'
import { expect, test } from '../fixtures/app'
import { databasePath, seedBuiltinProvider } from '../fixtures/database'
import {
  openCustomProviderForm,
  openMoreMenu,
  openProviderEditor,
  pickBuiltinProvider
} from '../fixtures/settings-panel'

/**
 * #91 隔离模型服务凭据。
 *
 * 全部使用虚构密钥与本机模拟服务；独立资料库，不读写真实 .env，不联网。
 * 覆盖：切换目标清空 / 不恢复 / 不提交旧密钥；协议 / 地址 / 来源变化使旧候选
 * 与旧反馈失效；已存密钥带到新目的地前必须确认；迟到的模型获取与测试连接
 * 不覆盖后发起的目标。
 */

const modelStubs: ModelListStub[] = []
const sseStubs: SseStub[] = []
const servers: Array<() => Promise<void>> = []

test.afterEach(async () => {
  await Promise.all(modelStubs.splice(0).map((stub) => stub.close()))
  await Promise.all(sseStubs.splice(0).map((stub) => stub.close()))
  await Promise.all(servers.splice(0).map((close) => close()))
})

async function createModelStub(script: ModelListScript): Promise<ModelListStub> {
  const stub = await startModelListStub(script)
  modelStubs.push(stub)
  return stub
}

async function createSseStub(script: StubScript): Promise<SseStub> {
  const stub = await startSseStub(script)
  sseStubs.push(stub)
  return stub
}

async function openSettings(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '设置' })
    .click()
  await expect(page.getByRole('heading', { name: '设置', level: 1 })).toBeVisible()
}

async function openChat(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '全局导航' })
    .getByRole('button', { name: '对话' })
    .click()
  await expect(page.getByRole('textbox', { name: '输入问题' })).toBeVisible()
}

async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: '输入问题' }).fill(text)
  await page.getByRole('button', { name: '发送' }).click()
}

/** 挡住开发态 .env 的真实密钥；测试密钥全是合成值。 */
const noEnvironmentConfig = { DEEPSEEK_API_KEY: '' }

function openAiModels(ids: readonly string[]): string {
  return JSON.stringify({ data: ids.map((id) => ({ id, object: 'model' })) })
}

function readProviderRow(
  userDataDirectory: string,
  providerKey: string
): {
  base_url: string | null
  auth_mode: string
  env_var: string | null
  secret_ciphertext: string | null
  verification: string
  updated_at: string
} | undefined {
  const database = new Database(databasePath(userDataDirectory))
  try {
    return database
      .prepare(
        `SELECT base_url, auth_mode, env_var, secret_ciphertext, verification, updated_at
           FROM model_provider WHERE provider_key = ?`
      )
      .get(providerKey) as
      | {
          base_url: string | null
          auth_mode: string
          env_var: string | null
          secret_ciphertext: string | null
          verification: string
          updated_at: string
        }
      | undefined
  } finally {
    database.close()
  }
}

function readModelIds(userDataDirectory: string, providerKey: string): string[] {
  const database = new Database(databasePath(userDataDirectory))
  try {
    return (
      database
        .prepare(
          `SELECT m.model_id FROM model_provider_model m
             JOIN model_provider p ON p.id = m.provider_id
            WHERE p.provider_key = ?
            ORDER BY m.sort, m.rowid`
        )
        .all(providerKey) as Array<{ model_id: string }>
    ).map((row) => row.model_id)
  } finally {
    database.close()
  }
}

/** 把某套 provider 指到本机模型列表 stub（只改测试库，不经过界面）。 */
function pointProviderAt(
  userDataDirectory: string,
  providerKey: string,
  baseUrl: string
): void {
  const database = new Database(databasePath(userDataDirectory))
  try {
    database
      .prepare('UPDATE model_provider SET base_url = ? WHERE provider_key = ?')
      .run(baseUrl, providerKey)
  } finally {
    database.close()
  }
}

async function selectProtocol(form: ReturnType<Page['locator']>, option: string): Promise<void> {
  await form.getByRole('combobox', { name: '协议', exact: true }).click()
  const list = form.getByRole('listbox', { name: '协议', exact: true })
  await list.getByRole('option', { name: option, exact: true }).click()
}

/** 延迟 status 的本机服务：用于让先发起的测试连接更晚返回。 */
async function startDelayedFailure(status: number, delayMs: number): Promise<{
  baseUrl: string
  requests: Array<{ authorization: string | undefined }>
}> {
  const requests: Array<{ authorization: string | undefined }> = []
  const server = createServer((request, response) => {
    requests.push({ authorization: request.headers.authorization })
    request.resume()
    const timer = setTimeout(() => {
      if (response.destroyed || response.writableEnded) return
      response.writeHead(status, {
        'content-type': 'application/json',
        'x-request-id': 'req-e2e-slow-401'
      })
      response.end(JSON.stringify({ error: { message: 'delayed synthetic failure' } }))
    }, delayMs)
    response.on('close', () => clearTimeout(timer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  servers.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests }
}

test.describe('新增服务的凭据只属于眼前目标', () => {
  test('DeepSeek → Kimi → DeepSeek：切走即清空、切回不恢复、保存不提交旧密钥', async ({
    launch,
    userDataDirectory
  }) => {
    const stub = await createSseStub({ kind: 'stream', text: ['新密钥生效。'] })
    const handle = await launch({ env: noEnvironmentConfig })
    const { page } = handle
    await openSettings(page)

    const form = await pickBuiltinProvider(page, 'deepseek')
    // 先制造一条旧校验反馈：切换目标后它必须消失。
    await form.getByRole('button', { name: '保存提供商' }).click()
    await expect(form.locator('.field-error')).toContainText('先填 API 密钥')
    await form.getByLabel('API 密钥').fill('sk-e2e-switch-deepseek-old-0001')

    await pickBuiltinProvider(page, 'kimi')
    await expect(form).toContainText('Kimi')
    await expect(form.getByLabel('API 密钥')).toHaveValue('')
    await expect(form.locator('[data-credential-switch-hint="true"]')).toHaveText(
      '已切换到 Kimi，请填写它的 API 密钥。'
    )
    await expect(form.locator('.field-error')).toHaveCount(0)

    await form.getByLabel('API 密钥').fill('sk-e2e-switch-kimi-0002')
    await pickBuiltinProvider(page, 'deepseek')
    await expect(form.getByLabel('API 密钥')).toHaveValue('')
    await expect(form.locator('[data-credential-switch-hint="true"]')).toHaveText(
      '已切换到 DeepSeek，请填写它的 API 密钥。'
    )

    // 切到自定义入口再切回同一家内置服务：旧目标尚未保存的密钥也不恢复。
    await openCustomProviderForm(page)
    await pickBuiltinProvider(page, 'deepseek')
    await expect(form.getByLabel('API 密钥')).toHaveValue('')

    // 同一目标里改密钥来源：清掉未保存密钥，切回本机也不能带回。
    await form.getByLabel('API 密钥').fill('sk-e2e-switch-temporary-0004')
    await form.getByRole('radio', { name: '使用环境变量' }).check()
    await expect(form.getByLabel('API 密钥')).toHaveCount(0)
    await expect(form.locator('[data-credential-switch-hint="true"]')).toContainText(
      '环境变量名'
    )
    await form.getByRole('radio', { name: '保存在本机' }).check()
    await expect(form.getByLabel('API 密钥')).toHaveValue('')

    await form.getByLabel('API 密钥').fill('sk-e2e-switch-deepseek-new-0003')
    await form.getByRole('button', { name: '保存提供商' }).click()
    await expect(page.getByRole('status')).toContainText('已保存')

    // 保存本身不联网；只落最后一次输入的新密钥的密文，不落前两个目标的明文。
    expect(stub.requests).toHaveLength(0)
    const row = readProviderRow(userDataDirectory, 'deepseek')
    expect(row?.secret_ciphertext).toMatch(/^dpapi:v1:/)
    expect(row?.secret_ciphertext).not.toContain('sk-e2e-switch')
    expect(readProviderRow(userDataDirectory, 'kimi')).toBeUndefined()

    pointProviderAt(userDataDirectory, 'deepseek', stub.baseUrl)
    await openChat(page)
    await sendMessage(page, '用新密钥发问')
    await expect(page.getByText('新密钥生效。').first()).toBeVisible()
    await expect.poll(() => stub.requests.length).toBe(1)
    expect(stub.requests[0]?.headers.authorization).toBe(
      'Bearer sk-e2e-switch-deepseek-new-0003'
    )
  })

  test('切换已有凭据的密钥来源清空未保存的新密钥，切回后保存不会把它写进去', async ({
    launch,
    userDataDirectory
  }) => {
    const handle = await launch({ env: noEnvironmentConfig })
    const { page } = handle
    await openSettings(page)

    const form = await pickBuiltinProvider(page, 'deepseek')
    await form.getByLabel('API 密钥').fill('sk-e2e-credential-original-0001')
    await form.getByRole('button', { name: '保存提供商' }).click()
    await expect(page.getByRole('status')).toContainText('已保存')

    const card = page.locator('[data-provider-key="deepseek"]')
    await openMoreMenu(card)
    await card.getByRole('button', { name: '编辑凭据', exact: true }).click()
    const editor = card.locator('[data-credential-editor-for="deepseek"]')
    await expect(editor).toBeVisible()
    await editor.getByLabel('API 密钥').fill('sk-e2e-credential-replacement-0002')

    await editor.getByRole('radio', { name: '使用环境变量' }).check()
    await expect(editor.getByLabel('API 密钥')).toHaveCount(0)
    // 上一轮的校验错误也会随草稿变化失效，不留在新来源上。
    await editor.getByLabel('环境变量名').fill('not a valid name')
    await editor.getByRole('button', { name: '保存凭据' }).click()
    await editor
      .locator('.profile-confirm')
      .getByRole('button', { name: '确认清除并切换' })
      .click()
    await expect(editor.locator('.field-error')).toContainText('环境变量名')
    await editor.getByRole('radio', { name: '保存在本机' }).check()
    await expect(editor.locator('.field-error')).toHaveCount(0)
    await expect(editor.getByLabel('API 密钥')).toHaveValue('')
    // 把刚才故意填的非法的环境变量名清掉，再验证本机来源保留原密钥。
    await editor.getByLabel('环境变量名').fill('')

    // 留空保存 = 保持原密文；刚才被清掉的替换密钥没有被提交。
    const before = readProviderRow(userDataDirectory, 'deepseek')
    await editor.getByRole('button', { name: '保存凭据' }).click()
    await expect(page.getByRole('status')).toContainText('已更新本机密钥')
    const after = readProviderRow(userDataDirectory, 'deepseek')
    expect(after?.secret_ciphertext).toBe(before?.secret_ciphertext)
    expect(after?.auth_mode).toBe('stored')
  })
})

test.describe('目标变化让旧候选、旧反馈与未保存密钥失效', () => {
  test('自定义 API：协议 / 地址 / 来源 / 变量名 / 新密钥任一变化都清掉旧候选、报错与草稿', async ({
    launch,
    userDataDirectory
  }) => {
    const stubA = await createModelStub({ body: openAiModels(['alpha-one']) })
    const stubB = await createModelStub({ body: openAiModels(['beta-two']) })
    const handle = await launch({ env: noEnvironmentConfig })
    const { page } = handle
    await openSettings(page)

    const form = await openCustomProviderForm(page)
    await form.getByLabel('Provider ID').fill('isolation-relay')
    await form.getByLabel('显示名').fill('隔离中转')
    await form.getByLabel('自定义接口地址').fill(`${stubA.baseUrl}/v1`)
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-custom-a-9001')

    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-candidate="alpha-one"]')).toBeVisible()
    await form.getByRole('checkbox', { name: '选择模型 alpha-one' }).check()
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toContainText('已选 1 个')

    // 让这次获取失败：错误提示出现；换协议后错误、候选、已选与旧密钥全部失效。
    stubA.setScript({ status: 401, body: '{"error":"must-not-echo-SECRET"}' })
    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-error="true"]')).toContainText('HTTP 401')
    expect(await page.locator('body').innerText()).not.toContain('must-not-echo-SECRET')

    await selectProtocol(form, 'OpenAI Responses')
    await expect(form.locator('[data-discovery-error="true"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-candidate="alpha-one"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toHaveCount(0)
    await expect(form.getByLabel('自定义 API 密钥')).toHaveValue('')

    // 同一地址、新协议下重新获取仍得到候选；改地址会再次清空一切。
    stubA.setScript({ body: openAiModels(['alpha-one']) })
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-custom-a-9001')
    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-candidate="alpha-one"]')).toBeVisible()
    await form.getByRole('checkbox', { name: '选择模型 alpha-one' }).check()

    await form.getByLabel('自定义接口地址').fill(`${stubB.baseUrl}/v1`)
    await expect(form.locator('[data-discovery-candidate="alpha-one"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toHaveCount(0)
    await expect(form.getByLabel('自定义 API 密钥')).toHaveValue('')

    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-custom-b-9002')
    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-candidate="beta-two"]')).toBeVisible()
    await form.getByRole('checkbox', { name: '选择模型 beta-two' }).check()
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toContainText('已选 1 个')

    // 同一地址里换了密钥：上一把钥匙看到的候选与草稿也不能留下。
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-custom-b-9003')
    await expect(form.locator('[data-discovery-candidate="beta-two"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toHaveCount(0)

    // 换到环境变量来源：候选、草稿与隐藏起来的未保存密钥一律失效。
    await form.getByRole('radio', { name: '使用环境变量' }).check()
    await expect(form.getByLabel('自定义 API 密钥')).toHaveCount(0)
    await form.getByLabel('环境变量名').fill('E2E_CUSTOM_B')
    await form.getByRole('radio', { name: '保存在本机' }).check()
    await expect(form.getByLabel('自定义 API 密钥')).toHaveValue('')

    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-custom-b-9002')
    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-candidate="beta-two"]')).toBeVisible()
    await form.getByRole('checkbox', { name: '选择模型 beta-two' }).check()
    await form.getByRole('button', { name: '保存自定义提供商' }).click()
    await expect(page.getByRole('status')).toContainText('已保存自定义提供商')

    // 只保存最后一次目标上的候选；旧目标的候选、报错与密钥都没进资料库。
    expect(readModelIds(userDataDirectory, 'isolation-relay')).toEqual(['beta-two'])
    expect(readProviderRow(userDataDirectory, 'isolation-relay')).toMatchObject({
      base_url: `${stubB.baseUrl}/v1`,
      auth_mode: 'stored',
      env_var: 'E2E_CUSTOM_B',
      secret_ciphertext: expect.stringMatching(/^dpapi:v1:/)
    })
    expect(stubA.requests.every((request) => request.headers.authorization === 'Bearer sk-e2e-custom-a-9001')).toBe(true)
    expect(stubB.requests.every((request) => request.headers.authorization === 'Bearer sk-e2e-custom-b-9002' || request.headers.authorization === 'Bearer sk-e2e-custom-b-9003')).toBe(true)
    expect(await page.locator('body').innerText()).not.toContain('sk-e2e-custom')
  })
})

test.describe('已保存的本机密钥去新地址必须确认', () => {
  test('获取与保存各自先展示新目的地；取消不改原服务，确认后才生效', async ({
    launch,
    userDataDirectory
  }) => {
    const stub = await createModelStub({ body: openAiModels(['relay-probe']) })
    const handle = await launch({ env: noEnvironmentConfig })
    const { page } = handle
    await openSettings(page)

    await openCustomProviderForm(page)
    const form = page.locator('[data-custom-provider-form="true"]')
    await form.getByLabel('Provider ID').fill('existing-relay')
    await form.getByLabel('显示名').fill('已有中转')
    await form.getByLabel('自定义接口地址').fill('https://unused.example.com/v1')
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-saved-8201')
    await form.getByLabel('首个模型 ID').fill('saved-model')
    await form.getByRole('button', { name: '保存自定义提供商' }).click()
    await expect(page.getByRole('status')).toContainText('已保存自定义提供商')

    // 记一份「已验证」的原服务，用来证明取消不会动它。
    const database = new Database(databasePath(userDataDirectory))
    try {
      database
        .prepare(`UPDATE model_provider SET verification = 'verified' WHERE provider_key = 'existing-relay'`)
        .run()
    } finally {
      database.close()
    }
    await page.reload()
    await openSettings(page)

    const card = page.locator('[data-provider-key="existing-relay"]')
    await expect(card).toContainText('已验证')
    await openProviderEditor(card)
    await card.getByLabel('编辑接口地址').fill(`${stub.baseUrl}/v1`)
    const before = readProviderRow(userDataDirectory, 'existing-relay')

    // 获取模型会复用已存密钥：先展示新地址，取消则一个请求也不发。
    await card.getByRole('button', { name: '获取可用模型' }).click()
    const discoveryConfirm = card.locator('[data-discovery-confirm="true"]')
    await expect(discoveryConfirm).toContainText(`${stub.baseUrl}/v1`)
    await expect(discoveryConfirm).toContainText('已保存的本机密钥')
    expect(stub.requests).toHaveLength(0)
    await discoveryConfirm.getByRole('button', { name: '取消' }).click()
    await expect(discoveryConfirm).toHaveCount(0)
    expect(stub.requests).toHaveLength(0)
    await expect(card.locator('[data-discovery-candidate="relay-probe"]')).toHaveCount(0)

    // 确认后才用原密钥请求新地址并得到候选；这仍不是保存。
    await card.getByRole('button', { name: '获取可用模型' }).click()
    await card
      .locator('[data-discovery-confirm="true"]')
      .getByRole('button', { name: '确认使用原密钥并获取' })
      .click()
    await expect(card.locator('[data-discovery-candidate="relay-probe"]')).toBeVisible()
    expect(stub.requests).toHaveLength(1)
    expect(stub.requests[0]?.url).toBe('/v1/models')
    expect(stub.requests[0]?.headers.authorization).toBe('Bearer sk-e2e-saved-8201')
    expect(readProviderRow(userDataDirectory, 'existing-relay')).toEqual(before)

    // 保存新地址同样先确认；取消后表单留着草稿，但原服务一点没改。
    await card.getByRole('button', { name: '保存修改' }).click()
    const saveConfirm = card.locator('[data-credential-reuse-confirm="save"]')
    await expect(saveConfirm).toContainText(`${stub.baseUrl}/v1`)
    await expect(saveConfirm).toContainText('已保存的本机密钥')
    await saveConfirm.getByRole('button', { name: '取消' }).click()
    await expect(saveConfirm).toHaveCount(0)
    expect(readProviderRow(userDataDirectory, 'existing-relay')).toEqual(before)
    await expect(card.getByLabel('编辑接口地址')).toHaveValue(`${stub.baseUrl}/v1`)

    await card.getByRole('button', { name: '保存修改' }).click()
    await card
      .locator('[data-credential-reuse-confirm="save"]')
      .getByRole('button', { name: '确认使用原密钥并保存' })
      .click()
    await expect(page.getByRole('status')).toContainText('新地址')
    expect(readProviderRow(userDataDirectory, 'existing-relay')).toMatchObject({
      base_url: `${stub.baseUrl}/v1`,
      verification: 'unverified'
    })
  })
})

test.describe('迟到回包不污染后发起的目标', () => {
  test('A 的模型获取晚于 B 返回：B 的候选、勾选与保存结果保持正确', async ({
    launch,
    userDataDirectory
  }) => {
    const stubA = await createModelStub({
      headersDelayMs: 700,
      body: openAiModels(['alpha-late'])
    })
    const stubB = await createModelStub({ body: openAiModels(['beta-fast']) })
    const handle = await launch({ env: noEnvironmentConfig })
    const { page } = handle
    await openSettings(page)

    const form = await openCustomProviderForm(page)
    await form.getByLabel('Provider ID').fill('late-relay')
    await form.getByLabel('显示名').fill('迟到中转')
    await form.getByLabel('自定义接口地址').fill(`${stubA.baseUrl}/v1`)
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-late-a-7001')

    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect.poll(() => stubA.requests.length).toBe(1)

    // A 还在等响应时就改地址到 B：旧密钥被清掉，重新填 B 的密钥再获取。
    await form.getByLabel('自定义接口地址').fill(`${stubB.baseUrl}/v1`)
    await expect(form.getByLabel('自定义 API 密钥')).toHaveValue('')
    await form.getByLabel('自定义 API 密钥').fill('sk-e2e-late-b-7002')
    await form.getByRole('button', { name: '获取可用模型' }).click()
    await expect(form.locator('[data-discovery-candidate="beta-fast"]')).toBeVisible()
    await form.getByRole('checkbox', { name: '选择模型 beta-fast' }).check()

    // 等 A 的迟到回包到达后再核对：页面仍是 B 的候选与勾选，报错区为空。
    await page.waitForTimeout(900)
    await expect(form.locator('[data-discovery-candidate="beta-fast"]')).toBeVisible()
    await expect(
      form.getByRole('checkbox', { name: '选择模型 beta-fast' })
    ).toBeChecked()
    await expect(form.locator('[data-discovery-candidate="alpha-late"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-error="true"]')).toHaveCount(0)
    await expect(form.locator('[data-discovery-draft-hint="true"]')).toContainText('已选 1 个')
    expect(stubA.requests).toHaveLength(1)
    expect(stubB.requests).toHaveLength(1)

    await form.getByRole('button', { name: '保存自定义提供商' }).click()
    await expect(page.getByRole('status')).toContainText('已保存自定义提供商')
    expect(readModelIds(userDataDirectory, 'late-relay')).toEqual(['beta-fast'])
    expect(readProviderRow(userDataDirectory, 'late-relay')).toMatchObject({
      base_url: `${stubB.baseUrl}/v1`
    })
  })

  test('A 的测试连接晚于 B 返回：B 的编辑表单、目录与验证状态保持正确', async ({
    launch,
    userDataDirectory
  }) => {
    const slow = await startDelayedFailure(401, 900)
    const fast = await createSseStub({ kind: 'stream', text: ['ok'], chunkDelayMs: 1 })
    seedBuiltinProvider(databasePath(userDataDirectory), {
      catalogProviderId: 'deepseek',
      displayName: '慢中转',
      baseUrl: slow.baseUrl,
      envVar: 'E2E_SLOW_KEY',
      active: true
    })
    seedBuiltinProvider(databasePath(userDataDirectory), {
      catalogProviderId: 'kimi',
      displayName: '快速中转',
      baseUrl: fast.baseUrl,
      envVar: 'E2E_FAST_KEY',
      active: false
    })

    const handle = await launch({
      env: {
        ...noEnvironmentConfig,
        E2E_SLOW_KEY: 'sk-e2e-slow-8101',
        E2E_FAST_KEY: 'sk-e2e-fast-8102'
      }
    })
    const { page } = handle
    await openSettings(page)

    const slowCard = page.locator('[data-provider-key="deepseek"]')
    const fastCard = page.locator('[data-provider-key="kimi"]')

    // B 先打开编辑表单并留下未保存草稿；A 的测试在途时它必须原样留着。
    await openProviderEditor(fastCard)
    await fastCard.getByLabel('编辑显示名').fill('快速中转草稿')

    await slowCard.getByRole('button', { name: '测试连接 慢中转' }).click()
    await expect(slowCard.getByRole('button', { name: '测试连接 慢中转' })).toContainText(
      '测试中…'
    )
    // A 未返回时 B 仍可发起测试（不锁别的服务）。
    const fastTest = fastCard.getByRole('button', { name: '测试连接 快速中转' })
    await expect(fastTest).toBeEnabled()
    await fastTest.click()
    await expect(fastCard).toContainText('已验证')
    await expect(fastTest).toContainText('连接通过')
    await expect.poll(() => fast.requests.length).toBe(1)
    expect(fast.requests[0]?.headers.authorization).toBe('Bearer sk-e2e-fast-8102')

    // A 迟到返回 401：失败只落在 A 身上，B 的验证、目录、通过反馈与表单草稿都不受牵连。
    await expect(slowCard.locator('[data-provider-test-failure]')).toContainText('密钥无效')
    await expect(slowCard).toContainText('未验证')
    expect(slow.requests).toHaveLength(1)
    expect(slow.requests[0]?.authorization).toBe('Bearer sk-e2e-slow-8101')

    await expect(fastCard).toContainText('已验证')
    await expect(fastCard.locator('[data-provider-test-failure]')).toHaveCount(0)
    await expect(fastTest).toContainText('连接通过')
    await expect(fastCard.getByLabel('编辑显示名')).toHaveValue('快速中转草稿')
    await expect(fastCard.getByRole('combobox', { name: '默认模型 快速中转' })).toContainText(
      'kimi-k2.6'
    )
    expect(readProviderRow(userDataDirectory, 'kimi')?.verification).toBe('verified')
    expect(readProviderRow(userDataDirectory, 'deepseek')?.verification).toBe('unverified')

    // 改表单里的地址草稿（尚未保存）也会让这张卡旧的失败反馈失效。
    await openProviderEditor(slowCard)
    await slowCard.getByLabel('编辑接口地址').fill('https://new-slow.example.com/v1')
    await expect(slowCard.locator('[data-provider-test-failure]')).toHaveCount(0)

    // 草稿改成新地址后再发起测试，回来前又把地址改走：结果不能贴到新目标上。
    await slowCard.getByRole('button', { name: '测试连接 慢中转' }).click()
    await expect(
      slowCard.getByRole('button', { name: '测试连接 慢中转' })
    ).toContainText('测试中…')
    await slowCard.getByLabel('编辑接口地址').fill('https://other-slow.example.com/v1')
    await page.waitForTimeout(1200)
    await expect(slowCard.locator('[data-provider-test-failure]')).toHaveCount(0)
  })
})
