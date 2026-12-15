import { describe, expect, it } from 'vitest'
import { needsStoredCredentialReuseConfirmation } from './provider-credentials'

describe('needsStoredCredentialReuseConfirmation', () => {
  const reuse = {
    savedBaseUrl: 'https://api.deepseek.com',
    nextBaseUrl: 'https://relay.example.com/v1',
    savedAuthMode: 'stored' as const,
    hasStoredCiphertext: true,
    authMode: 'stored' as const,
    apiKey: ''
  }

  it('已存本机密钥被带到新地址且没有新输入密钥时必须确认', () => {
    expect(needsStoredCredentialReuseConfirmation(reuse)).toBe(true)
    expect(
      needsStoredCredentialReuseConfirmation({
        ...reuse,
        nextBaseUrl: 'https://api.deepseek.com/'
      })
    ).toBe(false)
    expect(
      needsStoredCredentialReuseConfirmation({
        ...reuse,
        nextBaseUrl: 'https://relay.example.com/v1/'
      })
    ).toBe(true)
  })

  it('同一个地址（忽略无害差异）不需要确认', () => {
    expect(
      needsStoredCredentialReuseConfirmation({
        ...reuse,
        nextBaseUrl: 'HTTPS://API.DEEPSEEK.COM/'
      })
    ).toBe(false)
  })

  it('在表单里填了新密钥就不算复用已存凭据', () => {
    expect(
      needsStoredCredentialReuseConfirmation({ ...reuse, apiKey: 'sk-new-synthetic-0001' })
    ).toBe(false)
    expect(needsStoredCredentialReuseConfirmation({ ...reuse, apiKey: '   ' })).toBe(true)
  })

  it('环境变量来源或缺密文时没有可复用的已存密钥', () => {
    expect(needsStoredCredentialReuseConfirmation({ ...reuse, authMode: 'env' })).toBe(false)
    expect(
      needsStoredCredentialReuseConfirmation({ ...reuse, savedAuthMode: 'env' })
    ).toBe(false)
    expect(
      needsStoredCredentialReuseConfirmation({ ...reuse, hasStoredCiphertext: false })
    ).toBe(false)
  })
})
