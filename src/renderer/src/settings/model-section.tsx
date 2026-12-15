import { useEffect, useRef, useState } from 'react'
import type {
  ModelProviderSummary,
  ProviderAuthMode
} from '../../../shared/model-providers'
import { listBuiltinProviderSetups, type BuiltinProviderId } from '../../../shared/model-builtin'
import { isAggregateModelProvider } from '../../../shared/model-directory'
import type { UpdateProviderCredentialRequest } from '../../../shared/provider-credentials'
import type { ProviderTestFailure } from '../../../shared/provider-test'
import type { SettingsOverview } from '../../../shared/settings'
import {
  activateProvider,
  addBuiltinProvider,
  deleteProvider,
  loadSettingsOverview,
  setDefaultProviderModel,
  testProviderConnection,
  updateProviderCredential
} from '../api'
import { CustomSelect } from '../components/custom-select'
import { ProviderIcon, providerIconIdFor } from '../components/provider-icons'
import { SmoothCurtain } from '../components/motion/SmoothCurtain'
import { StatefulButton } from '../components/motion/StatefulButton'
import { failureText } from '../errors'
import { ProviderCredentialEditor } from './credential-editor'
import { credentialSwitchHint } from './credential-target'
import { CustomProviderForm } from './custom-provider-form'
import {
  builtinProviderTagline,
  checkText,
  credentialIssueText,
  credentialRepairs,
  keyStateText,
  providerBaseUrlText,
  providerModelsText,
  providerProtocolText,
  providerSourceText,
  providerTestFailureText,
  providerTestRepairs,
  providerTestRequestId,
  providerTestVerifiedText,
  retryPolicyText,
  verificationText,
  type ProviderRepairKind
} from './format'
import { credentialRejectionText, modelSectionDescription } from './messages'
import { ProviderEditForm } from './provider-edit-form'
import { ProviderModelEditor } from './provider-model-editor'
import { showProviderSavedToast } from './provider-saved-toast'

type ModelSectionProps = {
  overview: SettingsOverview
  onChange: (overview: SettingsOverview) => void
  notify: (message: string) => void
}

/** 就地修复按钮的文字；动作本身由 `handleRepair` 统一收口。 */
const REPAIR_LABEL: Record<ProviderRepairKind, string> = {
  'replace-key': '更换密钥',
  'use-stored-key': '改用本机密钥',
  'edit-connection': '检查连接设置',
  'manage-models': '管理模型',
  'retry-test': '再测一次'
}

/** 「测试连接」成功后绿勾停留多久再回到可再点的空闲态。 */
const TEST_SUCCESS_MS = 2200

/**
 * 请求 ID 这类诊断字符只放在折叠小字里，并提供一键复制；
 * 不进入面向所有学习者的主文案。
 */
function DiagnosticRequestId({ requestId }: { requestId: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <details className="profile-diagnostic">
      <summary>诊断信息</summary>
      <div className="profile-diagnostic-body">
        <code className="profile-diagnostic-id">请求 ID {requestId}</code>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            void navigator.clipboard.writeText(requestId).then(
              () => setCopied(true),
              () => setCopied(false)
            )
          }}
        >
          复制请求 ID
        </button>
        {copied ? <span className="settings-hint">已复制</span> : null}
      </div>
    </details>
  )
}

/**
 * 模型服务：两层结构。
 *
 * 1. 已配置的服务是一排精炼卡片：官方单色图标、显示名、自绘默认模型下拉、
 *    验证徽章、原地变形的「测试连接」与「使用中」切换；接口地址、协议、
 *    环境变量、重试策略收进平滑拉帘，「编辑连接 / 删除」收进 `···`。
 * 2. 添加服务是 3×3 官方单色厂商网格 + 独立的「自定义 API 接口」入口行：
 *    空库时默认展开，已有服务时由「+ 添加模型服务」拉起，填密钥一步保存。
 *
 * 多套并存、模型目录编辑与排序、获取可用模型、环境变量、重试策略与
 * 失败就地修复都完整保留，只是默认不摊在眼皮底下。
 */
export function ModelSection({ overview, onChange, notify }: ModelSectionProps) {
  const setups = listBuiltinProviderSetups()
  const [catalogId, setCatalogId] = useState<BuiltinProviderId>(
    setups[0]?.id ?? 'deepseek'
  )
  const [apiKey, setApiKey] = useState('')
  const [addAuthMode, setAddAuthMode] = useState<ProviderAuthMode>('stored')
  const [addEnvVar, setAddEnvVar] = useState(setups[0]?.envVar ?? '')
  /** 切换连接目标后的下一步提示：点名新目标，不携带旧目标的任何输入。 */
  const [switchNotice, setSwitchNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [addMode, setAddMode] = useState<'builtin' | 'custom'>('builtin')
  // 空库时直接摊开添加区；一旦已有服务，就由「+ 添加模型服务」按需拉起。
  const [addOpen, setAddOpen] = useState(overview.providers.length === 0)
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null)
  const [manageModelsId, setManageModelsId] = useState<string | null>(null)
  const [moreMenuId, setMoreMenuId] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [addDetailsOpen, setAddDetailsOpen] = useState(false)
  const [credentialEditing, setCredentialEditing] = useState<{
    providerId: string
    authMode: ProviderAuthMode
  } | null>(null)
  const [credentialError, setCredentialError] = useState<string | null>(null)
  /**
   * 每套 provider 最近一次通过「测试连接」时的配置修订号；按钮原地变绿勾，
   * 短暂停留后回到空闲。不同服务可同时测试，各自保留自己的反馈；配置一改，
   * 这份反馈就不再适用。
   */
  const [testPassed, setTestPassed] = useState<Record<string, string>>({})
  const testResetTimers = useRef(new Map<string, number>())
  /** 每套 provider 最近一次「测试连接」失败：连同那版配置修订号一起记。 */
  const [testFailure, setTestFailure] = useState<
    Record<string, { revision: string; result: ProviderTestFailure }>
  >({})
  /**
   * 改表单草稿（地址、获取凭据）也会推进这套 provider 的反馈代次：更早发起
   * 的测试即使晚到，也不能冒充眼前这个目标的校验反馈。
   */
  const feedbackEpochs = useRef(new Map<string, number>())
  /** 正在测试的提供商：不同服务可同时测试，迟到结果只归发起时的那一版配置。 */
  const [testingIds, setTestingIds] = useState<ReadonlySet<string>>(() => new Set())

  const setup = setups.find((candidate) => candidate.id === catalogId) ?? setups[0]
  const builtinNames = setups.map((candidate) => candidate.displayName).join('、')
  const noActiveProvider =
    overview.providers.length > 0 && overview.activeProviderId === null

  useEffect(
    () => () => {
      for (const timer of testResetTimers.current.values()) {
        window.clearTimeout(timer)
      }
      testResetTimers.current.clear()
    },
    []
  )

  // 服务被删到一套不剩时，添加区必须重新摊开：否则空态写着「下面选一家」却无处可选。
  useEffect(() => {
    if (overview.providers.length === 0) {
      setAddOpen(true)
    }
  }, [overview.providers.length])

  function removeTestFailure(providerId: string): void {
    setTestFailure((current) => {
      if (!(providerId in current)) return current
      const next = { ...current }
      delete next[providerId]
      return next
    })
  }

  function removeTestPassed(providerId: string): void {
    setTestPassed((current) => {
      if (!(providerId in current)) return current
      const next = { ...current }
      delete next[providerId]
      return next
    })
  }

  /** 表单草稿换了目标：旧反馈全部作废，在途测试的结果也不再当眼前反馈。 */
  function invalidateTestFeedback(providerId: string): void {
    feedbackEpochs.current.set(providerId, (feedbackEpochs.current.get(providerId) ?? 0) + 1)
    removeTestFailure(providerId)
    removeTestPassed(providerId)
  }

  function markTestPassed(providerId: string, revision: string): void {
    const previous = testResetTimers.current.get(providerId)
    if (previous !== undefined) {
      window.clearTimeout(previous)
    }
    setTestPassed((current) => ({ ...current, [providerId]: revision }))
    const timer = window.setTimeout(() => {
      testResetTimers.current.delete(providerId)
      setTestPassed((current) => {
        if (current[providerId] !== revision) return current
        const next = { ...current }
        delete next[providerId]
        return next
      })
    }, TEST_SUCCESS_MS)
    testResetTimers.current.set(providerId, timer)
  }

  function stopTesting(providerId: string): void {
    setTestingIds((current) => {
      if (!current.has(providerId)) {
        return current
      }
      const next = new Set(current)
      next.delete(providerId)
      return next
    })
  }

  async function refresh(): Promise<void> {
    onChange(await loadSettingsOverview())
  }

  async function run(action: string, work: () => Promise<void>): Promise<void> {
    setBusy(action)
    setFormError(null)
    try {
      await work()
    } catch (error) {
      setFormError(failureText(error, '这次操作没有完成，再试一次。'))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 换一家内置服务（或从自定义切回来）：旧目标尚未保存的密钥、旧报错全部
   * 清空，切回也不恢复；只留下点名新目标与下一步的提示。
   */
  function chooseBuiltin(id: BuiltinProviderId): void {
    const nextSetup = setups.find((candidate) => candidate.id === id)
    const changed = addMode !== 'builtin' || catalogId !== id
    setAddMode('builtin')
    setCatalogId(id)
    setAddEnvVar(nextSetup?.envVar ?? '')
    if (changed) {
      setApiKey('')
      setFormError(null)
      setSwitchNotice(
        nextSetup === undefined
          ? null
          : credentialSwitchHint(nextSetup.displayName, addAuthMode)
      )
    }
  }

  function chooseCustomMode(): void {
    if (addMode !== 'custom') {
      // 自定义表单是另一份全新的连接目标：离开内置表单时也清掉它的未保存密钥。
      setApiKey('')
      setFormError(null)
      setSwitchNotice(null)
    }
    setAddMode('custom')
  }

  function changeAddAuthMode(next: ProviderAuthMode): void {
    if (next === addAuthMode) {
      return
    }
    // 改来源就是换了凭据归属：清掉刚才为另一档输入的未保存密钥，切回不带回。
    setAddAuthMode(next)
    setApiKey('')
    setFormError(null)
    setSwitchNotice(
      setup === undefined ? null : credentialSwitchHint(setup.displayName, next)
    )
  }

  function onAdd(): Promise<void> {
    return run('add', async () => {
      if (setup === undefined) {
        setFormError('内置目录里没有可添加的提供商。')
        return
      }
      const key = apiKey.trim()
      if (addAuthMode === 'stored' && key === '') {
        setFormError('先填 API 密钥再保存；不想把密钥存在本机就选「使用环境变量」。')
        return
      }
      const result = await addBuiltinProvider({
        catalogProviderId: setup.id,
        authMode: addAuthMode,
        envVar: addEnvVar.trim() === '' ? setup.envVar : addEnvVar,
        apiKey: addAuthMode === 'stored' ? key : ''
      })
      if (result.status === 'rejected') {
        setFormError(
          result.reason === 'missing-key'
            ? '先填 API 密钥再保存。'
            : result.reason === 'invalid-env-var'
              ? credentialRejectionText('invalid-env-var')
              : '这个入口不在本版的内置目录里。'
        )
        return
      }
      setApiKey('')
      setSwitchNotice(null)
      setAddOpen(false)
      const next = await loadSettingsOverview()
      onChange(next)
      const saved = next.providers.find((provider) => provider.id === result.providerId)
      const savedName = saved?.displayName ?? setup.displayName
      const becameActive = saved?.active === true
      showProviderSavedToast({
        message: becameActive ? `已保存 ${savedName}，设为使用中` : `已保存 ${savedName}`,
        providerId: result.providerId,
        displayName: savedName,
        onTested: async (tested) => {
          const latest = await loadSettingsOverview()
          onChange(latest)
          const current = latest.providers.find(
            (provider) => provider.id === result.providerId
          )
          if (tested.status === 'verified') {
            if (tested.persisted && current !== undefined) {
              removeTestFailure(result.providerId)
              markTestPassed(result.providerId, current.updatedAt)
            }
            return
          }
          if (tested.persisted && current !== undefined) {
            setTestFailure((failures) => ({
              ...failures,
              [result.providerId]: { revision: current.updatedAt, result: tested }
            }))
          }
        }
      })
    })
  }

  function onActivate(provider: ModelProviderSummary): Promise<void> {
    return run(`activate-${provider.id}`, async () => {
      const result = await activateProvider({ providerId: provider.id })
      if (result.status !== 'activated') {
        setFormError('这套提供商已经不在了，刷新后再试。')
        return
      }
      await refresh()
      setMoreMenuId(null)
      notify(`之后的对话会使用「${provider.displayName}」`)
    })
  }

  function onDelete(provider: ModelProviderSummary): Promise<void> {
    return run(`delete-${provider.id}`, async () => {
      const result = await deleteProvider({ providerId: provider.id })
      setConfirmDelete(null)
      setMoreMenuId(null)
      invalidateTestFeedback(provider.id)
      if (result.status !== 'deleted') {
        setFormError('这套提供商已经不在了。')
        return
      }
      await refresh()
      notify(
        result.activeCleared
          ? '已删除使用中的提供商；现在没有使用中的提供商，之后的对话要先选一套。'
          : `已删除「${provider.displayName}」`
      )
    })
  }

  /**
   * 显式「测试连接」：按这套 provider 的协议发一次最小请求。
   * 保存与测试彻底分开——失败只写验证状态与最后错误，原配置与原密钥原样保留。
   *
   * 测试期间不锁住别的服务：每套各自记「测试中」，结果也只认发起时那一版
   * 配置（`updatedAt`）。改过地址 / 凭据 / 目录后，迟到的结果既不写回数据库，
   * 也不在界面上冒充当前配置的校验反馈。
   */
  async function onTest(provider: ModelProviderSummary): Promise<void> {
    if (testingIds.has(provider.id) || busy !== null) {
      return
    }
    const testedRevision = provider.updatedAt
    const testedEpoch = feedbackEpochs.current.get(provider.id) ?? 0
    setFormError(null)
    removeTestFailure(provider.id)
    removeTestPassed(provider.id)
    setTestingIds((current) => new Set(current).add(provider.id))
    try {
      const result = await testProviderConnection({ providerId: provider.id })
      if (result.status === 'missing') {
        setFormError('这套提供商已经不在了，刷新后再试。')
        await refresh()
        return
      }
      const latest = await loadSettingsOverview()
      onChange(latest)
      const current = latest.providers.find((candidate) => candidate.id === provider.id)
      const stillCurrent =
        current !== undefined &&
        current.updatedAt === testedRevision &&
        (feedbackEpochs.current.get(provider.id) ?? 0) === testedEpoch
      if (result.status === 'verified') {
        if (stillCurrent && result.persisted) {
          markTestPassed(provider.id, testedRevision)
        }
        notify(providerTestVerifiedText(result))
        return
      }
      if (stillCurrent && result.persisted) {
        setTestFailure((failures) => ({
          ...failures,
          [provider.id]: { revision: testedRevision, result }
        }))
      }
      notify(`「${provider.displayName}」${providerTestFailureText(result)}`)
    } catch (error) {
      setFormError(failureText(error, '这次操作没有完成，再试一次。'))
    } finally {
      stopTesting(provider.id)
    }
  }

  function onDefaultModel(provider: ModelProviderSummary, modelRowId: string): Promise<void> {
    return run(`default-${provider.id}`, async () => {
      const result = await setDefaultProviderModel({
        providerId: provider.id,
        modelRowId
      })
      if (result.status === 'missing') {
        setFormError('这套提供商已经不在了，刷新后再试。')
        return
      }
      if (result.status === 'rejected') {
        setFormError('这个模型已经不在目录里了，刷新后再选。')
        return
      }
      await refresh()
      notify('已换默认模型')
    })
  }

  function startCredentialEdit(
    provider: ModelProviderSummary,
    authMode: ProviderAuthMode = provider.authMode
  ): void {
    // 卡片内同时只开一个编辑面板，避免两个表单抢同一块位置。
    setEditingProviderId(null)
    setManageModelsId(null)
    setMoreMenuId(null)
    setCredentialEditing({ providerId: provider.id, authMode })
    setCredentialError(null)
    removeTestFailure(provider.id)
  }

  function cancelCredentialEdit(): void {
    setCredentialEditing(null)
    setCredentialError(null)
  }

  function toggleDetails(providerId: string): void {
    setDetailsOpen((current) => {
      const next = new Set(current)
      if (next.has(providerId)) {
        next.delete(providerId)
      } else {
        next.add(providerId)
      }
      return next
    })
  }

  /** 失败/凭据异常旁的按钮都落到真实可改的地方，不只给一句路径。 */
  function handleRepair(kind: ProviderRepairKind, provider: ModelProviderSummary): void {
    switch (kind) {
      case 'replace-key':
      case 'use-stored-key':
        startCredentialEdit(provider, 'stored')
        return
      case 'edit-connection':
        setCredentialEditing(null)
        setManageModelsId(null)
        setMoreMenuId(null)
        setEditingProviderId(provider.id)
        return
      case 'manage-models':
        setEditingProviderId(null)
        setCredentialEditing(null)
        setManageModelsId(provider.id)
        return
      case 'retry-test':
        void onTest(provider)
        return
    }
  }

  async function submitCredential(request: UpdateProviderCredentialRequest): Promise<void> {
    setBusy(`credential-${request.providerId}`)
    setCredentialError(null)
    try {
      const result = await updateProviderCredential(request)
      if (result.status === 'missing') {
        setCredentialError('这套提供商已经不在了，刷新后再试。')
        return
      }
      if (result.status === 'rejected') {
        setCredentialError(credentialRejectionText(result.reason))
        return
      }
      cancelCredentialEdit()
      await refresh()
      notify(
        result.clearedStored
          ? '已清除本机密钥'
          : result.authMode === 'env'
            ? '已保存环境变量设置'
            : '已更新本机密钥'
      )
    } catch (error) {
      setCredentialError(failureText(error, '凭据没有保存成功，再试一次。'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="settings-section" aria-labelledby="settings-model-title">
      <h2 id="settings-model-title">模型服务</h2>
      <p className="settings-desc">{modelSectionDescription(builtinNames)}</p>

      {overview.providers.length === 0 ? (
        <p className="settings-empty">
          还没有模型提供商。下面选一家内置的服务，填上密钥就能开始；也可以自定义一套。
        </p>
      ) : (
        <>
          {noActiveProvider ? (
            <p className="settings-hint is-warning">
              现在没有使用中的提供商，请选择一套。
            </p>
          ) : null}
          {/* 已配置的服务：卡片日常态只露图标、显示名、默认模型、验证状态与三个动作。 */}
          <ul className="profile-list">
            {overview.providers.map((provider) => {
              const issue = credentialIssueText(provider)
              // 只认当前这版配置的测试反馈：地址、来源或目录一改，旧结果自动消失。
              const failureEntry = testFailure[provider.id]
              const failure =
                failureEntry !== undefined && failureEntry.revision === provider.updatedAt
                  ? failureEntry
                  : null
              const requestId = failure === null ? null : providerTestRequestId(failure.result)
              const defaultRowId = provider.defaultModelRowId ?? provider.models[0]?.id ?? ''
              const detailsVisible = detailsOpen.has(provider.id)
              const testState = testingIds.has(provider.id)
                ? 'loading'
                : testPassed[provider.id] === provider.updatedAt
                  ? 'success'
                  : 'idle'
              return (
                <li
                  key={provider.id}
                  className={provider.active ? 'profile-card is-active' : 'profile-card'}
                  data-provider-key={provider.providerKey}
                >
                  <div className="profile-head">
                    <span
                      className="profile-icon-box"
                      data-provider-icon={providerIconIdFor(provider)}
                    >
                      <ProviderIcon id={providerIconIdFor(provider)} size={17} />
                    </span>
                    <b className="profile-name">{provider.displayName}</b>
                    {provider.active ? (
                      <span className="profile-chip is-current">使用中</span>
                    ) : (
                      <button
                        type="button"
                        className="profile-switch"
                        disabled={busy !== null}
                        onClick={() => void onActivate(provider)}
                      >
                        设为使用中
                      </button>
                    )}
                    <span
                      className={
                        provider.verification === 'verified'
                          ? 'profile-chip is-verified'
                          : 'profile-chip'
                      }
                    >
                      {verificationText(provider)}
                    </span>

                    <div className="profile-controls">
                      {provider.models.length === 0 ? (
                        <span className="settings-hint">还没有模型</span>
                      ) : (
                        <div className="profile-default-model">
                          <span>默认模型</span>
                          <CustomSelect<string>
                            label={`默认模型 ${provider.displayName}`}
                            options={provider.models.map((model) => ({
                              value: model.id,
                              label: model.modelId
                            }))}
                            value={defaultRowId}
                            disabled={busy !== null}
                            onChange={(modelRowId) => void onDefaultModel(provider, modelRowId)}
                          />
                        </div>
                      )}

                      <div className="profile-actions">
                        <StatefulButton
                          size="sm"
                          variant="ghost"
                          className="profile-test-button"
                          state={testState}
                          loadingLabel="测试中…"
                          successLabel="连接通过"
                          aria-label={`测试连接 ${provider.displayName}`}
                          disabled={
                            busy !== null ||
                            testingIds.has(provider.id) ||
                            provider.models.length === 0
                          }
                          onClick={() => void onTest(provider)}
                        >
                          测试连接
                        </StatefulButton>
                        <button
                          type="button"
                          className="link-button profile-more-toggle"
                          aria-label={`更多 ${provider.displayName}`}
                          aria-expanded={moreMenuId === provider.id}
                          onClick={() => {
                            setManageModelsId(null)
                            setMoreMenuId(moreMenuId === provider.id ? null : provider.id)
                          }}
                        >
                          <span aria-hidden="true">···</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {moreMenuId === provider.id ? (
                    <div
                      className="profile-more"
                      role="group"
                      aria-label={`更多操作 ${provider.displayName}`}
                    >
                      <button
                        type="button"
                        className="link-button"
                        disabled={busy !== null}
                        onClick={() => startCredentialEdit(provider)}
                      >
                        编辑凭据
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        aria-expanded={manageModelsId === provider.id}
                        onClick={() => {
                          setMoreMenuId(null)
                          setEditingProviderId(null)
                          setManageModelsId(
                            manageModelsId === provider.id ? null : provider.id
                          )
                        }}
                      >
                        管理模型
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        aria-label={`编辑提供商 ${provider.displayName}`}
                        disabled={busy !== null}
                        onClick={() => {
                          setCredentialEditing(null)
                          setManageModelsId(null)
                          setMoreMenuId(null)
                          setEditingProviderId(
                            editingProviderId === provider.id ? null : provider.id
                          )
                        }}
                      >
                        编辑连接
                      </button>
                      <button
                        type="button"
                        className="link-button is-danger"
                        aria-label={`删除提供商 ${provider.displayName}`}
                        disabled={busy !== null}
                        onClick={() => {
                          setMoreMenuId(null)
                          setConfirmDelete(provider.id)
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ) : null}

                  {issue === null ? null : (
                    <div className="profile-issue" role="alert" data-credential-issue="true">
                      <p className="profile-issue-reason">{issue}</p>
                      <div className="profile-repair-actions">
                        {credentialRepairs(provider).map((kind) => (
                          <button
                            key={kind}
                            type="button"
                            className="button button-small"
                            disabled={busy !== null}
                            onClick={() => handleRepair(kind, provider)}
                          >
                            {REPAIR_LABEL[kind]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {failure === null ? null : (
                    <div
                      className="profile-test-failure"
                      role="alert"
                      data-provider-test-failure={provider.id}
                    >
                      <p className="profile-test-reason">
                        {providerTestFailureText(failure.result)}
                      </p>
                      <div className="profile-repair-actions">
                        {providerTestRepairs(failure.result, provider.authMode).map((kind) => (
                          <button
                            key={kind}
                            type="button"
                            className="button button-small"
                            disabled={busy !== null}
                            onClick={() => handleRepair(kind, provider)}
                          >
                            {REPAIR_LABEL[kind]}
                          </button>
                        ))}
                      </div>
                      {requestId === null ? null : (
                        <DiagnosticRequestId requestId={requestId} />
                      )}
                    </div>
                  )}

                  {credentialEditing?.providerId === provider.id ? (
                    <ProviderCredentialEditor
                      key={`${provider.id}-${credentialEditing.authMode}`}
                      provider={provider}
                      busy={busy !== null}
                      error={credentialError}
                      initialAuthMode={credentialEditing.authMode}
                      onSubmit={(request) => void submitCredential(request)}
                      onCancel={cancelCredentialEdit}
                      onDraftChange={() => setCredentialError(null)}
                    />
                  ) : null}

                  {editingProviderId === provider.id ? (
                    <ProviderEditForm
                      provider={provider}
                      refresh={refresh}
                      notify={notify}
                      onClose={() => setEditingProviderId(null)}
                      onTargetDraftChange={() => invalidateTestFeedback(provider.id)}
                    />
                  ) : null}

                  {manageModelsId === provider.id ? (
                    <ProviderModelEditor
                      provider={provider}
                      refresh={refresh}
                      notify={notify}
                    />
                  ) : null}

                  <div className="profile-details">
                    <button
                      type="button"
                      className="profile-details-toggle"
                      aria-expanded={detailsVisible}
                      onClick={() => toggleDetails(provider.id)}
                    >
                      {detailsVisible ? '收起连接详情' : '连接详情'}
                    </button>
                    <SmoothCurtain open={detailsVisible}>
                      <dl className="profile-facts">
                        <div>
                          <dt>Provider ID</dt>
                          <dd>
                            <code>{provider.providerKey}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>来源</dt>
                          <dd>{providerSourceText(provider)}</dd>
                        </div>
                        <div>
                          <dt>协议</dt>
                          <dd>{providerProtocolText(provider)}</dd>
                        </div>
                        <div>
                          <dt>接口地址</dt>
                          <dd>
                            <code>{providerBaseUrlText(provider)}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>模型</dt>
                          <dd>
                            <code>{providerModelsText(provider)}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>重试策略</dt>
                          <dd>{retryPolicyText(provider.retryPolicy)}</dd>
                        </div>
                        <div>
                          <dt>密钥</dt>
                          <dd>
                            <code>{keyStateText(provider)}</code>
                          </dd>
                        </div>
                        {provider.envVar === null ? null : (
                          <div>
                            <dt>环境变量</dt>
                            <dd>
                              <code>{provider.envVar}</code>
                            </dd>
                          </div>
                        )}
                      </dl>

                      <p className="profile-check">{checkText(provider)}</p>

                      {provider.lastErrorRequestId === null ||
                      provider.lastErrorRequestId === undefined ||
                      provider.lastErrorRequestId.trim() === '' ? null : (
                        <DiagnosticRequestId requestId={provider.lastErrorRequestId} />
                      )}
                    </SmoothCurtain>
                  </div>

                  {confirmDelete === provider.id ? (
                    <div className="profile-confirm">
                      <span>
                        {provider.active
                          ? '删除当前提供商后，需要另选一套才能继续对话。'
                          : '确定删除这套提供商？'}
                      </span>
                      <button
                        type="button"
                        className="button button-danger button-small"
                        disabled={busy !== null}
                        onClick={() => void onDelete(provider)}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="button button-small"
                        disabled={busy !== null}
                        onClick={() => setConfirmDelete(null)}
                      >
                        取消
                      </button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </>
      )}

      {/* 添加服务：3×3 官方单色图标网格 + 独立的「自定义 API」入口行。 */}
      <div className="provider-add">
        {overview.providers.length === 0 ? null : (
          <button
            type="button"
            className="provider-add-toggle"
            aria-expanded={addOpen}
            onClick={() => setAddOpen((current) => !current)}
          >
            {addOpen ? (
              '收起添加服务'
            ) : (
              <>
                <span className="provider-add-plus" aria-hidden="true">
                  +
                </span>
                添加模型服务
              </>
            )}
          </button>
        )}

        <SmoothCurtain open={addOpen}>
          <div className="provider-add-body">
            <h3 className="provider-add-title">添加模型服务</h3>

            <div className="provider-grid" role="group" aria-label="内置提供商">
              {setups.map((candidate) => {
                const selected = addMode === 'builtin' && catalogId === candidate.id
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className="provider-tile"
                    data-builtin-provider={candidate.id}
                    aria-pressed={selected}
                    disabled={busy !== null}
                    onClick={() => chooseBuiltin(candidate.id)}
                  >
                    <span className="provider-icon-box">
                      <ProviderIcon id={candidate.id} />
                    </span>
                    <span className="provider-tile-text">
                      <span className="provider-name">{candidate.displayName}</span>
                      <span className="provider-sub">
                        {builtinProviderTagline(candidate.id)}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              className="custom-provider-bar"
              aria-pressed={addMode === 'custom'}
              disabled={busy !== null}
              onClick={chooseCustomMode}
            >
              <span className="custom-provider-bar-main">
                <span className="provider-icon-box">
                  <ProviderIcon id="custom" />
                </span>
                <span className="provider-name">自定义 API 接口</span>
                <span className="provider-sub">
                  支持 OpenAI Chat / Responses、Anthropic、Gemini 协议
                </span>
              </span>
              <span className="custom-provider-bar-hint">
                {addMode === 'custom' ? '已选中' : '配置 →'}
              </span>
            </button>

            {addMode === 'builtin' ? (
              <div className="builtin-provider-form" data-add-mode="builtin">
                {setup === undefined ? null : (
                  <p className="builtin-provider-summary">
                    <b>{setup.displayName}</b>
                    <span>
                      {providerProtocolText({
                        protocol: setup.protocol,
                        catalogProviderId: setup.id
                      })}
                      {' · '}
                      {providerBaseUrlText({
                        baseUrl: setup.baseUrl,
                        catalogProviderId: setup.id
                      })}
                    </span>
                  </p>
                )}

                {switchNotice === null ? null : (
                  <p
                    className="field-hint"
                    data-credential-switch-hint="true"
                    aria-live="polite"
                  >
                    {switchNotice}
                  </p>
                )}

                <fieldset className="credential-mode">
                  <legend className="settings-field-label">密钥来源</legend>
                  <label className="model-option">
                    <input
                      type="radio"
                      name="add-auth-mode"
                      value="stored"
                      checked={addAuthMode === 'stored'}
                      disabled={busy !== null}
                      onChange={() => changeAddAuthMode('stored')}
                    />
                    <span>保存在本机</span>
                  </label>
                  <label className="model-option">
                    <input
                      type="radio"
                      name="add-auth-mode"
                      value="env"
                      checked={addAuthMode === 'env'}
                      disabled={busy !== null}
                      onChange={() => changeAddAuthMode('env')}
                    />
                    <span>使用环境变量</span>
                  </label>
                </fieldset>

                {addAuthMode === 'env' ? (
                  <>
                    <label className="settings-field">
                      <span>环境变量名</span>
                      <input
                        type="text"
                        aria-label="环境变量名"
                        autoComplete="off"
                        spellCheck={false}
                        value={addEnvVar}
                        placeholder={setup?.envVar ?? 'MY_PROVIDER_KEY'}
                        disabled={busy !== null}
                        onChange={(event) => setAddEnvVar(event.target.value)}
                      />
                    </label>
                    <p className="field-hint">
                      {`使用环境变量 ${
                        addEnvVar.trim() === '' ? (setup?.envVar ?? '') : addEnvVar.trim()
                      }，本机不会保存密钥。`}
                    </p>
                  </>
                ) : (
                  <label className="settings-field">
                    <span>API 密钥</span>
                    <input
                      type="password"
                      aria-label="API 密钥"
                      autoComplete="off"
                      spellCheck={false}
                      value={apiKey}
                      disabled={busy !== null}
                      onChange={(event) => setApiKey(event.target.value)}
                    />
                  </label>
                )}

                {setup === undefined ? null : (
                  <div className="add-connection-details">
                    <button
                      type="button"
                      className="add-connection-details-toggle"
                      aria-expanded={addDetailsOpen}
                      onClick={() => setAddDetailsOpen((current) => !current)}
                    >
                      {addDetailsOpen ? '收起连接详情' : '查看连接详情'}
                    </button>
                    <SmoothCurtain open={addDetailsOpen}>
                      <dl className="profile-facts builtin-preview">
                        <div>
                          <dt>显示名</dt>
                          <dd>{setup.displayName}</dd>
                        </div>
                        <div>
                          <dt>接口地址</dt>
                          <dd>
                            <code>
                              {providerBaseUrlText({
                                baseUrl: setup.baseUrl,
                                catalogProviderId: setup.id
                              })}
                            </code>
                          </dd>
                        </div>
                        <div>
                          <dt>协议</dt>
                          <dd>
                            {providerProtocolText({
                              protocol: setup.protocol,
                              catalogProviderId: setup.id
                            })}
                          </dd>
                        </div>
                        <div>
                          <dt>模型目录</dt>
                          <dd>
                            <code>
                              {isAggregateModelProvider({ catalogProviderId: setup.id })
                                ? `${setup.models.length} 个模型，各自带协议与地址`
                                : setup.models.map((model) => model.id).join('、')}
                            </code>
                          </dd>
                        </div>
                        <div>
                          <dt>Provider ID</dt>
                          <dd>
                            <code>
                              保存后分配：{setup.id}、{setup.id}-2 …（唯一且不可改）
                            </code>
                          </dd>
                        </div>
                      </dl>
                    </SmoothCurtain>
                  </div>
                )}

                {formError === null ? null : (
                  <p className="field-error" role="alert">
                    {formError}
                  </p>
                )}

                <div className="settings-actions">
                  <StatefulButton
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => void onAdd()}
                  >
                    保存提供商
                  </StatefulButton>
                </div>
              </div>
            ) : (
              <CustomProviderForm
                existingProviderKeys={overview.providers.map(
                  (provider) => provider.providerKey
                )}
                refresh={refresh}
                onSaved={() => setAddOpen(false)}
              />
            )}
          </div>
        </SmoothCurtain>
      </div>
    </section>
  )
}
