import { describe, expect, it } from 'vitest'
import { normalizeServiceAddress, sameServiceAddress } from './service-address'

describe('normalizeServiceAddress', () => {
  it('只抹掉不影响请求落点的差异：首尾空白、主机大小写、默认端口、末尾斜杠与 hash', () => {
    expect(normalizeServiceAddress('  HTTPS://Relay.Example.com:443/v1/  ')).toBe(
      'https://relay.example.com/v1'
    )
    expect(normalizeServiceAddress('https://relay.example.com/v1#section')).toBe(
      'https://relay.example.com/v1'
    )
    expect(normalizeServiceAddress('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')
  })

  it('协议、路径、查询串不同就是不同目的地', () => {
    expect(sameServiceAddress('https://relay.example.com/v1', 'http://relay.example.com/v1')).toBe(
      false
    )
    expect(
      sameServiceAddress('https://relay.example.com/v1', 'https://relay.example.com/v2')
    ).toBe(false)
    expect(
      sameServiceAddress('https://relay.example.com/v1?tenant=a', 'https://relay.example.com/v1?tenant=b')
    ).toBe(false)
    expect(
      sameServiceAddress(
        'https://relay.example.com/v1?tenant=a',
        'https://relay.example.com/v1/?tenant=a'
      )
    ).toBe(true)
  })

  it('空值归一为空串；还没填完的非法地址按去空白原文比较，不会抛错', () => {
    expect(normalizeServiceAddress(null)).toBe('')
    expect(normalizeServiceAddress(undefined)).toBe('')
    expect(normalizeServiceAddress('   ')).toBe('')
    expect(normalizeServiceAddress(' relay.example.com/v1 ')).toBe('relay.example.com/v1')
    expect(sameServiceAddress('relay.example.com/v1', 'relay.example.com/v1/')).toBe(false)
  })
})
