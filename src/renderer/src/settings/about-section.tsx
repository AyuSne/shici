import type { SettingsOverview } from '../../../shared/settings'

/** 关于：版本、词典版权与随包字体许可。 */
export function AboutSection({ overview }: { overview: SettingsOverview }) {
  return (
    <section className="settings-section" aria-labelledby="settings-about-title">
      <h2 id="settings-about-title">关于</h2>
      <p className="settings-desc">
        版本 {overview.appVersion}
      </p>
      <p className="settings-hint">
        词典数据来自 ECDICT（MIT License），版权归其作者所有。
      </p>
      <p className="settings-hint">
        英文衬线字体 Source Serif 4（Copyright 2014–2023 Adobe，SIL Open Font License 1.1）随包离线分发，许可全文见随包 LICENSE-SOURCE-SERIF-4.md。
      </p>
    </section>
  )
}
