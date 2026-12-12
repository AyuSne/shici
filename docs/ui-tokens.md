# 界面 token 表

更新日期：2026-12-03（最佳融合版）。实现直接照抄本表；视觉与交互基准为 `docs/prototypes/shici-final-blend-prototype.html`（`5da89e2`），并按 WCAG ≥ 4.5:1 校准。

## 1. 颜色

对比度是对着同列的底色实测的（WCAG 公式，不四舍五入）。所有承载信息的文字与 12px 以上文本一律 ≥ 4.5:1。

### 三层表面色阶与墨色

| 语义 | 浅色 | 深色 | 用途 |
| --- | --- | --- | --- |
| `--bg-chassis` | `#EBE7E0` | `#0F0F11` | 顶部 32px 纯底盘拖动条、左侧全局栏（L 型底盘） |
| `--bg-canvas` | `#FAF9F5` | `#17171A` | 四圆角（14px）内嵌工作画布底 |
| `--bg-elevated` | `#FFFFFF` | `#202024` | 卡片、输入框、侧栏选中白底胶囊 |
| `--bg-subtle` | `#F2EFE9` | `#1C1C20` | 次级衬底、分段底座、摘录底 |
| `--bg-popover` | `rgba(255, 255, 253, 0.96)` | `rgba(34, 34, 39, 0.96)` | 高不透明浮卡、自绘下拉、抽屉、搜索弹层 |
| `--ink` | `#1B1A17` | `#EEEAE1` | 正文与标题（在画布上 16.52 / 14.90） |
| `--ink-2` | `#635F56` | `#A39E95` | 次级文字、出处行、计数、提示（在底盘与画布上均 ≥ 5.16:1） |
| `--ink-3` | `#969186` | `#6D6961` | 禁用态、占位符；**严禁承载信息** |
| `--accent` | `#955612` | `#E2AA4E` | 已收集、钉住、强调（在底盘/画布/浮起面板上均 ≥ 4.71:1） |
| `--blue` | `#2A5CA5` | `#7FA9EC` | 稍后看（≥ 5.37:1） |
| `--danger` | `#B83D27` | `#E6826B` | 丢弃、停止、错误标题（≥ 4.56:1） |
| `--success` | `#21734C` | `#5AC490` | 在线/离线点、连接已验证（≥ 4.71:1） |

### 兼容语义别名（页面迁移期间共用）

| 语义 | 浅色 | 深色 | 对应/用途 |
| --- | --- | --- | --- |
| `--paper` | `#FAF9F5` | `#17171A` | 等同 `--bg-canvas` |
| `--panel` | `#FFFFFF` | `#202024` | 等同 `--bg-elevated` |
| `--sunken` | `#F2EFE9` | `#1C1C20` | 等同 `--bg-subtle` |
| `--amber` | `#955612` | `#E2AA4E` | 等同 `--accent` |
| `--amber-underline` | `#8A6A28` | `#C9A15A` | 已收集的虚线下划线（4.78 / 7.44） |
| `--bed-select` | `#F2E4BE` | `#4A3B1E` | 本次选中（上写 `--ink`：13.77 / 9.04） |
| `--bed-pin` | `#FBF2DC` | `#332A15` | 钉住标签、钉板卡（上写 `--accent`：5.21 / 6.81） |
| `--line-pin` | `#E3D3AE` | `#5A4A2A` | 钉住卡片描边 |
| `--danger-bed` | `#FDF4EE` | `#2E1F1A` | 错误块底（上写 `--danger`：5.18 / 5.85） |
| `--rule` | `#E6E0D0` | `#33322D` | 分隔线与兼容边框 |
| `--hover` | `#F3EEE1` | `#2A2A26` | 兼容悬停底 |

规则：

- 琥珀只做强调与小面积文字，**不做大段正文色**；要更亮就换 `--ink`，不要调琥珀。
- 提示、计数、脚注、副标题一律使用 `--ink-2`（严禁使用 `--ink-3` 承载信息）。
- 词状态三色固定：已收集 `--accent` + 下划线 `--amber-underline`、稍后看 `--blue`、本次选中 `--bed-select`。
- 深色不用纯黑，`--bg-chassis` 用 `#0F0F11`，`--bg-canvas` 用 `#17171A`。

### 设置页主题预览常量

外观分区的三张选择卡要同时展示两套主题，所以这几项**不随当前主题切换**（定义在 `:root`，深色下也保持不变），数值就是上面两列的纸面/面板/强调色：

| 语义 | 浅色纸样 | 深色纸样 | 用途 |
| --- | --- | --- | --- |
| `--preview-paper-*` | `#FAF9F5` | `#17171A` | 预览卡的纸面底 |
| `--preview-panel-*` | `#FFFFFF` | `#202024` | 预览卡里那块浮起面板 |
| `--preview-accent-*` | `#955612` | `#E2AA4E` | 预览卡的书签线 |
| `--preview-edge-*` | `rgba(27, 26, 23, 0.14)` | `rgba(246, 241, 231, 0.18)` | 预览卡自身描边 |

```css
:root {
  --bg-chassis: #EBE7E0;  --bg-canvas: #FAF9F5;  --bg-elevated: #FFFFFF;  --bg-subtle: #F2EFE9;
  --ink: #1B1A17;         --ink-2: #635F56;      --ink-3: #969186;
  --accent: #955612;      --blue: #2A5CA5;       --danger: #B83D27;       --success: #21734C;
  --bg-popover: rgba(255, 255, 253, 0.96);
}
[data-theme="dark"] {
  --bg-chassis: #0F0F11;  --bg-canvas: #17171A;  --bg-elevated: #202024;  --bg-subtle: #1C1C20;
  --ink: #EEEAE1;         --ink-2: #A39E95;      --ink-3: #6D6961;
  --accent: #E2AA4E;      --blue: #7FA9EC;       --danger: #E6826B;       --success: #5AC490;
  --bg-popover: rgba(34, 34, 39, 0.96);
}
```

## 2. 字体与随包许可

| 场景 | 字体栈 |
| --- | --- |
| 英文阅读正文、英文词头、英文原句（`--font-serif`） | `"Source Serif 4", Georgia, "Microsoft YaHei UI", sans-serif` |
| 界面、中文标题与全部 UI 控件（`--font-ui`） | `"Inter", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif` |
| 等宽代码 / ID（`--font-mono`） | `"Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace` |

- `Source Serif 4`（Adobe，SIL Open Font License 1.1）随包离线内置 `latin` 与 `latin-ext` 可变 `.woff2`（常规 `400..700` 与斜体 `400..600`）于 `src/renderer/src/assets/fonts/`，许可全文随包分发于 `licenses/LICENSE-SOURCE-SERIF-4.md`（构建时进 `out/renderer/assets`、打包时进 `resources/licenses`），不联网请求、不依赖系统预装。
- 中文标题、中文界面与全部 UI 控件严格统一无衬线（`--font-ui`），彻底消除 Windows 老宋体（SimSun）混排；中文最小 12px。
- 英文回退栈避免尾部裸写 `serif`，防止混排中文字符在 Windows 回退到宋体。

## 3. 字号与行高

阅读（四档字号、三档行距，记住用户选择）：

| 档位 | 值 |
| --- | --- |
| 字号 | 16 / 18 / **20** / 22 px |
| 行高 | 1.6 / **1.8** / 2.0 |

行列宽 620px；段间距 1em；英文首行不缩进；中文长段落行高 1.75；两端对齐关闭。

界面梯度：

| 角色 | 字号 / 行高 | 用途 |
| --- | --- | --- |
| caption | 12 / 16 | 出处行、角标、提示 |
| small | 13 / 18 | 次级按钮、列表副标题 |
| body | 14 / 20 | 界面正文 |
| chat | 15 / 27 | 对话正文 |
| section | 16 / 24 | 小标题 |
| title | 20 / 28 | 页内标题 |
| display | 23 / 32 | 页面主标题 |
| headword | 32 / 38 | 词条页中栏英文词头（Source Serif 4，字距 −0.015em） |

## 4. 间距、圆角与阴影

- 间距：4 / 8 / 12 / 16 / 24 / 32 / 48。
- 圆角：小控件 `8px`（`--r-sm`）、卡片/输入 `12px`（`--r-md`）、内嵌工作画布与弹层/抽屉 `14px`（`--r-lg`）、胶囊 `999px`。
- 阴影：`--shadow-xs`、`--shadow-sm`、`--shadow-canvas`、`--shadow-md`、`--shadow-lg` + `--highlight-top` 顶边微高光；优先以三层表面色阶与轻投影区分空间，减少满屏 1px 边框。

## 5. 外壳、布局与状态

- 顶部拖动条高度 `--titlebar-height: 32px`（无文字、无底线），主进程 `titleBarOverlay` 高度对齐 `32px`，背景按解析后主题与表面（`'chassis'` 底盘色 vs `'canvas'` 纸面画布色）实时同步。
- 左侧全局栏：展开 `222px`，收起 `58px` 图标轨，阅读专注模式 `0`（画布铺满、顶边切 `'canvas'` 表面），外围 L 型底盘配合右/下 `8px` 衬距托起 `14px` 圆角内嵌工作画布。

| 场景 | 尺寸 |
| --- | --- |
| 阅读正文列 | 最多 620（侧栏占用后按可用宽度收窄，不低于 540） |
| 对话列 | 760 |
| 线程栏 | 236 |
| 钉板抽屉 | 336（收起 44） |
| 管理页三栏 | 240 / 1fr / 320 |
| 设置页单栏 | 最多 720，顶部滑动分段胶囊 + 舒展画布（无二级左侧栏） |
| 厂商图标网格 | 3×3，≤900px 折成 2 列 |
| 页边栏（阅读注文） | 200，≥1000px 显示 |
| 阅读抽屉（题目 / 轻问 / 原卷对照） | 348，舞台 ≥1050 时正文整列左移 152 |
| 首页双栏 | 左 1.38fr / 右 minmax(280px, 1fr) |

断点：<1100px 管理页收成两栏（右栏改抽屉）；<1000px 阅读页的页边注改为行内展开、首页双栏折单栏；<900px 线程栏改抽屉、设置页顶部分段与厂商网格折行。轻问抽屉打开且视口 `<1440px` 时，展开的侧栏临时收为 `58px` 图标轨（纯内存让位，不改写持久化偏好）；阅读浮卡在视口 `<1550px` 时临时收起页边眉批，正文列仍为 620。

- 悬停：优先使用 `--bg-hover` / `--hover`，轻微提升对比或加深描边。
- 焦点：`outline: 2px solid var(--accent); outline-offset: 2px`，不用默认蓝框。
- 禁用：`color: var(--ink-3)`，不加透明度，避免对比度二次衰减。
- 深色下所有 `<img>` 不加滤镜，图标使用 `currentColor`。

## 6. 动效规范

- 两条统一曲线：`--ease-fluid: cubic-bezier(0.22, 1, 0.36, 1)`、`--ease-spring: cubic-bezier(0.24, 1.14, 0.36, 1)`。
- 四档统一节奏：`--dur-micro: 120ms`、`--dur-fast: 170ms`、`--dur-normal: 240ms`、`--dur-smooth: 320ms`。
- 6 个统一原语：`SlidingIndicator`（FLIP 共享元素弹簧滑块）、`SymmetricOverlay`（挂载/退场对称浮层）、`SlideDrawer`（纯 `transform + opacity` 可打断右侧抽屉）、`SmoothCurtain`（`grid-template-rows: 0fr ↔ 1fr` 平滑拉帘）、`StatefulButton`（按压微缩 `0.975` 与原地加载/对勾反馈）、`SymmetricToast`（顶部居中对称进退场 + 5 秒倒计时与撤销）；另设 `.stage-enter` 页面上浮淡入（`220ms --ease-fluid backwards`，内容就绪后触发并避开 `position: fixed` 浮层）。
- 严格遵守 `@media (prefers-reduced-motion: reduce)` 全站动效归零（含 JS 退场延时）。
