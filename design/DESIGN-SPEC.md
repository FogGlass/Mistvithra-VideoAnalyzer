# Video Analyzer — 设计方向与 Design Tokens 规范（第二阶段交付）

- 锁定风格：Stringers `flight-deck`（S 级，原生 `light+dark` 定义）
- 平台目标：Windows 11 x64，桌面优先（Tauri 2 + Rust + React + TypeScript + Apache ECharts + CSS Variables）
- 风格基准文件：根目录 `DESIGN.md`（紧接 YAML 的 `## Project overrides` 优先于其下方原卡）
- Token 唯一数据源：`packages/design-tokens/tokens.json`
- 生成产物：`packages/design-tokens/dist/tokens.css`、`tokens.ts`（供 Vite/React/TS）、`tokens.js`（供离线 HTML/工具）
- 共享组件样式：`packages/design-tokens/components.css`（主程序、安装、更新、修复、卸载、FFmpeg 管理共同引用）
- 自动校验：`packages/design-tokens/scripts/verify.mjs`（当前全部通过）

---

## 1. 设计方向：深色仪器台（Precision Console）

### 1.1 一句话定义

**“暗夜仪器台 + 测绘账本”**：借用 `flight-deck` 的细线仪表、状态色纪律与等宽数字秩序，剥离其移动端的上滑白 Sheet、悬浮胶囊 Dock、顶部紫光和圆角卡片，用 Windows 原生的窗口骨架承载极高可读性的码率曲线。

### 1.2 视觉原则

1. **曲线即主界面**：首屏除菜单、工具栏、底部状态栏外，中央区域 60% 以上高度交给曲线与缩略时间轴；编码参数和时间轴控件沿边缘排列。
2. **分区靠平面与细线，不靠卡片套卡片**：侧栏、画布、Inspector 之间使用 1px hairline；Inspector 内部字段用行分隔线，不再包一层圆角面板。
3. **强调色稀缺化**：紫色 `#8E7CF8`（深色）只用于选中态、键盘焦点环和当前区间手柄；主按钮采用黑/白中性反转实心键。结果是不像常见 AI 紫蓝渐变仪表盘。
4. **零装饰材质**：不用毛玻璃、背景模糊、外发光、渐变填充、星光/皇冠/徽章装饰，不用 emoji 充当图标。图标统一使用同一线性 SVG 家族（`stroke-width: 1.5`，圆角连接一致）。
5. **数字诚实优先于画面饱满**：无数据的字段显示 `—` 或 `待分析`，绝不用示例值填坑；桶均值标明桶宽；P/B 帧类型在帧扫描前明确不展开；包级码率与容器文件平均码率分开标注。

---

## 2. 11 类 Design Tokens 对照表

### 2.1 主色、辅助色与背景色（含深浅主题，Token 2.1）

| 语义 Token（CSS 前缀 `--va-color-`） | Dark（默认） | Light | 用途 |
|---|---|---|---|
| `bg-canvas` | `#1C1C1E` | `#F5F5F7` | 窗口底色、曲线主画布 |
| `bg-surface` | `#202023` | `#FFFFFF` | 左侧导航、右侧 Inspector、表头 |
| `bg-panel` | `#2A2A2E` | `#FFFFFF` | 菜单、弹窗、Tooltip 抬升层 |
| `bg-well` | `#151517` | `#ECECF0` | 分段控件槽、输入凹槽/进度轨道 |
| `bg-selected-control` | `#2A2A2E` | `#FFFFFF` | 分段控件选中块 |
| `bg-hover` | `#2F2F35` | `#ECECF0` | 鼠标悬停 |
| `bg-active` | `#313137` | `#E3E3E8` | 选中行、按下态 |
| `bg-input` | `#141416` | `#FFFFFF` | 输入框填充 |
| `bg-scrim` | `rgba(0,0,0,0.58)` | `rgba(17,17,20,0.32)` | 模态遮罩 |
| `border-hairline` | `#3A3A3F` | `#E6E6EA` | 装饰性分隔线（非唯一边界提示） |
| `border-input` | `#7C7C8A` | `#7A7A86` | 输入框/下拉框边界（对背景 ≥3:1） |
| `text-primary` | `#FFFFFF` | `#111114` | 标题、正文主字、主读数 |
| `text-secondary` | `#B5B4C2` | `#606068` | 次级文字、单位、说明 |
| `text-tertiary` | `#A0A0AE` | `#62626B` | 坐标轴刻度、字段标签（已修正对比度） |
| `text-disabled` | `#77768A` | `#A3A3AB` | **仅** disabled 控件（沿用原卡 tertiary） |
| `accent` / `accent-border` | `#8E7CF8` | `#5B49D6` | 选中左条、焦点环、活动区间边界 |
| `accent-text` | `#C9C0FF` | `#5B49D6` | 选中态文字、强调链接文字 |

一致性规则：深浅主题拥有完全相同的键集合（测试强制断言），只改变值；`color-scheme: dark/light` 同步写入根元素，确保原生滚动条与 `<select>` 与主题一致；安装器额外支持 `data-theme="system"` 跟随 Windows 应用主题。

### 2.2 字体与字号体系（Token 2.2）

- 字族 `font-family-ui`：`"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif`
- 字族 `font-family-mono`：`"Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`
- 字号（`--va-font-size-*`）：
  - `xs = 11px`：坐标刻度、状态栏、徽标、紧凑分组标签
  - `sm = 12px`：次级说明、表格次行、快捷键、进度标签
  - `md = 13px`：**UI 默认主字号**（按钮、菜单、表格主行）
  - `lg = 14px`：分区标题、Inspector 重点值
  - `xl = 16px`：弹窗标题
  - `2xl = 20px`：安装/卸载页标题
  - `metric = 22px`：摘要统计带数值
  - `metricLg = 24px`：较大摘要值
  - `heroMax = 28px`：上限（非无摘要带的大屏场景不随意使用，禁用移动版 52pt 巨型数字）

### 2.3 字重与行高（Token 2.3）

- 字重：`regular = 400`、`medium = 500`、`semibold = 600`（不使用 700/800 粗黑标题堆砌层级）。
- 行高：`tight = 1.2`（控件与数值）、`normal = 1.4`（表格/正文）、`relaxed = 1.5`（说明与更新日志）。
- 字距：常规 `0px`；等宽字符串 `0.01em`；仅 Latin 短代号允许 `0.04em`；中文固定 `0px` 且禁用 `text-transform: uppercase`。
- 数字：所有可变读数、码率、时间、大小、计数使用 `font-variant-numeric: tabular-nums`，表格数值列右对齐。

### 2.4 间距体系（Token 2.4）

基于 4px 网格（辅以 2px 微调）：`space-1 = 4px`、`space-2 = 8px`、`space-3 = 12px`、`space-4 = 16px`、`space-5 = 20px`、`space-6 = 24px`、`space-8 = 32px`、`space-10 = 40px`、`space-12 = 48px`；`space-half = 2px`、`space-px = 1px`。

桌面密度约定：图标与文字间距 6px（`space-2` 内按 6px 尺寸配置或用 `size` 控件内 token）；按钮左右 12px；输入框左右 8px；表格单元格左右 12px；弹窗正文 20px；安装器正文左右 32px。

### 2.5 圆角体系（Token 2.5）

| Token | 值 | 允许用途 |
|---|---|---|
| `radius-none` | `0px` | 工作区分区、曲线带、账本行 |
| `radius-xs` | `2px` | 柱条、菜单项、编码徽标、进度条 |
| `radius-sm` | `4px` | 按钮、输入框、下拉框、分段控件、Tooltip |
| `radius-md` | `6px` | Modal、菜单、Popover 容器 |
| `radius-lg` | `8px` | 仅大型独立外框上限（Windows 11 原生窗口外角由系统负责） |
| `radius-full` | `9999px` | **仅状态圆点**，禁止胶囊按钮和胶囊导航 |

### 2.6 边框与阴影（Token 2.6）

- 边框：工作区分隔与表格分隔统一 `1px solid border-hairline`；输入框使用 `border-input`（深色对 `#141416` 达 4.47:1，浅色对 `#FFFFFF` 达 4.24:1）；键盘 `:focus-visible` 使用 `2px solid accent-border` + `1px` offset。
- 阴影：工作面板、侧栏、按钮、统计带一律 `none`；仅 `shadow-popover`（菜单/Popover/Tooltip）和 `shadow-modal`（模态框）使用柔和投影。
- Windows 高 DPI：全部使用 CSS 逻辑像素，Windows 100%/125%/150% 缩放由系统 WebView 自动映射；不在 0.5px 描边上赌屏幕对齐。

### 2.7 按钮、输入框、菜单、弹窗（Token 2.7）

#### 按钮（`.va-btn`）
- 尺寸：常规 `30px` 高 / 左右 12px；小号 `.va-btn-sm` `26px` 高；大号 `.va-btn-lg` `34px` 高；4px 圆角；SVG 图标 `16px`、间距 6px。
- 类型：
  - `primary`（中性反转实心）：dark `#F2F2F4` 底 / `#151518` 字（16.30:1）；light `#1C1C1E` 底 / `#FFFFFF` 字（17.01:1）。**一个操作区最多一个主按钮**。
  - 默认次按钮：`transparent` 底 + `border-input` 1px 边，hover `bg-hover`，active `bg-active`。
  - 幽灵按钮 `.va-btn-ghost`：无边框，仅用于工具栏图标按钮，保留清晰 hover 底与焦点环。
  - 危险操作：默认用危险描边/淡底；仅在最终不可逆确认弹窗使用 `danger-solid`（`#B4232A` 底 + `#FFFFFF` 字，6.53:1）。
- 状态反馈：`:active` 改变背景色，不做缩放抖动；`:disabled` 文字使用 `text-disabled` 且禁止点击。

#### 输入框与下拉框（`.va-input`）
- 高 `30px`、4px 圆角、1px `border-input`；focus 边框变为 `accent-border` 并叠加 2px 柔和外描边。
- 错误态不仅变红框：设置 `aria-invalid="true"`，下方固定一行 12px `state-alert` 错误说明。

#### 菜单与右键菜单（`.va-menu`）
- 容器 6px 圆角、`bg-panel`、`shadow-popover`、内边距 4px；菜单项高 28px、2px 圆角、左右 10px。
- 快捷键右对齐、12px 等宽 `text-tertiary`；分隔线上下各 4px 间距；支持完整方向键 / Enter / Esc / Alt 助记键导航。

#### 弹窗（`.va-modal`）
- 标准宽 `520px`，宽版 `680px`；头部 `48px`（16px/600 标题）、正文 `20px`、底部 `52px` 右对齐按钮（间距 8px）。
- 弹窗内部禁止再套圆角卡片，使用分组标题和 hairline 列表；默认焦点落在安全选项（如“取消”），`Esc` 关闭非阻塞弹窗。

#### 分段控件与 Tab
- 分段控件高 `28px`、轨道 `bg-well`、选中块 `bg-selected-control` + 1px hairline；用于 `PTS / DTS`、`线性 / 对数`、桶宽选择、安装器内场景选择。
- 页签高 `34px`，激活项底部 `2px` accent 指示条，不使用胶囊背景。

### 2.8 图表颜色与数据视觉规范（Token 2.8）

| 元素 | Dark | Light | 形态规范 |
|---|---|---|---|
| 视频流码率 `chart-video` | `#5B9DFF` | `#1768D1` | 实线 2px（对画布 6.25:1 / 4.90:1） |
| 音频流码率 `chart-audio` | `#3ECFBE` | `#0E8A7D` | 虚线 `dash=[4,3]`，1.75px（线型双重编码；8.81:1 / 3.90:1），置于独立 `kbps` 泳道（见下） |
| 所选流合计 `chart-total` | `#F0F0F3` | `#26262B` | 中性色短虚线 `dash=[3,3]`，1.75px（14.96:1 / 13.83:1），**默认关闭**避免与视频线近乎重合而遮住蓝线；开启后亦可独立切换（14.96:1 / 13.83:1） |
| 峰值标记 `chart-peak` | `#F5A623` | `#9A5B00` | 菱形点 + 峰值标签（最多标当前视窗 Top 3 非相邻峰值） |
| 选区 `chart-selection-*` | 紫色 14% 淡底 + `#8E7CF8` 边界 | 紫色 11% 淡底 + `#5B49D6` 边界 | 半开区间语义，松手对齐当前桶宽并注明 |
| 悬停十字线 `chart-cursor` | 白 55% | 深墨 45% | 1px 虚线，配合 ECharts HTML Tooltip |
| 网格 `chart-grid` | 白 5.5% | 深墨 7.5% | 仅水平主网格，淡化不抢数据线 |
| 断档纹理 `chart-gap*` | 斜线 hatch | 斜线 hatch | 配合文字说明，不只靠色块 |

验证结果：三条主曲线两两 CIE76 色差 ΔE 为 46.4–77.8（阈值 ≥25），色觉异常用户叠加音频虚线与直接图例后仍能区分。

**经截图实测校准的三条图表细则（已同步进 `tokens.json` 与预览实现）**：
1. **音频独立 `kbps` 泳道**：AAC 128 kbps（0.128 Mbps）若放在 0–40 Mbps 主轴上只有 0.3% 高度，必然贴死成一条零线。因此默认视频/合计走 Mbps 主轴、音频走下方独立 `kbps` 泳道，共享十字线与时间缩放/平移；音频纵轴只标 `0` 和上限两个值，泳道标签放在泳道内部左上角。用户隐藏音频时泳道收起，主图高度自动扩展。
2. **合计默认关闭、开启短虚线**：实测截图发现合计均值与视频均值只差 0.13 Mbps，两条实线像素级重叠导致合计中性白线把蓝色视频主线盖死。因此合计默认 `aria-pressed=false`，图例按钮用短虚线色样提示，开启后画 `[3,3]` 短虚线并保持视频线 z 层级在上。
3. **关键帧刻度按可见数量自适应**：全片 10 分钟约有 300+ 关键帧，在 900px 宽度上画三角会连成一条紫带。仅当当前可视窗口内关键帧桶 ≤80 个时绘制逐桶三角刻度；超过时只保留 GOP/关键帧统计并在副标题明确提示“放大至 ≤80 个显示逐桶刻度”。

#### 码率与统计口径（前后端共同契约）

- 单桶码率：`sum(size_bytes in [t0, t1)) * 8 / (t1 - t0)`，单位 bps；UI 格式化为 `kbps`（≥0.01 且 <10 时三位小数或一位小数规则固定）或 `Mbps`。
- 默认时间轴使用 `pts_time`；可切换 `dts_time` 观察复用/解码到达分布；缺失 PTS 回退 DTS 时累计 `dtsFallbackPackets` 并显示在 Inspector；PTS/DTS 均无效（`N/A`）的包计入 `unassignedPackets` 与 `unassignedBytes`，绝不硬塞到第 0 秒。
- 时间换算必须使用 packet 所属流的 `time_base`（如 `1/15360`、`1/90000`），禁止写死 `1/1000`。
- VFR 按实际时间戳归桶；播放时间轴上无包桶值为 `0 bps`；PTS 前跳/后跳记录到 `discontinuities[]` 并在曲线上用斜线带标出，后跳/倒退时间戳按流 epoch 隔离处理，杜绝负时间差导致除零或负码率。
- 多视频流文件默认选择码率最高的主视频流 `V:0` 并提供下拉切换（`V:0 / V:1 / …`，显示编码与分辨率辅助辨认）；音频同理（`A:0` 含语言标签，多音轨文件可选全部音轨合计作为独立开关，默认主音轨以免误读）。
- 四种均值严格区分并分位置展示：
  - 视频包均值、音频包均值、所选流合计均值：来自包级聚合，放在曲线下方统计带与 Inspector；
  - 容器文件平均码率：`file_size * 8 / container_duration`，在顶部文件信息条单独标注“容器均值（含封装开销）”，永不与包码率混写。
- 帧类型：包扫描阶段只能可靠识别 `flags` 含 `K` 的关键帧包；P/B 仅在运行帧级扫描（`-show_frames` 的 `pict_type`）后显示真实分布。

#### 曲线与缩放性能规范

- 默认 `smooth: false`，`connectNulls: false`，`animation: false`；不使用会产生过冲假峰的贝塞尔平滑。
- 纵轴默认线性且从 0 起，可切对数（下界由最小正值桶决定并标出）；单位切换带迟滞。
- 后端分层供给：概览层返回固定上限（如 ≤3,000 桶，LTTB/极值保留抽稀，桶内保留 max/min 供峰值精度）供缩略导航与全局视图；局部放大与区间统计请求返回对应时间窗的精确桶（0.1s–5s 可调）与**由 Rust 后端直接对原始/完整精度桶计算的区间统计**，前端绝不拿抽稀显示点算均值当精确值。
- 百万级 packet 原始数据不跨 IPC 全量发送；Rust 端流式解析 `ffprobe -print_format compact` 或分段 JSON/CSV 行输出，避免一次性把巨型 JSON 读入内存再 `JSON.parse` 卡死主线程。

### 2.9 不同状态的颜色规范（Token 2.9）

| 状态 | Dark 文字/图形色（淡底同色相 8–14%） | Light 文字/图形色（淡底同色相 9%） | 使用场景 |
|---|---|---|---|
| 成功 / 就绪 `state-ok` | `#3ED598` | `#137A3A` | FFmpeg 校验通过、SHA256 通过、任务完成 |
| 警告 / 关注 `state-caution` | `#F5A623` | `#9A5B00` | 高码率峰值提示、DTS 回退计数、非阻断兼容性提示 |
| 错误 / 失败 `state-alert` | `#FF7070` | `#C81E24` | 下载失败、SHA256 校验失败、FFprobe 损坏文件退出错误 |
| 信息 / 进行中提示 `state-info` | `#6AA8FF` | `#1D63D8` | 后台索引中、版本可更新提示、非选中态的信息标记 |
| 选中 / 活动 `accent` | `#8E7CF8` | `#5B49D6` | 当前选中 Tab、区间手柄、焦点环、进度填充 |
| 禁用 `text-disabled` | `#77768A` | `#A3A3AB` | 不可点击项（可豁免 4.5:1，但不得用于可交互标签） |

以上状态文字对各自画布、面板和同色淡底（合成后）均自动测试通过 ≥4.5:1。

### 2.10 图标、动效与可访问性补充

- 图标：`16px` 标准、`18px` 工具栏；`1.5px` 描边；不使用多色 Emoji；纯图标按钮必须带 `aria-label` 与 `title` 提示。
- 动效：`80ms` 悬停反馈、`120ms` 菜单淡入、`180ms` 侧栏折叠，缓动 `cubic-bezier(0.2, 0, 0, 1)`；`prefers-reduced-motion: reduce` 全局降为 ≤1ms；图表缩放/框选过程关闭补间。
- 键盘可达：所有菜单、Tab、复选框、进度任务“取消”、Inspector 列表均可键盘到达；模态框使用焦点圈定（focus trap），关闭后焦点归还触发按钮。

### 2.11 安装、更新、修复与卸载视觉规范（Token 2.11）

#### 共享机制（硬性）
1. 安装器与主程序引用**同一个** `@video-analyzer/design-tokens` 包产出的 `tokens.css` 和 `components.css`。
2. 在 `tokens.json` 的 `installer.*` 树中，任何颜色、字体、字号、圆角、间距、进度色、按钮危险色都只能是 `$color.*` / `$shadow.*` / `$shared.*` 引用，校验脚本会拒绝任何 `#hex` 或 `px` 字面量——改主 Token，安装器自动同步。
3. 独立安装/更新/卸载程序默认 `data-theme="system"` 跟随 Windows 系统深浅色，窗口右上角提供主题切换图标按钮，并记忆到安装器自己的临时偏好（不写主应用配置直到安装确认）。

#### 窗口骨架（逻辑尺寸 `760 × 520`，随 DPI 缩放）
- 左侧步骤轨宽 `196px`（`bg-surface`）：产品标识 `Video Analyzer`（14px/600）+ 版本号（11px 等宽灰）+ 纵向步骤列表（每项高 36px；当前步骤左侧 2px accent 条 + `bg-active` + 白/黑主字；已完成步骤右侧细线 SVG 勾图标；未到达步骤 `text-secondary`）。
- 右侧主区：上边距 24px、左右 32px；标题 `20px / 600`（`text-primary`），说明 `12–13px`（`text-secondary`）；正文段落间用 `20px` 间距或 hairline 分隔。
- 底部操作栏高 `56px`（`bg-surface` + 顶 hairline）：左侧可放次要文本按钮（如“稍后安装 FFmpeg”），右侧放 `上一步`（次按钮）、`下一步 / 开始安装`（主按钮）、`取消`（文本/次按钮）。安装进行中隐藏“上一步”，保留可响应的“取消”。

#### 安装器（页面与阶段）
- **页 1 简介与目录**：软件名称、版本、简短说明（一行，不堆营销文案）；安装目录输入框 + `浏览…`（原生目录选择对话框）+ 磁盘可用空间/所需空间/负载包空间显示（空间不足时红字提示并禁用开始）；选项：创建桌面快捷方式（默认勾选）、创建开始菜单快捷方式（默认勾选）、安装完成后下载独立 FFmpeg 运行环境（默认勾选，标明“独立下载，不修改系统 PATH 或已有 FFmpeg”）。默认按每用户安装（免管理员），提供“为所有用户安装”入口但明确提示需要 UAC。
- **页 2 安装与 FFmpeg 双进度分区**（两条独立进度带，不混用）：
  - 上半区标题 `软件安装` + 百分比，下方 6px 进度条，阶段列表用细线小字显示：初始化 → 检查系统环境 → 准备文件 → 安装主程序 → 创建快捷方式 → 完成安装。
  - hairline 分隔线下方标题 `FFmpeg 独立运行环境`（若用户未勾选则显示“已跳过，可在应用内 FFmpeg 管理中随时下载”，不显示假 100%）。已启用时显示：目标版本（解析自官方发布页，不硬编码）、文件名、`已下载 / 总大小`、`速度 MB/s`、下载进度条、SHA256 徽标（`未开始` / `校验中`（不定态）/ `已通过`（ok）/ `校验失败`（alert））、安全解压与校验阶段状态。
  - 失败处理：下载失败给网络错误摘要和“重试下载”；SHA256 失败显示“已阻止解压与执行”，按钮变为“删除缓存并重新下载”；解压失败显示目标路径与权限/磁盘空间错误，不允许跳过校验继续。
- **页 3 完成页**：明确打勾状态图标（SVG，不用 emoji）+ “安装完成”，列出安装位置、FFmpeg 状态（已就绪 / 稍后由应用内引导下载）、可选“立即启动 Video Analyzer”复选框（默认勾选），主按钮“完成”。

#### FFmpeg 管理弹窗（应用内入口与首屏底部状态联动）
- 显示：当前已安装版本与构建来源（`gyan.dev` Release Full Static）、安装路径（只读可复制）、功能自检状态、许可证类型提示入口；下方才是下载/更新流程。
- 首次未安装：用留白 + 简洁线性图标说明“Video Analyzer 使用独立管理的 FFmpeg，不依赖也不修改系统 FFmpeg”，主按钮“下载 Release Full Static”。
- 进度四阶段分别可见：下载（进度%、大小、速度、可取消）→ SHA256 校验（校验文件来源域名 + 状态）→ 安全解压（目标目录与进度）→ 安装验证（`ffmpeg.exe / ffprobe.exe` 存在性、`ffmpeg -version`、对内置微型测试流执行探测，全部通过才写 `version.json` 为可用）。不执行未经 SHA256 验证的二进制，不修改 PATH。

#### 更新与修复界面
- 更新页：当前版本（`text-secondary`）与目标版本（`accent-text`）并排清晰显示，更新日志用纯标题 + 列表（最大高度内滚动，无网页卡片）；下载与签名校验进度条；`检查更新` → `下载更新` → `安装并重启`（Windows 下安装前主程序必须退出，提前在界面明确告知“安装时主窗口将关闭，完成后自动重新打开”）。
- 配置保护声明固定一行：更新不会删除 `settings.json` 与分析记录；迁移前自动备份配置，失败按原备份回滚。
- FFmpeg 更新在独立分区/独立按钮进行，不捆绑进主程序更新包进度。
- 修复模式：复用安装器同一窗口骨架，标题变为“修复 Video Analyzer”，默认只重装修正主程序文件与快捷方式，**不触碰**配置、分析记录、FFmpeg（除非用户主动勾选修复 FFmpeg 并单独确认）。

#### 卸载界面
- 首屏复选表逐项显示：`勾选框`、`类别名称 + 保护标签`、`预计占用`、`解析后的完整路径`（11–12px 等宽可折行，不省略到看不清）：

| 类别 | 默认状态 | 说明 |
|---|---|---|
| 主程序文件 | 锁定勾选（不可取消） | `VideoAnalyzer.exe`、`resources/`、应用 DLL/运行时资源 |
| 桌面与开始菜单快捷方式 | 默认勾选（可取消保留） | 仅删除属于本应用的 `.lnk` |
| FFmpeg 运行环境 | **默认不勾选** | 大体积、重新下载成本高，路径独立列出 |
| 用户配置 `settings.json` | **默认不勾选** | 个人偏好，明确属于个人数据 |
| 分析记录与导出历史 | **默认不勾选** | 用户保存的结果 |
| 缓存文件 | 默认不勾选 | 标明可再生，不自动替用户决定清理 |
| 日志文件 | 默认不勾选 | 用户排查问题可能仍需保留 |

- 点击底部主按钮文案动态变为 `卸载选中项`；若勾选了任何“用户数据 / FFmpeg / 缓存 / 日志”保护类别，先弹**二次确认模态框**：
  - 红/琥珀警告标题“以下数据将被永久删除且无法恢复”；
  - 列出**最终规范化后的绝对路径列表与合计大小**（后端再次做 realpath/canonicalize 校验，拒绝符号链接逃逸和盘根目录）；
  - 要求用户在输入框键入 `DELETE` 才解除禁用状态，确认按钮为 `danger-solid` 深红实心，默认焦点在“取消”。
- 执行阶段严格显示：`正在关闭程序` → `正在移除程序文件` → `正在清理快捷方式` → `正在处理用户数据` → `卸载完成`；完成后只提供“退出”按钮。

---

## 3. Windows 桌面交互与快捷键契约

### 3.1 文件与窗口习惯

- 原生菜单：`文件`（打开 `Ctrl+O`、最近打开子菜单、重新加载 `F5` / `Ctrl+R`、导出 CSV / 报告 `Ctrl+E`、退出 `Alt+F4`）、`编辑`、`视图`（深浅主题、侧栏 `Ctrl+B`、Inspector `Ctrl+I`、全屏 `F11`、重置缩放 `Ctrl+0`）、`分析`（开始/取消分析、跳至最大峰值 `P`、上一/下一峰值 `[` / `]`、运行帧级扫描）、`工具`（FFmpeg 环境管理、检查更新、首选项）、`帮助`（快捷键一览、许可证与第三方声明、关于）。
- 拖放：支持文件从资源管理器拖入窗口任意非输入位置；拖入时仅显示一个细线边框覆盖层提示“松开导入视频”；一次拖入多个文件时加入分析队列（不在后台偷偷同时跑满 CPU，串行队列 + 可取消）。非法格式给出明确提示，不修改原文件。
- 窗口最小尺寸建议 `1120 × 680`；`<1360px` 宽时右侧 Inspector 默认折叠为可唤出的抽屉式固定面板（带遮罩或推开式切换，绝不压缩曲线到不可读）。

### 3.2 首屏曲线鼠标与键盘映射

| 操作 | 结果 |
|---|---|
| 鼠标悬停 | 十字线 + 数据 Tooltip（桶区间、桶宽、视音频码率与包字节、关键帧标记） |
| 左键拖拽（主图区） | 框选区间；松手对齐当前桶并更新区间平均码率、峰值、最低值、包字节总量；单击空白清除 |
| 滚轮 | 以光标时间点为中心缩放时间轴（0.5s 到全片） |
| Shift + 滚轮 | 横向平移 |
| 中键拖拽 或 按住 Space + 左键拖拽 | 平移时间轴（文本输入聚焦时 Space 不劫持） |
| 缩略时间轴滑块 / 手柄 | 调整可视时间窗（ECharts `dataZoom` slider） |
| `V` / `A` / `T` | 切换视频 / 音频 / 合计曲线显隐（与图例点击状态双向同步） |
| `P` / `[` / `]` | 跳到最大峰值 / 上一显著峰值 / 下一显著峰值 |
| `R` / `Ctrl+0` / 双击主图 | 复位到全片时间轴 |
| `←` / `→`（`Shift` 加速） | 时间探针逐桶移动，读数同步到 Inspector 时间探针行 |
| `Esc` | 优先关闭菜单/弹窗，其次清除区间选择 |

---

## 4. 安装器技术路线评估（基于 2026-12-26 Tauri 2 官方文档实测核实）

参考官方文档：
- Windows Installer：https://v2.tauri.app/distribute/windows-installer/
- Updater：https://v2.tauri.app/plugin/updater/

### 4.1 官方能力边界（核实事实）

1. **NSIS**：官方支持 `tauri.bundle.windows.nsis.template`（自定义 `.nsi` 模板）、`installerHooks`（`NSIS_HOOK_PREINSTALL` 等 4 个宏）、`installMode`（默认 per-user 免管理员；`perMachine` 需管理员；`both`）与多语言。MSI/WiX 支持 `wix.template`、`fragmentPaths` 和各类 `*Refs`；构建 MSI 需 Windows 启用 VBSCRIPT 可选功能（官方文档明确警告否则 `light.exe` 可能失败）。
2. **以上自定义都是原生脚本/XML UI，不是 WebView GUI**。官方 Windows Installer 页面没有提供把 NSIS/WiX 向导整体替换成 HTML/React 界面的配置。
3. **Tauri Updater 在 Windows**：
   - 更新包强制签名校验（minisign `.sig` + `pubkey`），不可关闭；`bundle.createUpdaterArtifacts: true` 生成安装器与 `.sig`。
   - Windows `installMode` 三选一：`passive`（默认，弹一个原生小进度窗）、`basicUi`（弹需要交互的传统界面）、`quiet`（无进度反馈且**不能自行请求管理员权限**，仅适合 per-user 安装或当前已是管理员）。
   - 执行安装时 **Tauri 会自动退出主应用**（官方说明为 Windows 安装器限制），需用 `on_before_exit` 保存状态。
   - JS API 支持把 `download`（触发 `Started` / `Progress` / `Finished`）与 `install` 拆开，因此下载阶段可以显示自定义 UI，但 **NSIS 执行阶段 `passive` 仍会出现原生小进度窗，`quiet` 则存在一段主窗口已退出且无反馈的空窗期**。
4. **签名私钥路径风险**：`tauri signer generate` 默认输出到用户主目录（如 `~/.tauri/...`，本机即 C 盘）。未来在本机生成/使用时必须显式传 `-w <E盘指定路径>`，并用单次环境变量 `TAURI_SIGNING_PRIVATE_KEY_PATH` 传给构建子进程；私钥绝不提交 Git、不写系统环境变量、不在聊天中传递。

### 4.2 结论与推荐方案

用户硬约束是“安装/更新/修复/卸载全部采用同一设计 Token，不出现默认 Windows 向导，且不能只是漂亮外壳”。官方原生 NSIS/MSI UI 路径无法兑现这一点，因此推荐：

- **主交付：独立 Tauri GUI 安装/维护程序**（独立可执行文件，内部复用共享 Rust 安装核心 crate 与同一 `tokens.css` / `components.css`）：
  - **安装**：内嵌或从官方/项目发布源拉取签名负载包 → 校验 HTTPS 域名 + SHA256 + minisign 签名（用 `minisign-verify` crate 配同一公钥，不自己实现密码学）→ 同盘临时目录安全解压（逐条拒绝 `..`、绝对路径、盘符、符号链接/重解析点）→ 原子替换/回滚 → 创建 `.lnk`（用 `windows-rs` 调 `IShellLinkW` COM，不调用 PowerShell 脚本以免执行策略和中文编码问题）→ 写 `HKCU\...\Uninstall\VideoAnalyzer` 卸载项。
  - **更新**：主程序内使用自己的自定义更新页检查 HTTPS 签名清单（或读取 Tauri 兼容 JSON 的 `version / notes / pub_date / url / signature`，版本比较用 SemVer）→ 下载阶段在应用内显示真实进度和可取消 → 校验 SHA256 + minisign → 启动外部更新器进程并退出主程序（与 Tauri Windows 退出限制一致，但由我们自己的 GUI 继续显示更新安装进度，而不是弹 NSIS 原生窗）→ 同盘目录原子切换（旧目录改名 `.old-<ver>`，失败自动回滚）→ 重启新版本。
  - **修复**：同一维护程序带 `--repair` 参数进入修复页，只重放主程序文件与快捷方式，默认不触碰用户数据。
  - **卸载**：卸载入口调用维护程序的 `--uninstall` 模式（同一 GUI）。Windows 下运行中的 exe 不能删除自身，采用同盘父目录暂存助手：`E:\...\VideoAnalyzer` 的卸载进程先把自己复制到**同盘的** `<安装父目录>\.va-uninstall-<pid>\uninstall.exe`（避免跨盘到 C 盘 TEMP），再启动该副本并退出；副本等父进程退出后删除目标文件与用户明确勾选的数据，最后以 `CREATE_NO_WINDOW` 的 `cmd /d /c` 内联命令清理暂存目录（不落地 `.bat` 文件，避免非 ASCII 路径编码问题）。
  - **配置与用户数据保护**：安装和更新只替换程序目录内受管文件清单，从不覆盖 `data/settings.json` 与分析记录；卸载严格按第 2.11 节的默认保留与 `DELETE` 二次确认执行。
- **兼容性后备（非主界面路径）**：CI 仍可用 Tauri 官方 NSIS 目标产出标准 `-setup.exe` 供企业 IT 静默部署（`/S`），但它不作为面向本用户的主交付界面，也不与自定义维护程序交叉写同一个卸载注册表项（避免双卸载入口互相破坏）。项目内提供统一决定：正式版本只登记一套卸载信息指向我们的 GUI 维护程序。

### 4.3 本机测试沙箱约束（严格遵守用户磁盘规则）

- 本项目所有开发、预览、安装/更新/卸载测试的目标根目录一律放在 `E:\Workbuddy Projects` 内（例如 `.sandbox/install-root/`、`.sandbox/user-data/`），**绝不把测试安装写到 `C:\Program Files`、`%LOCALAPPDATA%\Programs` 或 C 盘用户配置目录**。
- 测试前备份/记录相关 HKCU 卸载键状态，测试后只清理测试自己创建的精确键名；真正执行安装、写注册表快捷方式前向用户说明影响范围并征得确认。
- FFmpeg 独立测试包下载到 `E:\Workbuddy Projects` 内的测试数据目录，绝不触碰 `E:\FFMPEG` 和系统 PATH。

---

## 5. 预览交付说明与验收边界

本阶段交付的高保真预览（`preview/`）：

- 使用真实的本地离线 **Apache ECharts 6.1.0** 和共享 `tokens.css` + `components.css`。
- 首屏内置的是可复现的**示意码率模型**（固定随机种子生成 0.1s 基础桶，含 VBR 场景突变、I 帧周期尖峰、VFR 时间间隔抖动、CBR 音频包、视频 PTS 前跳 2.4s 而音频继续的场景），所有页面常驻标注“设计示意数据 · 非真实文件分析”。
- 如果用户在预览里拖入或选择**本机真实视频文件**：预览只用浏览器 File API 显示**真实文件名与字节大小**，其余编码/码率字段显示“待 Rust/FFprobe 后端分析”，并停止展示示意曲线——绝不把示意曲线贴到真实文件名上冒充分析结果。
- 预览不发起 FFmpeg 下载、不写磁盘文件、不改注册表；导出按钮只展示 CSV 预览与复制，避免未经确认写入下载目录。所有安装/卸载/更新进度都是纯前端 UI 状态机演示，界面明确标注“界面交互演示”。
