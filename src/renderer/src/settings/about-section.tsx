import type { SettingsOverview } from '../../../shared/settings'

/**
 * MIT 许可正文直接印在「关于」里：图标是随包内联的，许可也得随包带着走，
 * 不能只指向仓库里的一个文件——装好的机器上谁也翻不到那个路径。
 */
function LobehubLicenseText() {
  return (
    <details className="settings-license">
      <summary>随包开源许可</summary>
      <p className="settings-license-copyright">
        LobeHub Icons · Copyright (c) 2023 LobeHub
      </p>
      <p className="settings-license-body">
        Permission is hereby granted, free of charge, to any person obtaining a copy of this
        software and associated documentation files (the &quot;Software&quot;), to deal in the
        Software without restriction, including without limitation the rights to use, copy,
        modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
        to permit persons to whom the Software is furnished to do so, subject to the following
        conditions:
      </p>
      <p className="settings-license-body">
        The above copyright notice and this permission notice shall be included in all copies or
        substantial portions of the Software.
      </p>
      <p className="settings-license-body">
        THE SOFTWARE IS PROVIDED &quot;AS IS&quot;, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
        IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
        PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
        HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
        CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
        THE USE OR OTHER DEALINGS IN THE SOFTWARE.
      </p>
    </details>
  )
}

/** 关于：版本、词典版权、随包字体与官方厂商图标的许可归属。 */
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
        英文衬线字体 Source Serif 4（Copyright 2014–2023 Adobe，SIL Open Font License 1.1）随包离线分发，不联网请求；OFL 全文见随包 licenses/LICENSE-SOURCE-SERIF-4.md。
      </p>
      <p className="settings-hint">
        模型提供商的单色品牌图标来自 @lobehub/icons-static-svg（MIT License）与 OpenCode 官方标识，
        以矢量形式离线内联，不从网络加载，也不请求任何外链；商标归各家厂商所有。
      </p>
      <LobehubLicenseText />
    </section>
  )
}
