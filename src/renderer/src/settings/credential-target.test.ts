import { describe, expect, it } from 'vitest'
import { emptyCredentialDraft } from './credential-editor'
import {
  clearUnsavedApiKey,
  connectionTargetKey,
  credentialSwitchHint,
  switchCredentialAuthMode,
  type ConnectionTarget
} from './credential-target'

const deepSeek: ConnectionTarget = {
  owner: 'deepseek',
  protocol: 'openai-completions',
  baseUrl: 'https://api.deepseek.com',
  authMode: 'stored',
  envVar: 'DEEPSEEK_API_KEY'
}

describe('连接目标键', () => {
  it('厂商 / Provider ID / 协议 / 实际地址 / 密钥来源任何一项变化都是新目标', () => {
    const variants: ConnectionTarget[] = [
      { ...deepSeek, owner: 'kimi' },
      { ...deepSeek, protocol: 'openai-responses' },
      { ...deepSeek, baseUrl: 'https://relay.example.com/v1' },
      { ...deepSeek, authMode: 'env' }
    ]
    for (const variant of variants) {
      expect(connectionTargetKey(variant)).not.toBe(connectionTargetKey(deepSeek))
    }
  })

  it('编辑已有服务时，已保存地址参与目标键：换到新地址就是新目标', () => {
    const saved = { ...deepSeek, savedBaseUrl: 'https://api.deepseek.com' }
    expect(connectionTargetKey(saved)).not.toBe(
      connectionTargetKey({ ...saved, baseUrl: 'https://relay.example.com/v1' })
    )
  })

  it('本机模式里环境变量备用名不参与比较；环境模式下它决定实际凭据', () => {
    expect(
      connectionTargetKey({ ...deepSeek, envVar: 'OTHER_FALLBACK_NAME' })
    ).toBe(connectionTargetKey(deepSeek))
    const envTarget: ConnectionTarget = { ...deepSeek, authMode: 'env' }
    expect(
      connectionTargetKey({ ...envTarget, envVar: 'OTHER_ENV_NAME' })
    ).not.toBe(connectionTargetKey(envTarget))
  })

  it('地址只差无害写法和末尾斜杠仍算同一个目标', () => {
    expect(
      connectionTargetKey({ ...deepSeek, baseUrl: '  https://API.deepseek.com/  ' })
    ).toBe(connectionTargetKey(deepSeek))
  })

  it('还没填完的非法地址不会抛错，按去空白原文比较', () => {
    expect(connectionTargetKey({ ...deepSeek, baseUrl: ' relay.example.com/v1 ' })).toContain(
      'relay.example.com/v1'
    )
    expect(
      connectionTargetKey({ ...deepSeek, baseUrl: '' })
    ).toBe(connectionTargetKey({ ...deepSeek, baseUrl: '   ' }))
  })
})

describe('目标切换提示', () => {
  it('点名新目标并说清下一步；本机与环境变量各有对应提示', () => {
    expect(credentialSwitchHint('Kimi', 'stored')).toBe('已切换到 Kimi，请填写它的 API 密钥。')
    const env = credentialSwitchHint('Kimi', 'env')
    expect(env).toContain('Kimi')
    expect(env).toContain('环境变量')
    expect(env).not.toContain('API 密钥')
  })
})

describe('clearUnsavedApiKey 与 switchCredentialAuthMode', () => {
  it('只清密钥，其他来源字段原样保留；密钥已空时返回原对象', () => {
    const withKey = {
      ...emptyCredentialDraft({ authMode: 'stored', envVar: 'OLD_NAME' }),
      apiKey: 'sk-unsaved-synthetic-0001'
    }
    expect(clearUnsavedApiKey(withKey)).toEqual({
      authMode: 'stored',
      envVar: 'OLD_NAME',
      apiKey: '',
      confirmClearStored: false
    })
    expect(clearUnsavedApiKey(withKey)).not.toBe(withKey)
    const empty = clearUnsavedApiKey(withKey)
    expect(clearUnsavedApiKey(empty)).toBe(empty)
  })

  it('切换密钥来源时清空未保存的密钥并让旧确认失效', () => {
    const before = {
      ...emptyCredentialDraft({ authMode: 'stored', envVar: 'OLD_NAME' }),
      apiKey: 'sk-unsaved-synthetic-0001',
      confirmClearStored: true
    }
    const next = switchCredentialAuthMode(before, 'env')
    expect(next).toEqual({
      authMode: 'env',
      envVar: 'OLD_NAME',
      apiKey: '',
      confirmClearStored: false
    })
    // 切回本机也不会把刚才清掉的密钥带回来。
    expect(switchCredentialAuthMode(next, 'stored').apiKey).toBe('')
  })

  it('同一个来源不做变化，保留输入与状态', () => {
    const before = {
      ...emptyCredentialDraft({ authMode: 'stored' }),
      apiKey: 'sk-keep-synthetic-0002'
    }
    expect(switchCredentialAuthMode(before, 'stored')).toBe(before)
  })
})
