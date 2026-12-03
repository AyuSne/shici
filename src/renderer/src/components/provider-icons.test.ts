import { describe, expect, test } from 'vitest'
import { BUILTIN_PROVIDER_IDS, type BuiltinProviderId } from '../../../shared/model-builtin'
import {
  BUILTIN_PROVIDER_GLYPHS,
  CUSTOM_PROVIDER_GLYPH,
  PROVIDER_ICON_IDS,
  isProviderIconId,
  providerGlyph,
  providerIconIdFor,
  type ProviderGlyph
} from './provider-icons'

/**
 * 图标契约：设置页的 3×3 厂商网格与已配置卡片都按 `BuiltinProviderId` 取图标。
 * 以后增减内置厂商时，这里先红：不允许出现「目录里有这家、界面上却没有图标」的空洞。
 */
describe('提供商官方单色图标契约', () => {
  test('9 家内置提供商逐家都有非空官方矢量，一家不缺', () => {
    expect(BUILTIN_PROVIDER_IDS).toHaveLength(9)
    for (const id of BUILTIN_PROVIDER_IDS) {
      const glyph = BUILTIN_PROVIDER_GLYPHS[id]
      expect(glyph, `${id} 缺少官方图标`).toBeDefined()
      expect(glyph.paths.length, `${id} 没有矢量路径`).toBeGreaterThan(0)
      for (const path of glyph.paths) {
        expect(path.trim().length, `${id} 有空白路径`).toBeGreaterThan(0)
      }
    }
  })

  test('图标表不含目录之外的厂商，覆盖范围与 BuiltinProviderId 完全一致', () => {
    expect(new Set(Object.keys(BUILTIN_PROVIDER_GLYPHS))).toEqual(new Set(BUILTIN_PROVIDER_IDS))
  })

  test('每个图标统一 24×24 视框、单色填充，深浅色由 currentColor 自适应', () => {
    const glyphs: ProviderGlyph[] = [
      ...Object.values(BUILTIN_PROVIDER_GLYPHS),
      CUSTOM_PROVIDER_GLYPH
    ]
    for (const glyph of glyphs) {
      expect(glyph.viewBox).toBe('0 0 24 24')
      expect(glyph.paths.length).toBeGreaterThan(0)
    }
    // 官方品牌标记一律填充；只有自定义接口图标是描边画法。
    for (const id of BUILTIN_PROVIDER_IDS) {
      expect(BUILTIN_PROVIDER_GLYPHS[id].stroked, `${id} 不应是描边图标`).toBeUndefined()
    }
    expect(CUSTOM_PROVIDER_GLYPH.stroked).toBe(true)
  })

  test('图标 ID 覆盖 9 家内置加上自定义，且能回落到通用图标', () => {
    expect(PROVIDER_ICON_IDS).toHaveLength(10)
    expect(PROVIDER_ICON_IDS).toContain('custom')
    for (const id of BUILTIN_PROVIDER_IDS) {
      expect(isProviderIconId(id)).toBe(true)
      expect(providerGlyph(id)).toBe(BUILTIN_PROVIDER_GLYPHS[id])
    }
    expect(isProviderIconId('custom')).toBe(true)
    expect(isProviderIconId('unknown-vendor')).toBe(false)
    expect(providerGlyph('custom')).toBe(CUSTOM_PROVIDER_GLYPH)
  })

  test('已配置卡片按目录身份取图标：自定义与未知身份走通用接口图标', () => {
    const cases: [BuiltinProviderId, ReturnType<typeof providerIconIdFor>][] =
      BUILTIN_PROVIDER_IDS.map((id) => [id, id])
    for (const [catalogProviderId, expected] of cases) {
      expect(providerIconIdFor({ source: 'builtin', catalogProviderId })).toBe(expected)
    }
    expect(providerIconIdFor({ source: 'custom', catalogProviderId: null })).toBe('custom')
    expect(providerIconIdFor({ source: 'custom', catalogProviderId: 'deepseek' })).toBe('custom')
    expect(providerIconIdFor({ source: 'builtin', catalogProviderId: null })).toBe('custom')
    expect(providerIconIdFor({ source: 'builtin', catalogProviderId: 'legacy-profile' })).toBe(
      'custom'
    )
  })
})
