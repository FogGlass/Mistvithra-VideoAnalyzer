---
version: alpha
name: Flight Deck
description: "A precise instrument over a dark stage: a near-black, violet-shadowed canvas holds one hairline hero visual and a huge tabular countdown, while a white sheet with 28pt corners rises over it carrying dense two-line rows. Colour means state only: a filled green, amber or red capsule glued to the time that matters; one soft violet marks the selected tab."
colors:
  primary: "#FFFFFF"
  accent: "#8E7CF8"
  light:
    canvas: "#F5F5F7"
    sheet: "#FFFFFF"
    hairline: "#E6E6EA"
    ink: "#111114"
    secondary: "#6B6B73"
    tertiary: "#A3A3AB"
    tab-well: "#ECECF0"
    state-ok: "#1DB954"
    state-caution: "#F5A623"
    state-alert: "#E5383B"
    state-info: "#2F7BF6"
    selected: "#8E7CF8"
  dark:
    canvas: "#1C1C1E"
    stage-shadow: "#262436"
    panel: "#2A2A2E"
    hairline: "#3A3A3F"
    ink: "#FFFFFF"
    secondary: "#B5B4C2"
    tertiary: "#77768A"
    tab-well: "#3A3A3F"
    state-ok: "#1DB954"
    state-caution: "#F5A623"
    state-alert: "#E5383B"
    state-info: "#2F7BF6"
    selected: "#8E7CF8"
typography:
  countdown: { fontFamily: SF Pro, fontSize: 52px, fontWeight: 700, lineHeight: 1.0, letterSpacing: -1.2px }
  figure: { fontFamily: SF Pro, fontSize: 48px, fontWeight: 700, lineHeight: 1.0, letterSpacing: -1.0px }
  title: { fontFamily: SF Pro, fontSize: 24px, fontWeight: 700, lineHeight: 1.15, letterSpacing: -0.4px }
  sheet-title: { fontFamily: SF Pro, fontSize: 18px, fontWeight: 700, lineHeight: 1.2, letterSpacing: -0.2px }
  row-value: { fontFamily: SF Pro, fontSize: 15px, fontWeight: 600, lineHeight: 1.2, letterSpacing: 0px }
  body: { fontFamily: SF Pro, fontSize: 14px, fontWeight: 400, lineHeight: 1.4, letterSpacing: 0px }
  meta: { fontFamily: SF Pro, fontSize: 12px, fontWeight: 500, lineHeight: 1.3, letterSpacing: 0px }
  eyebrow: { fontFamily: SF Pro, fontSize: 10px, fontWeight: 500, lineHeight: 1.2, letterSpacing: 0.6px }
  pill: { fontFamily: SF Pro, fontSize: 12px, fontWeight: 600, lineHeight: 1.0, letterSpacing: 0px }
  axis: { fontFamily: SF Pro, fontSize: 9px, fontWeight: 500, lineHeight: 1.0, letterSpacing: 0.3px }
  tab: { fontFamily: SF Pro, fontSize: 10px, fontWeight: 600, lineHeight: 1.0, letterSpacing: 0px }
rounded:
  block: 2px
  panel: 16px
  stat-panel: 18px
  sheet: 28px
  tab-bar: 9999px
  tab-well: 9999px
  pill: 9999px
  icon-button: 9999px
spacing:
  margin: 16px
  sheet-padding: 16px
  row-height: 52px
  panel-padding: 14px
  section-gap: 24px
  pill-height: 24px
  icon-button: 36px
  tab-height: 64px
---

## Project overrides (Windows 11 x64 — Video Analyzer)

> **效力顺序（高 → 低）**：用户最新明确要求 > 本 `Project overrides` > `packages/design-tokens/tokens.json`（及由其生成的 `dist/tokens.css`、`dist/tokens.ts`）> 下方原始移动端卡片。
> 下方 `DESIGN.md` 原文仅作 Stringers `flight-deck` 风格溯源；凡与本节冲突的尺寸、圆角、材质、组件形态、字体与配色，一律以本节和 `tokens.json` 为准。主程序、安装、更新、修复、卸载及 FFmpeg 管理界面只允许引用同一 Token 包，禁止在组件中散落硬编码 hex。

### O1. 平台与产品定位

- 目标平台仅为 **Windows 11 x64 桌面应用**（Tauri 2 + React + TypeScript + Apache ECharts）。借鉴 iOS `flight-deck` 的克制的层级、细线、仪器曲线和状态纪律，**不采用手机信息架构、触控尺寸或安全区规则**。
- 码率曲线是首屏唯一视觉中心。Chrome（窗口菜单/工具栏/状态栏）保持低存在感；不以装饰卡片、发光、渐变或玻璃拟态争夺注意力。

### O2. 窗口骨架（替代移动导航、Sheet 与 Tab Bar）

- 使用 **Windows 原生窗口边框与标题栏**（Tauri `decorations: true`）：保留系统最小化/最大化/关闭、Aero Snap、Snap Layouts、任务栏缩略图与辅助功能行为。
- 应用内固定骨架：
  - 菜单栏 `28px`（文件 / 编辑 / 视图 / 分析 / 工具 / 帮助，完整 Alt 助记键与快捷键提示）；
  - 工具栏 `40px`（打开、重载、流选择、PTS/DTS、采样桶宽、曲线切换、缩放复位、导出）；
  - 主体三栏：左侧导航 `208px`（可折叠至 `52px` 图标轨）｜中央曲线工作区 `minmax(0, 1fr)`｜右侧详情 Inspector `296px`（可折叠；窗口宽 `<1360px` 时默认折叠为按需展开面板，不挤压主曲线）；
  - 中央工作区自上而下：文件与容器摘要条 `40px` → 主曲线画布（弹性占满）→ 全局缩略时间轴 / dataZoom `30px` → 区间与时间控制条 `36px` → 码率摘要统计带 `64px`；
  - 底部状态栏 `26px`：左侧显示任务进度/状态文本与“取消”入口，中间显示鼠标所在时间/选区范围，右侧显示 FFmpeg 运行环境版本与就绪状态（点击进入 FFmpeg 管理弹窗）。
- **禁止**下方原文中的：底部 64pt 悬浮胶囊 Tab bar、28pt 上滑 Sheet（含 grabber）、safe-area inset、底部 `100pt` 内容留白、`28px` 大圆角浮层。侧栏、详情栏、曲线区之间只用 `1px` 分隔线分区，不互相套卡片。

### O3. 表面、材质与高度（去渐变、去光晕、去玻璃）

- 深色分析画布固定纯色 `#1C1C1E`，**取消 `#1C1C1E → #262436` 顶部紫色渐变**。浅色画布固定 `#F5F5F7`。
- 表面角色：`bg-canvas`（曲线主画布与窗口底色）、`bg-surface`（左/右栏）、`bg-panel`（弹窗、菜单、Tooltip 抬升层）、`bg-well`（分段控件槽、进度轨道）、`bg-hover` / `bg-active`（悬停与选中）。
- **禁止** `backdrop-filter`、毛玻璃、背景模糊、霓虹光晕、曲线外发光。曲线默认**不画面积填充**；用户开启填充时也只允许纯色低透明度（暗色 `8%`、浅色 `6%`），严禁渐变填充。
- 阴影只出现在菜单、Popover、Modal、Toast 和拖拽浮层（使用 `shadow.popover` / `shadow.modal`）。工作面板、统计带、列表、按钮一律无投影。
- 取消“live dot 24pt glow”，状态点改为 `8px` 实心圆 + `2px` 容器底色外圈（需要强调时加 `1px` 同色描边，不用 blur）。

### O4. 圆角阶梯（覆盖 block/panel/stat-panel/sheet/tab-bar）

- 全局圆角只取以下值：`none=0px`、`xs=2px`（柱条、刻度块、紧凑标签）、`sm=4px`（按钮、输入框、下拉框、Tooltip、分段控件）、`md=6px`（Modal、菜单、Popover 容器）、`lg=8px`（独立安装器主面板外框上限）。
- `full=9999px` **只允许**用于状态圆点。按钮、导航项、Tab、筛选标签均不使用胶囊造型；分段控件选中态用 `#2A2A2E`→浅灰/深灰槽内抬升块 + 1px 描边，不用紫色胶囊填充。

### O5. 字体、字号与中文排版

- 字体族（Windows 优先，随包可选开源等宽字体，不依赖 macOS）：
  - UI：`"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif`
  - 数据/时间戳/路径/机器码：`"Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`
- 所有时间、码率、字节、包数、PTS/DTS、百分比与表格数值列启用 `font-variant-numeric: tabular-nums` 并右对齐。
- 桌面字号阶梯（替代移动版 52pt 倒计时和 9pt 坐标轴）：
  - `11px`：坐标轴刻度、状态栏、紧凑徽标、字段 eyebrow；
  - `12px`：次级说明、表格次行、快捷键提示、按钮小号；
  - `13px`：默认正文、菜单、表格主行、常规按钮（UI 主字号）；
  - `14px`：分区标题、Inspector 重点值；
  - `16px`：面板/弹窗标题；
  - `20px`：独立窗口（安装/卸载）页面标题；
  - `22–24px`：摘要统计带核心数值。每屏最多一个 `28px` 主读数（仅在无摘要带时选用），不用 `52px` 巨型数字挤压曲线。
- 字重只用 `400 / 500 / 600`；取消 `700/800` 大面积粗标题。行高：单行控件 `1.2`、正文与表格 `1.4`、说明段落 `1.5`。
- **中文规则**：中文不转大写、不加宽字距（`letter-spacing: 0`），标题直接左对齐并使用简洁中文标点；仅 Latin 代号（如 `HEVC`、`GOP`、`PTS`）保留大写。禁止“标题上方必叠一行 eyebrow”的机械模板——有实际分组语义时才放 11px 分组标签。

### O6. 颜色、强调色与对比度（强制可访问性）

- 结构色沿用 `flight-deck` 中性骨架：dark canvas `#1C1C1E` / panel `#2A2A2E` / hairline `#3A3A3F`；light canvas `#F5F5F7` / surface `#FFFFFF` / hairline `#E6E6EA`。
- `text-secondary`：dark `#B5B4C2`、light **`#606068`**（原卡 `#6B6B73` 在浅选中槽上不足 4.5:1，微调后含选中态 `bg-active` 在内的所有表面均 ≥4.8:1）；dark `bg-active` 定为 `#313137` 以容纳 tertiary 文字对比度。
- **覆盖原卡 `text-tertiary`**：dark 由 `#77768A` 提升为 **`#A0A0AE`**，light 由 `#A3A3AB` 加深为 **`#62626B`**。原卡的 tertiary 值降级为 `text-disabled`，只允许用于不可交互的 disabled 控件。
- 输入框边框使用独立 `border-input`（dark `#7C7C8A`、light `#7A7A86`），保证控件边界对背景 ≥3:1；装饰性分隔线用 `border-hairline`。
- `accent-selection` 仍只表达“选中 / 当前焦点 / 键盘焦点环”，不承担主按钮大面积填充：
  - dark：主强调 `#8E7CF8`，强调文字 `#C9C0FF`；light：图形强调与进度填充 `#5B49D6`，强调文字 `#5B49D6`。
  - 主按钮采用**中性反转实心键**（dark 底 `#F2F2F4` / 字 `#151518`；light 底 `#1C1C1E` / 字 `#FFFFFF`），次按钮用 1px 边框幽灵按钮。这样不会出现白字压在浅紫胶囊上对比度不足的问题。
  - 键盘 `:focus-visible` 统一 `2px solid accent-border` + `1px` offset，永不移除焦点提示。
- 状态色区分“图形/徽标色”和“实心填充”：默认状态徽标用低饱和同色淡底 + 状态色文字（对比度 ≥4.5:1）。浅色主题的状态文字/图标使用加深变体（OK `#137A3A`、Caution `#9A5B00`、Alert `#C81E24`、Info `#1D63D8`）；深色使用 `#3ED598`、`#F5A623`、`#FF7070`、`#6AA8FF`。
- 红色保留给 Alert / 危险不可逆确认，选中态使用紫色，避免“错误红”和“选中紫”语义混淆。破坏性强确认按钮使用深红实心 `#B4232A` + 白字。

### O7. 图表视觉与数据口径（码率曲线核心规范）

- 曲线配色与形态（三条曲线同时开启也必须一眼区分）：
  - **视频流码率**：dark `#5B9DFF` / light `#1768D1`，实线 `2px`，默认开启；
  - **音频流码率**：dark `#3ECFBE` / light `#0E8A7D`，虚线 `[4,3]` `1.75px`（线型双重编码，色觉异常或重叠时可辨），默认开启但可单独隐藏；因 128 kbps 与 20–40 Mbps 视频量级相差两个数量级，默认放在主图下方**独立 `kbps` 泳道**（十字线与缩放/平移双向联动），纵轴只标 `0` 与上限两个刻度避免标签重叠，泳道角标置于泳道内左上角；隐藏音频曲线时泳道收起，主图自动扩展；
  - **合计码率（所选流数据包之和）**：dark `#F0F0F3` / light `#26262B`，中性色**短虚线 `[3,3]` `1.75px`**，**默认关闭**（因合计仅比视频高约 0.13 Mbps，默认同时画白实线会完全遮住蓝色视频主线），点击图例/`T` 一键开启，开启后亦保持视频蓝线层级在上；
  - 峰值标记：Caution 色菱形/圆点 + 简洁数值标签（碰撞避让，最多标当前视窗 Top 3 非相邻峰值）；
  - 选区遮罩：`accent` 12–14% 淡底 + 两侧 1px 选区边界线 + 可拖动手柄；悬停十字线用 `cursor` 细虚线。
- 纵轴标题直接写单位（如 `码率 · Mbps`），刻度不重复拼 `Mbps`；默认从 `0` 起防止夸大波动，提供线性/对数坐标切换（大动态范围 VBR 用对数）。单位切换 `Auto / Mbps / kbps` 带迟滞，避免悬停读数在阈值附近跳动。
- **严禁篡改数据的平滑**：默认 `smooth: false`（折线直连真实桶值），密集桶在屏幕上自然平滑；不使用会过冲产生假峰值的强贝塞尔平滑。可选平滑仅允许无过冲单调插值，并明确显示当前插值模式。
- **时间戳与缺口**：默认按 `pts_time` 聚合（缺失 PTS 时回退 `dts_time` 并在状态栏显示回退包计数），支持切换 `PTS / DTS` 观察解码顺序分布；时间换算必须乘 FFprobe `time_base`，不得假设 1/1000。播放时间轴上真实无包的桶值就是 `0 bps`（折线如实降到 0），并叠加斜线纹理断档带解释原因；时间戳无法解析/无法归桶的包单独计入 `unassignedPackets` 与 `unassignedBytes` 并在元数据/状态栏披露，绝不塞进某秒凑数；`connectNulls: false` 保证任何缺失点不会被跨点连线伪造连续。
- **桶均值不冒充瞬时值**：1s（或所选 0.1s/0.5s/2s/5s）桶码率 = 桶内包字节和 × 8 / 桶时长。Tooltip 标题写清区间 `[mm:ss.mmm – mm:ss.mmm)` 和桶宽。包归属到桶按时间戳落入半开区间处理；跨桶大帧本身不拆包，但在细粒度视图允许出现真实瞬时尖峰。
- **多流与四种均值严格分开**：工具栏提供视频流选择器（`V:0`、`V:1`…）和音频流选择器（`A:0`…）；总览中的指标必须分别标注：
  1. 视频包平均码率（所选视频流）
  2. 音频包平均码率（所选音频流）
  3. 视音频包合计均值（所选流桶均值按总时长加权）
  4. 容器文件平均码率（文件字节 × 8 / 容器时长，含封装/字幕/其他流开销，单独放在文件摘要条并带说明 tooltip）
- **数据可用性诚实原则**（替代“假装知道帧类型”）：
  - `flags` 中的 `K` 可可靠给出“关键帧数据包”；
  - FFprobe `-show_packets` 的 `flags` **不能稳定区分 H.264/HEVC 的 P 帧与 B 帧**。未做帧级扫描时，Tooltip 只显示 `关键帧包 (flags: K)` 或 `非关键帧包 · P/B 未展开`，并在开启“帧级分析”后补充真实 `pict_type` 统计（I/P/B 包数）。禁止把非关键包默认标成 `P`。

### O8. 悬停 Tooltip、峰值与交互映射

- Tooltip 固定在光标右上方（靠近右边缘时翻到左侧，永不超出画布）：深/浅 `bg-panel` 底、`1px` hairline、4px 圆角、8–10px 内边距、无大阴影；数值列右对齐等宽。
- Tooltip 内容顺序：桶时间区间与桶宽 → 视频码率 / 桶内视频字节与包数 / 关键帧标记 → 音频码率 / 桶内音频字节 → 所选流合计码率 →（若已运行帧扫描）I/P/B 分布。隐藏某条曲线时其行折叠为灰色摘要或随图例开关隐藏（默认隐藏的行不显示数值干扰对比）。
- **Windows 鼠标与键盘交互**（替代手势）：
  - 主曲线 **左键拖动** = 框选时间区间（预览与默认识别对齐到当前桶边界并明确提示；正式后端的精确区间统计按选定 `[t0, t1)` 从完整精度聚合数据计算总字节与总时长，**绝不使用缩略总览抽稀后的显示点推算**）；单击空白处或按 `Esc` 清除选区；
  - **滚轮** = 以光标所在时间点为中心缩放时间轴；**Shift + 滚轮** = 横向平移；
  - **中键拖动** 或 **按住 Space 后左键拖动**（输入框聚焦时禁用 Space 平移）= 平移时间轴；
  - 底部缩略时间轴手柄拖动 = 调整可视窗口（ECharts `dataZoom` inside + slider，事件只更新视图状态，不触发全量重算）；
  - 快捷键（非文本输入焦点时）：`Ctrl+O` 打开、`Ctrl+R` / `F5` 重新加载、`Ctrl+E` 导出当前视图/选区、`V` 切换视频曲线、`A` 切换音频曲线、`T` 切换合计曲线、`R` 复位全局时间轴、`P` 跳到当前最高峰值、`[` / `]` 上一 / 下一显著峰值、`Esc` 关闭弹窗或清除选区、左/右方向键移动时间探针（`Shift` 加速）。菜单项展示对应快捷键。

### O9. 峰值定位与区间统计组件

- 提供三种峰值查找入口，结果放入可折叠的右侧 Inspector 列表（无嵌套卡片，hairline 分隔行）：**最高码率 Top N**、**突增最大 Δ（相邻桶差分）**、**波动最剧烈窗口（滚动标准差/变异系数最高）**；阈值可调（默认峰值门槛 = 当前序列 P95 或均值 × 2，用户可调）。
- 点击峰值行执行：缩放到以峰值为中心的合理窗口（或保持当前窗口高亮）、曲线下方短暂静态描边强调（不做闪烁动画）、选中对应区间并刷新区间统计；双击峰值行可进一步联动播放器帧定位（后续视频预览扩展预留接口）。

### O10. 组件桌面规格要点

- **按钮**：常规高 `30px`、小号 `26px`、大/主 CTA `34px`；左右内边距 `12px`、图标与文字间距 `6px`、4px 圆角；`:active` 只改背景明度，不做 `scale(0.97)` 导致邻近控件抖动。
- **输入框 / 下拉框**：高 `30px`、`bg-input` + `1px border-input`、4px 圆角、左右 `8px`；错误态边框用 `state-alert` 并在控件下方给一行 12px 错误说明（不能只靠红框表达）。
- **菜单 / 右键菜单**：项高 `28px`、圆角 2px、快捷键右对齐等宽 12px 灰色、分隔线上下各留 4px；支持方向键、Enter、`Esc` 与 Alt 助记键。
- **弹窗**：宽 `520px`（标准）/ `680px`（详情或确认清单）；头部 `48px` 带底部分隔线、正文内边距 `20px`、底部操作区 `52px` 右对齐按钮；正文内部不再套卡片，分组用标题和 hairline。`Esc` 关闭非强制弹窗，强制确认窗明确聚焦默认安全按钮（取消）。
- **列表 / 表格**：单行高 `30px`、双行高 `40px`；表头高 `28px`；禁用斑马纹，使用行底 hairline；选中行用左侧 `2px` accent 竖条 + `bg-active`，支持 `↑/↓`、`Shift` 多选、`Ctrl` 多选和右键菜单。

### O11. 进度、异步与错误状态

- 耗时任务（FFprobe 包扫描、帧扫描、哈希计算、下载、解压）全部异步，状态栏与任务面板同时给出：阶段名称、真实百分比（总量未知时显示不定态条纹且**不写假百分比**）、已处理量/总量、速度或吞吐、已耗时、始终可用的“取消”按钮。
- 下载/校验/解压必须分开显示阶段，不允许合并成一个不透明进度条。SHA256 未通过时“解压/执行”步骤必须锁定不可点击；提供明确“重新下载”。
- 损坏视频或 FFprobe 非零退出：保留 stderr 摘要（可展开完整日志）、退出码与可操作建议（如重新加载、切换 demuxer 选项、检查磁盘权限），不用通用“出错了”掩盖原因。

### O12. 安装、更新、修复、卸载与 FFmpeg 管理（共用同一 Token）

- 安装/卸载/修复/更新使用独立轻量 Tauri GUI 窗口（逻辑尺寸默认 `760×520`，支持 DPI 缩放与深/浅主题，默认跟随 Windows 系统主题并提供手动切换），**导入同一份 `tokens.css`**。
- 安装器采用左侧 `196px` 步骤轨 + 右侧内容区 + 底部 `56px` 操作栏；步骤轨选中项用 `2px` accent 左条而非胶囊背景。禁止使用 NSIS/WiX 默认向导页作为用户可见界面。
- 安装进度与 FFmpeg 下载进度**物理分区显示**（上下两条带，hairline 分隔，独立标题、阶段文本、进度条与取消/重试按钮）：
  - 软件安装进度：初始化 → 检查系统与磁盘空间 → 准备文件 → 安装主程序 → 创建快捷方式 → 完成安装；
  - FFmpeg 独立环境：显示目标版本（动态从官方可信发布页解析，不硬编码版本/直链）、文件名、已下载/总大小、实时速度、下载进度、SHA256 校验状态（`未开始 / 校验中 / 通过 / 失败`）、安全解压进度、目录与可执行文件检查、版本与基本功能测试、最终就绪状态；失败时给原因与“重试 / 取消”。
- 更新界面展示当前版本、目标版本、更新说明（纯文本/Markdown 渲染为简洁标题+列表，不引入网页风卡片）、下载与签名校验进度、失败回滚说明；主程序更新与 FFmpeg 更新拆成两个独立操作。配置与分析记录迁移前做备份，失败可恢复。
- 卸载首屏用分类复选列表逐项列明**类别、默认是否勾选、预计释放空间、精确路径**：
  - 默认锁定移除：主程序文件、桌面/开始菜单快捷方式（快捷方式可允许单独保留，主程序文件不可保留但可提示修复替代卸载）；
  - 默认不勾选（保护数据与环境）：FFmpeg 运行环境、用户配置 `settings.json`、分析记录与导出历史、缓存文件、日志文件；
  - 选择“彻底清理”或勾选了受保护数据类别时，点击卸载后弹出**二次确认模态框**，列出最终解析的绝对路径与总大小，要求输入 `DELETE`（或明确输入确认短语）后才启用深红 `#B4232A` 实心按钮。绝不删除列表之外的任何目录或用户文件。
- 卸载执行阶段严格对应：正在关闭程序 → 正在移除程序文件 → 正在清理快捷方式 → 正在处理用户数据 → 卸载完成（只给一个明确的“退出”按钮，不自动重启浏览器或打开无关页面）。
- 安全细节：解压负载或 FFmpeg 压缩包必须逐条校验规范化路径，拒绝绝对路径、`..`、符号链接/重解析点逃逸和目标目录外写入；安装器不修改系统 PATH，不触碰已有 FFmpeg，不写 C 盘受保护位置（本机测试一律安装到用户批准的 E 盘沙箱目录）。

### O13. 动效与性能预算

- UI 过渡时长：`80ms`（悬停颜色/透明度）、`120ms`（菜单/Tooltip 淡入）、`180ms`（侧栏折叠）；统一缓动 `cubic-bezier(0.2, 0, 0, 1)`。支持系统“减少动态效果”/`prefers-reduced-motion: reduce` 时全部降为瞬时或简单淡入。
- 图表 `pan / zoom / brush / hover` 时 ECharts 动画关闭（`animation: false`），禁止 React `useState` 每帧驱动重渲染；十字线与 Tooltip 直接走图表事件/局部 DOM 更新。
- ECharts 默认使用 **Canvas 渲染器**，Canvas `fillStyle`/`strokeStyle` 不能可靠解析 CSS `var(--...)`。React 图表适配层必须从 `@video-analyzer/design-tokens/tokens.ts` 读取当前主题下**已解析的字面 hex/rgba 值**传入 ECharts option；HTML Tooltip 与 DOM 组件则正常使用 `var(--va-*)`。
- 首屏图表传输与渲染目标：后端返回聚合桶（或分级抽稀后的可视窗口数据），单次可视点集控制在约 `2,000–10,000` 桶（LTTB/极值保留抽稀仅在缩略总览层使用，放大后加载精细桶并明确提示当前桶宽），绝不把全片百万级原始 packet JSON 一次性推进 React 主线程。

# Design System: Flight Deck (iOS)

All dimensions are iOS points (front matter writes px; 1px = 1pt). Reference device: iPhone 17 Pro, 402pt wide.

## 1. Visual Theme & Atmosphere

Flight Deck is a cockpit instrument at night. The **stage** is near-black `#1C1C1E` lifting to violet-leaning `#262436` at the top, never pure black. It holds one hero instrument: a hairline polar dial with a white arc, a stem timeline, or an elevation curve with a hatched no-go zone, all labelled in tiny uppercase grey.

A **white sheet** rises over it (28pt top corners, grabber) carrying dense two-line rows: an uppercase tertiary label, then `CODE time ···· ▸ CODE time` in tabular Semibold. Analysis screens stay fully dark and use `#2A2A2E` panels instead of a sheet.

Colour is state only: a filled capsule on a row, a glowing live dot, the last tick of a bar. Violet `#8E7CF8` marks the selected tab and nothing else. The only large type is a tabular countdown (`1m 55s`) or one count figure.

**Key Characteristics:**
- Dark stage `#1C1C1E`→`#262436` + white sheet, 28pt top radius, shadow only on its edge
- One hero instrument per screen in 1pt white / `#3A3A3F` hairlines
- Live point: 12pt green dot, 2pt white ring, 24pt glow (30%→0%)
- Filled green/amber/red state capsules, 24pt; blue is dot + text only
- Two-line rows on 0.5pt hairlines, dotted leader, no per-row cards
- Times, codes, durations, counts in `.monospacedDigit()`; codes uppercase
- Floating capsule tab bar (white or `#2A2A2E`), violet selected item

## 2. Color Palette & Roles

### Ink
- **Dark**: ink `#FFFFFF` (titles, countdown, arcs), secondary `#B5B4C2` (units, sub-lines), tertiary `#77768A` (eyebrows, axes, dial ticks).
- **Light**: ink `#111114` (row values, sheet titles), secondary `#6B6B73` (meta), tertiary `#A3A3AB` (label lines, dates, counters).

### Surfaces
- **Stage** `#1C1C1E`, top glow `#262436` (linear to 45% height). **Panel** `#2A2A2E`, 0.5pt `#3A3A3F` border.
- **Sheet** `#FFFFFF`; light-only canvas `#F5F5F7`; divider `#E6E6EA`. Dark hairline `#3A3A3F` for rings, grids, separators.

### Accent discipline
- OK `#1DB954`, Caution `#F5A623`, Alert `#E5383B`, Info `#2F7BF6` (neutral transition, dot only). Violet `#8E7CF8`: selected tab only.
- Mode: **dark-led hybrid**: dark stage, light reading sheet; `light` tokens cover sheet-only screens.

Contrast: white on `#1C1C1E` 16.8:1; `#6B6B73` on white 5.3:1. Amber pill label `#111114`.

## 3. Typography & Hierarchy

| Role | Font | Size | Weight | Tracking | Use |
|---|---|---|---|---|---|
| Countdown | SF Pro | 52 | 700 | -1.2 | Stage footer; units 22pt secondary |
| Figure | SF Pro | 48 | 700 | -1.0 | Single total; unit 18pt secondary |
| Title | SF Pro | 24 | 700 | -0.4 | Screen title |
| Sheet Title | SF Pro | 18 | 700 | -0.2 | Group heads |
| Row Value | SF Pro | 15 | 600 | 0 | `CODE time` lines, panel figures |
| Body | SF Pro | 14 | 400 | 0 | Paragraphs, timeline events |
| Meta | SF Pro | 12 | 500 | 0 | Counters, sub-lines |
| Eyebrow | SF Pro | 10 | 500 | +0.6 | UPPERCASE label lines |
| Pill | SF Pro | 12 | 600 | 0 | State capsules |
| Axis | SF Pro | 9 | 500 | +0.3 | Chart ticks |
| Tab | SF Pro | 10 | 600 | 0 | Tab labels |

Principles: hierarchy is weight and size, never colour. Eyebrows are the only all-caps text, always tertiary, fields joined by ` · `; use a true minus. Chinese: PingFang SC Semibold for titles, Regular for rows; keep codes, times and numbers in Latin tabular digits so the column rhythm survives; do not uppercase or track Chinese eyebrows.

## 4. Component & Surface Craft

- **Header**: eyebrow 4pt above Title; top-right 36pt circle button, 0.5pt hairline ring, 18pt line glyph.
- **Polar dial**: ~330pt, 0.5pt rings at 30/60°, 1pt outer ring ticked every 10°, labels every 30°, cardinals 11pt 700. Path: 2.5pt white arc, past segment dotted `#77768A`, 8pt hollow nodes with 13pt Semibold times.
- **Stage footer**: eyebrow + state pill + 17pt time left; Countdown right.
- **Sheet**: 28pt top radius, shadow `black 24% / r24 / y-6`, 36×4 grabber; Sheet Title left, Meta tertiary right.
- **Row**: 52pt min; eyebrow line, then Row Value with a 1pt dotted leader (4pt pitch, `#A3A3AB`) to `▸ CODE time`; state trailing; 0.5pt `#E6E6EA` separator.
- **State pill**: 24pt capsule, 10pt h padding, 14pt white dot-glyph + 6pt + label. Quiet variant: 14pt coloured dot + Meta secondary, no fill.
- **Stat panel**: `#2A2A2E`, 18pt radius; 4-column strip, 0.5pt dividers, eyebrow over value.
- **Timeline**: 44pt time column, 1.5pt rail; past nodes 8pt filled ink, current 14pt green ring, future hollow tertiary on a dotted rail with greyed text.
- **Key-value rows**: 44pt, Body secondary left, Row Value right.
- **Tab bar**: floating 64pt capsule, 16pt margins, shadow `black 10% / r20 / y6`; 4 items, 22pt filled glyph + label; selected in a 96×48 tab-well capsule, violet; others ink.

## 5. Layout, Spacing & Rhythm

- Margin 16pt; sheet/panel padding 14–16pt; groups 24pt apart.
- Stage fills the top ~60% on hero screens; title block 8pt below status bar, chart 16pt below it.
- Right-aligned meta shares the baseline of the left heading.
- Bottom content inset ≥ 100pt for the floating tab bar; the last row may scroll under it.
- 4pt grid; numbers right-aligned to one trailing edge.

## 6. Data, Media & Interactive States

- **Stem timeline**: 1pt white stems, 7pt hollow ring + 12pt Semibold value; "now" stem gets the green glow dot. Excluded zones: 45° hatch, 1pt `#3A3A3F` at 6pt pitch.
- **Curve**: 2pt white line, 16%→0% fill, green live dot, future dotted.
- **Block bars**: 14×6pt blocks, 2pt radius, 2pt gap; inactive `#3A3A3F`, selected column white, count above.
- **Tick bars**: 1.5pt ticks at 3.5pt pitch `#77768A`, last 1–2 in state colour; tabular count right.
- **Scatter disc**: 64pt hairline circle, 3pt white dots. **Summary chip**: green capsule + glyph + percentage.
- **Countdown**: white; on state change digits roll (`.numericText()`) and tint to the state colour.
- **Pressed**: row fill `#F5F5F7` / `#3A3A3F`, buttons scale 0.97. **Selected**: tab well only.
- **Empty**: Sheet Title + one secondary line over an empty hairline instrument; no illustration.

## 7. Do's & Don'ts

**Do**
- One hero instrument on the stage; every list on the sheet or a panel.
- Glue one state pill to the time that matters in each row.
- Tabular digits for every time, code, duration and count.
- Draw instruments in white hairlines; only the live dot glows.

**Don't**
- Never use purple-to-blue hero gradients; the stage is near-black with a faint violet lift.
- Never colour text that has no state; no brand-tinted titles or links.
- Never use proportional digits in time columns.
- Never use grouped inset "Settings" tables for the main list.
- Never put glass on every card; one translucent layer at most.
- Don't use pure black or shadows beyond the sheet edge and tab bar.
