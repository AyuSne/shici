import { useState } from 'react'
import type { SettingsOverview } from '../../../shared/settings'
import { THEME_PREFERENCES, type ThemePreference } from '../../../shared/types'
import { saveTheme } from '../api'
import { failureText } from '../errors'
import { setThemePreference } from '../theme'
import { themeText } from './format'

/**
 * 三档主题各自的图样与一句用途。键取自共享偏好清单，
 * 以后新增一档时这里会编译报错，不会漏掉一张卡。
 */
const THEME_COPY: Record<ThemePreference, { title: string; hint: string }> = {
  light: { title: '浅色暖纸', hint: '日间专注阅读' },
  dark: { title: '深色暖墨', hint: '夜间低眩光' },
  system: { title: '跟随系统', hint: '随 Windows 切换' }
}

/** 外观：浅色暖纸 / 深色暖墨 / 跟随系统，选了立刻生效并记住。 */
export function AppearanceSection({
  overview,
  onChange,
  notify
}: {
  overview: SettingsOverview
  onChange: (overview: SettingsOverview) => void
  notify: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)

  async function choose(theme: ThemePreference): Promise<void> {
    if (busy || overview.theme === theme) {
      return
    }
    setBusy(true)
    try {
      const result = await saveTheme(theme)
      if (!result.saved) {
        notify('主题没有保存')
        return
      }
      setThemePreference(result.theme)
      onChange({ ...overview, theme: result.theme })
      notify(`已切换到${themeText(result.theme)}`)
    } catch (caught) {
      notify(failureText(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section" aria-labelledby="settings-appearance-title">
      <h2 id="settings-appearance-title">外观</h2>
      <p className="settings-desc">
        浅色取温润暖纸与暖石底盘，深色取低眩光暖炭灰；两套都靠三层色阶与轻投影分空间。
      </p>

      <div className="theme-grid" role="group" aria-label="主题">
        {THEME_PREFERENCES.map((theme) => {
          const copy = THEME_COPY[theme]
          return (
            <button
              key={theme}
              type="button"
              className="theme-card"
              aria-pressed={overview.theme === theme}
              disabled={busy}
              onClick={() => void choose(theme)}
            >
              <span className="theme-card-preview" data-theme-preview={theme} aria-hidden="true">
                <span className="theme-card-preview-panel" />
              </span>
              <span className="theme-card-text">
                <span className="theme-card-title">{copy.title}</span>
                <span className="theme-card-hint">{copy.hint}</span>
              </span>
            </button>
          )
        })}
      </div>

      <p className="settings-hint">
        跟随系统时，界面与窗口顶边会随 Windows 的浅色或深色设置一起切换。
      </p>
    </section>
  )
}
