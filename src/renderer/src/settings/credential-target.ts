import type { ProviderAuthMode, ProviderProtocol } from '../../../shared/model-providers'
import type { ProviderCredentialDraft } from '../../../shared/provider-credentials'
import { normalizeServiceAddress } from '../../../shared/service-address'

/**
 * 「输入框里的密钥属于谁」的唯一判断处。
 *
 * 一个连接目标由厂商 / Provider ID（owner）、协议、实际服务地址、密钥来源
 * （环境模式下还有变量名）决定；编辑已有服务时，已保存的地址也参与目标键
 * （同一地址是原目标，新地址就是需要重新确认的目的地）。任何一项变化，旧候选、
 * 旧校验反馈和不再适用的未保存密钥都必须立即失效；切回旧目标也不会把已清掉
 * 的值带回来。
 *
 * 这里只放可比较的目标形状与纯函数，不放任何密钥内容：明文密钥只活在
 * 凭据编辑器的输入值里，不进入目标键、日志或持久草稿。
 */
export type ConnectionTarget = {
  /** 内置目录身份、已存在的 Provider ID，或新建时填的 Provider ID。 */
  owner: string
  protocol: ProviderProtocol | string | null
  baseUrl: string | null
  authMode: ProviderAuthMode
  envVar?: string | null
  /** 已保存的旧地址；只有编辑已有服务时才传。 */
  savedBaseUrl?: string | null
}

export function connectionTargetKey(target: ConnectionTarget): string {
  return [
    target.owner,
    target.protocol ?? '',
    normalizeServiceAddress(target.baseUrl),
    normalizeServiceAddress(target.savedBaseUrl ?? ''),
    target.authMode,
    // 本机模式里环境变量名只是以后切换时带出的备用值，不决定眼前的凭据。
    target.authMode === 'env' ? (target.envVar ?? '').trim() : ''
  ].join('\n')
}

/** 切换目标后的下一步提示：一定要点名新目标。 */
export function credentialSwitchHint(
  displayName: string,
  authMode: ProviderAuthMode
): string {
  return authMode === 'env'
    ? `已切换到 ${displayName}，请填写它的环境变量名。`
    : `已切换到 ${displayName}，请填写它的 API 密钥。`
}

/** 目标变了时清掉旧目标的未保存密钥；已经为空就原样返回，避免无谓重渲染。 */
export function clearUnsavedApiKey(
  draft: ProviderCredentialDraft
): ProviderCredentialDraft {
  return draft.apiKey === '' ? draft : { ...draft, apiKey: '' }
}

/**
 * 选择另一档密钥来源：清掉这一档未保存的密钥，并作废此前所有待确认动作。
 * 同一档再次点击保持原值，不误清用户正在输入的内容。
 */
export function switchCredentialAuthMode(
  draft: ProviderCredentialDraft,
  authMode: ProviderAuthMode
): ProviderCredentialDraft {
  if (draft.authMode === authMode) {
    return draft
  }
  return {
    ...clearUnsavedApiKey(draft),
    authMode,
    confirmClearStored: false
  }
}
