# Mistvithra Video Analyzer — Windows 11 x64 专业视频码率与数据包分析工具

> **制作署名：本项目全程使用 Kimi K3.2 Flash 制作**
> **出品 / 维护者**：**Mistvithra**（[@FogGlass](https://github.com/FogGlass)） · **许可证**：MIT（独立进程调用的 FFmpeg 二进制按其原始 GPLv3 分发）
>
> **安装方式**：下载 Release 中的 **`VideoAnalyzer-Setup-0.1.0.exe`**（单文件自包含签名安装版，双击即装，**无需外部 zip 文件**）。
> **功能说明**：本版本**不提供自更新功能**；安装程序与卸载程序与主程序共用同一套 Design Tokens、主题与字体替换设置。完整上游致谢见 [`CREDITS.md`](./CREDITS.md)，构建说明见 [`BUILDING.md`](./BUILDING.md)。

## 参考与调用的前辈仓库（致谢）

| 前辈项目 | 仓库地址 | 关系说明 |
|---|---|---|
| **VideoEye** | https://github.com/xxboy61/VideoEye | 功能域参考（码率/数据包/帧率/GOP/编码信息分析方向）；界面与代码全新实现，未照搬。 |
| **Stringers** | https://github.com/komako-workshop/stringers | 第一阶段安装学习的 UI 设计技能与风格库（`flight-deck` 方向基底 + 本项目 Windows overrides）。 |
| **FFmpeg** | https://github.com/FFmpeg/FFmpeg | 媒体分析引擎（以独立 CLI 进程调用未修改二进制，GPLv3 静态构建；未链接入库）。 |
| **gyan.dev 构建仓库**（`GyanD/codexffmpeg`） | https://github.com/GyanD/codexffmpeg | Windows Release Full Static 官方推荐构建来源（`www.gyan.dev`）。 |
| **Tauri 2** | https://github.com/tauri-apps/tauri | 桌面框架与 IPC。 |
| **Apache ECharts** | https://github.com/apache/echarts | 码率与 FPS 曲线图表（Apache-2.0）。 |
| **React** / **Vite** | https://github.com/facebook/react · https://github.com/vitejs/vite | 前端 UI 与构建工具。 |

Rust 侧完整 crate 仓库清单（`tokio`、`serde`、`reqwest`、`sevenz-rust`、`zip`、`minisign-verify`、`windows-rs`、`winreg` 等，地址与许可证均经 `cargo metadata` 核实）见 [`CREDITS.md`](./CREDITS.md)。

### 真实运行截图

| 包级码率主视图 | 框选区间精确统计 |
|---|---|
| ![包级码率](preview/screenshots/release-e2e/02-vbr-bitrate-loaded.png) | ![区间统计](preview/screenshots/release-e2e/03-brush-selection-stats.png) |
>
> **最终实测结果（真实 Release 二进制）**：
> - `node scripts/verify-all.mjs` 全部通过：Token 对比度/零硬编码校验、`src/` CSS 零 hex/零悬空 Token 引用、7 个前端单测、`tsc --strict`、28 个 Rust 核心单测全过。
> - Rust 真实媒体 E2E（H.264 B 帧 / VFR / 双视频双音轨 / MPEG-TS / 取消 / 损坏文件）通过。
> - 主程序 Release GUI E2E（`tests/desktop/main-release-e2e.mjs`）：**41/41 通过**（真实 WebView2 CDP 鼠标点击、画布框选、悬停探针、键盘快捷键、CSV 导出、I/P/B 与 GOP、多流切换、损坏与取消、字体导入与伪造拒绝、实时预览与 Esc 回滚、重启持久化、主程序菜单启动维护程序并安全退出主窗口）。
> - 维护程序 Release GUI E2E（`tests/desktop/maint-release-e2e.mjs`）：**44/44 通过**（发布构建拒绝未签名负载、攻击者私钥签名被固定公钥拒绝、真实 minisign 签名安装 v0.1.0、数据全保留更新 v0.1.1、损坏文件修复、`DELETE` 后端门槛卸载、非清单个人文件完整保留、自清理助手清除运行中的维护 exe、真实桌面/开始菜单零快捷方式改动）。

一款现代化桌面视频分析软件，参考 [VideoEye](https://github.com/xxboy61/VideoEye) 的功能域重新设计，不照搬其界面与交互。
主程序、安装程序、更新程序、修复程序和卸载程序**共享完全同一套 Design Tokens 与字体/主题设置**，不使用 NSIS/MSI 默认安装向导界面。

## 核心能力（全部基于真实数据，零静态假数据）

- **视频导入与编码信息识别**：支持 MP4、MKV、MOV、WebM、AVI、TS、M4V；识别真实容器、视频/音频编码、分辨率、帧率、时长、码率、像素格式与色彩/HDR 标签；无法识别的字段留空不编造；损坏文件明确报错。
- **包级码率曲线（核心）**：
  - 通过独立私有管理的 `ffprobe -show_packets` 读取真实 `pts_time / dts_time / size / flags / stream_index` 数据包并逐行流式解析，大文件不会把原始数据一次性塞进前端内存。
  - 码率严格按 `桶内真实数据包总字节数 × 8 / 桶实际时长` 计算，绝不把文件大小平均摊到每秒。
  - 正确处理 B 帧导致的 PTS 非单调回跳（`BTreeMap` 时间索引 + DTS 到达顺序断档检测，避免把 B 帧重排误报为时间戳断档）、负起始时间戳（与细桶网格对齐原点）、time_base 换算（FFprobe 输出的 `pts_time/dts_time` 已按流 `time_base` 转为秒）、多视频流与多音轨独立分离。
  - 桶宽调整（0.1 / 0.5 / 1 / 2 / 5 秒）采用整数 `div_euclid` 分组到粗桶，跨桶宽严格字节守恒、不重复计数、不丢尾桶；PTS 与 DTS 重新扫描各自保持字节守恒。
  - 视频包均值、音频均值、视音频合计与**容器文件平均码率（`文件字节×8/时长`，含封装开销）**在界面上明确分开标注，绝不混淆。
- **曲线交互与区间统计**：
  - 悬停查看时间、视频/音频码率、包字节数、关键帧包数与 flags 说明（诚实提示：`packet.flags` 只能可靠识别关键帧 `K`，P/B 类型必须来自帧扫描）。
  - 滚轮缩放、Shift+滚轮/中键/Space+拖动平移、左键框选区间；双击或 `R` 复位全图。
  - 区间统计由 **Rust 后端在完整精度细桶上直接计算**（平均/峰值/最低非断档码率、字节数、关键帧数量与均距、真实 0 字节断档桶计数），不会因前端抽稀产生均值偏差。
  - 时间戳断档以斜线纹理标出，真实无包区间显示为 `0 bps` 而不是平滑连线伪造有码率（`connectNulls: false`、`smooth: false`）。
- **峰值定位**：支持最高码率片段（`P`）、相邻峰值跳转（`[` / `]`）、突增与波动分析定位。
- **帧率、I/P/B 与 GOP 分析**：按需启动真实帧级扫描（`ffprobe -show_frames` 读取 `pict_type / key_frame / pkt_size`），计算 FPS 曲线（可识别 VFR）、I/P/B 帧数与字节分布、GOP 列表与平均 GOP 间隔；点击 GOP 可跳回码率曲线选区。支持进度与取消。
- **数据导出**：CSV（元数据说明 + 曲线桶数据）与 JSON 报告，原子写入用户明确指定或确认的路径。
- **字体替换功能（三路独立设置）**：
  - **界面主字体 / 中文回退字体 / 数据等宽字体**三路独立配置；中文回退去重，保证汉字有明确回退不变成方框。
  - 三种来源：内置预设、本机系统已安装字体（`winreg` 只读遍历 HKLM/HKCU 字体注册表值，不修改注册表）、导入本地字体文件（`.ttf / .otf / .ttc / .woff / .woff2`，≤32MB）。
  - 导入时严格校验文件魔数、sfnt 表目录越界、`head` 表存在与非空表偏移合法性，并从 `name` 表读取真实 family 名（nameID 16 优先于 1）；伪造 `.ttf` 会被拒绝。
  - 字体文件**复制进软件私有字体库** `data/fonts/library`（按 SHA256 前 16 位命名去重），通过 CSS `FontFace`（内部别名 `va-custom-<id>`）加载，**绝不复制进 `C:\Windows\Fonts` 或写入系统字体注册表**，也绝不修改用户原始字体文件。
  - 实时预览与取消回滚（Esc / 取消恢复打开前快照）、等宽测量提示、`tabular-nums` 始终保留、ECharts 坐标轴刻度字体同步更新。
  - 持久化到 `data/settings.json`；**主程序与维护程序读取同一份 `settings.json` 和同一个 `data/fonts/library`**，重启后自动恢复字体与 `FontFace`。
  - 删除字体库内自定义字体时，先清理 `settings.json` 中对它的引用再删除软件私有副本。

## 独立 FFmpeg 运行环境（不依赖、不触碰系统已有 FFmpeg）

- **来源**：运行时从 `ffmpeg.org/download.html` 指向的官方 Windows 构建页 `https://www.gyan.dev/ffmpeg/builds/` 解析当前 **Release Full Static**（`ffmpeg-release-full.7z`，非 Essentials、非 Shared、非 git 快照）；版本号、下载地址、`.sha256` URL 均动态解析，不写死在代码中。
- **可信域与许可证门控**：仅允许 `https://www.gyan.dev`（重定向同样限制在该域，最多 4 跳）；下载前核验发布页包含 `static and licensed as GPLv3` 声明。
- **SHA256 门控类型设计**：未通过官方 SHA256 校验的归档在 Rust 类型层无法构造 `VerifiedArchive` 令牌，无法进入解压；SHA256 失败即删除坏包。
- **安全解压**：`spawn_blocking` 执行不阻塞 UI；逐项校验 `safe_relative_path`（拒绝盘符/绝对路径/`..`）、拒绝 NTFS 重解析点（`0x0400`）与符号链接、`canonicalize` 父目录包含检查、总解压字节与磁盘空间上限（防压缩炸弹）；支持取消并清理失败暂存目录。
- **下载韧性与本地归档复用**：HTTP `Range` 断点续传（强制校验 `206 Partial Content` 与 `Content-Range` 起点，防拼接损坏）、跨进程 `.part` 文件排他锁、30 秒无数据停滞重连、近 6 秒均速 <30 KB/s 主动断开换新 TCP 连接、禁用慢连接池复用（`.pool_max_idle_per_host(0)`）；支持保留断点重试或删缓存整包重下、可选直连绕过代理。**本地已下载的 `.7z` 若复核官方 SHA256 一致直接复用跳过重下**；解压或自检失败也保留该已验证归档，重试不再重复下载 75 MB。
- **解压真实进度与暂存清理**：纯 Rust `lzma-rust` 解压约 700 MB 大文件需 2–4 分钟（CPU 密集），进度条按「实时已写出字节 ÷ 7z 文件头精确未压缩总字节」显示真实百分比（单文件内每 160ms 节流上报，实测大文件解压全程字节增长最大间隔 <0.9 秒），并显示已用时间；启动时自动清理上次失败遗留的 `staging/extract-*` 等临时目录，成功或失败退出均有 RAII 守卫清理全部暂存目录。自检与目录切换对 Windows Defender 瞬时文件占用自动重试。
- **真实自检与运行前复核**：暂存区中执行 `ffmpeg -version`、`ffprobe -version` 和内存生成的真实 440Hz WAV 解码 + JSON 流探测自检，全部通过后才原子切换为正式 `data/ffmpeg/bin` 并写入 `version.json`（记录版本、来源、官方 SHA256、精确源码 commit URL、configure 参数、二进制 SHA256）。**每次分析前重新计算 `ffmpeg.exe` 与 `ffprobe.exe` 完整 SHA256 核对**，杜绝二进制被替换后执行。
- **许可证履约**：归档的 `LICENSE`（GPL-3.0 全文）与 `README.txt` 自动归档到 `data/ffmpeg/licenses/`；随包提供 `resources/licenses/FFMPEG-GPL-NOTICE.txt`（GPLv3 源码对应获取说明与独立进程关系声明）、`GPL-3.0.txt` 与根目录 `THIRD_PARTY_NOTICES.txt`。软件仅独立进程调用未修改的 CLI 程序，不静态链接 libffmpeg。

## 安装与卸载（单文件内嵌签名安装包，自更新暂不提供）

- **自更新暂不提供**：按产品决定本版不做自更新；界面顶部只有「安装 / 卸载」，主程序菜单也不提供更新入口（后端 `--mode update/repair` 仅保留给开发者命令行验证）。
- **单文件自包含安装包 `VideoAnalyzer-Setup-<version>.exe`**：构建期把经 minisign 签名的主程序负载包直接嵌入安装器二进制（`installer-app/build.rs` 拷贝至 `OUT_DIR`，Rust `include_bytes!` 编译进 exe）；**公钥、签名文本与 SHA256 在编译期固定在二进制内**。用户拿到这一个 exe 双击即可安装，无需外部 zip、无需手动选择负载包，公钥也绝不接受外部覆盖。默认界面只显示内嵌包信息（高级折叠里仍保留开发者使用外部负载的入口）。
- 独立 Tauri 2 GUI（原生 Windows 窗口装饰，复用 `packages/design-tokens` 的 `tokens.css`、`components.css`、`ThemeProvider` 和同一个 `FontSettingsDialog`）。不使用 NSIS/MSI 默认向导。
- 安装时除事务写入负载文件外，会把安装程序自身复制为 `<安装目录>\VideoAnalyzer-Maintenance.exe` 并登记进 `.video-analyzer-manifest.json`（因此安装后卸载/清理无需再带 zip，且卸载能正确清除它）。
- **负载安全模型（后端强制）**：
  1. 外层 ZIP 完整 SHA256 必须匹配；
  2. **minisign（Ed25519）签名强制验证**——安装构建（release）绝不接受未签名负载（`allow_unsigned_for_test` 受 `debug_assertions` 编译期硬限制，内嵌安装固定传 `false`）；
  3. 内嵌安装只信**编译期固化在二进制内的公钥**；若开发者通过外部负载模式安装，公钥也只信 `--pubkey` / 可信 `resources/update_pubkey.txt` / `<data>/update_pubkey.txt`，**绝不盲信负载旁边的 `.pubkey`**；
  4. `manifest.json` 文件列表与 ZIP 内文件集合精确相等（防未登记 DLL 侧加载）、禁止包含 `data/`、`logs/` 与符号链接；
  5. 暂存解压时逐文件比对清单中的字节数与 SHA256，任何不一致直接拒绝。
- **事务写入与回滚**：目标目录非空且无 `.video-analyzer-install` 受管标记时拒绝写入（防止覆盖任意文件夹）；每个文件先写 `.va-new-*` 临时文件并二次校验 SHA256，再把旧文件改名旁置为 `.va-old-*`；出错或用户取消即完整回滚已发布文件，提交后才清理旁置旧文件；**绝不删除或覆盖未列入程序清单的用户文件**。
- **系统集成默认关闭（安全默认）**：安装、修复、卸载界面默认**不勾选** HKCU 注册表与快捷方式写入；用户显式勾选授权后才写入当前用户 `HKCU\...\Uninstall\VideoAnalyzer` 和指向当前安装目录的 `.lnk`（覆盖或删除 `.lnk` 前核对目标路径，绝不碰指向别处的同名快捷方式）。
- **安装与 FFmpeg 双进度物理分离**：软件安装进度带（真实后端阶段：初始化 → 检查系统环境 → 准备文件 → 安装主程序 → 创建快捷方式 → 完成）与 FFmpeg 独立进度带分开渲染，FFmpeg 失败可单独重试，绝不混成一条百分比。关闭窗口时先取消任务并等待回滚完成后才退出进程。
- **卸载保护**：
  - 无 `.video-analyzer-install` 标记拒绝卸载；
  - 默认只移除受管程序文件与快捷方式；FFmpeg、配置与字体库、分析记录与导出、缓存、日志**全部默认保留**；
  - 勾选任何受保护类别后，前端必须输入大写 `DELETE`，后端 `UninstallSelection::validate()` 在删除任何字节前再次独立校验；
  - 卸载前先探测主程序 exe 是否被占用，被占用则**在零删除前干净中止**并明确提示先退出主程序；
  - 只删除清单内文件和已勾选类别，绝不 `remove_dir_all` 整个安装目录；个人非清单文件原样保留；安装根目录只有在完全为空时才移除。
  - 若维护程序正从目标安装目录内运行，自身 exe 由退出后的独立隐藏清理助手删除（先校验助手文件名前缀与同父目录，不弹黑框）。

## 技术架构

```text
packages/design-tokens/       单一 Token 源 tokens.json -> tokens.css / tokens.ts / tokens.js + 共享 components.css + verify.mjs
crates/va-core/               纯 Rust 核心库（无 Tauri 依赖，可独立测试）
  src/analysis/               probe / 流式 compact 包解析 / 聚合桶与精确区间统计 / 峰值 / 帧与 GOP / 导出
  src/ffmpeg/                 官方源解析 / 韧性断点下载 / SHA256 门控令牌 / 防路径穿越解压 / 自检与版本记录
  src/fonts.rs                sfnt/WOFF 校验、name 表字族解析、系统字体只读枚举、私有字体库
  src/settings.rs             原子 settings.json 持久化
  src/install/                负载 SHA256 + minisign 验证、事务安装与回滚、受保护卸载与预检锁
src-tauri/                    主 Tauri 2 程序 (VideoAnalyzer.exe)：IPC 命令、异步任务、事件、缓存会话（上限 4 个）
installer-app/                单文件安装器 / 卸载器 Tauri 程序 (VideoAnalyzer-Setup-<ver>.exe → 安装后为 VideoAnalyzer-Maintenance.exe)：安装/卸载 GUI + 编译期内嵌签名负载
src/                          React 19 + TypeScript 前端
  components/chart/           BitrateChartEngine（纯 ECharts 类）与 BitrateChart（React 包装）分离
  features/analysis/          会话状态机、媒体信息、码率工作台、Inspector
  features/frames/            FPS 曲线、I/P/B 与 GOP 面板
  features/fonts/             FontSettingsDialog（主程序与维护程序共用）
  features/ffmpeg/            独立 FFmpeg 管理面板
  features/export/            CSV / JSON 导出对话框
  maintenance/                维护程序 React 界面（与主程序共享 Token 和 ThemeProvider）
preview/                      第二阶段经批准的设计预览（自包含 HTML/JS 与截图）
scripts/                      MSVC 环境隔离、构建、负载打包签名、统一验证、WebView2 CDP 桌面 E2E 驱动
tests/                        Rust 单测/真实媒体 E2E、前端单测、桌面真实 exe E2E
```

## 快捷键与鼠标交互

| 快捷键 / 操作 | 功能 |
|---|---|
| `Ctrl+O` | 打开视频（多选进入串行分析队列） |
| 拖入文件 | 原生 OS 拖放导入（Tauri `dragDropEnabled`） |
| `Ctrl+,` 或工具栏「字体」按钮 | 打开字体替换设置 |
| `Ctrl+Shift+D` | 深色 / 浅色主题切换 |
| `V` / `A` / `T` | 切换视频曲线 / 音频独立泳道 / 视音频合计曲线显隐 |
| 滚轮 / `Shift`+滚轮 | 以光标为中心缩放时间轴 / 平移 |
| 左键拖动 | 框选时间区间，后端计算选区精确统计 |
| 中键拖动 / `Space`+左键 | 平移时间轴 |
| `P` / `[` / `]` | 跳到最高峰值 / 上一显著峰值 / 下一显著峰值 |
| `R` 或双击曲线 | 复位全片时间轴 |
| `Ctrl+E` | 导出 CSV / JSON |
| `F5` 或 `Ctrl+R` | 重新分析当前文件 |
| `Esc` | 清除选区或关闭弹窗（弹窗关闭后焦点归还触发按钮） |

## 构建、测试与打包

详见根目录 [`BUILDING.md`](./BUILDING.md)。简版：

```bash
# 1. 全量静态/单元验证（Token 对比度与零硬编码、CSS 审计、前端单测、tsc、Rust 单测）
node scripts/verify-all.mjs

# 2. 真实媒体 E2E（需先在 E 盘 .sandbox/appdata 装好独立 FFmpeg，或先运行主程序下载）
node scripts/with-msvc-env.mjs cargo test -p va-core --test real_media_e2e -- --ignored --nocapture --test-threads=1

# 3. 构建单文件自包含安装包 VideoAnalyzer-Setup-<version>.exe（推荐交付形态）
node scripts/build-installer.mjs

# （可选）只构建主程序与基础维护 exe，不内嵌负载
node scripts/build-windows.mjs

# 4. 安装包真实端到端测试（单 exe 无外部 zip 安装 → 已安装主程序启动 → DELETE 卸载与个人文件保留）
node tests/desktop/installer-embedded-e2e.mjs

# 5. 真实 Release exe 桌面 GUI 端到端测试（WebView2 CDP 驱动真实鼠标/键盘/后端）
node tests/desktop/main-release-e2e.mjs
node tests/desktop/maint-release-e2e.mjs
```

## 诚实边界说明（不做虚假宣传）

- **音频波形与画面质量分析（VMAF/PSNR/SSIM）**：架构已预留模块目录与流模型，第一版未伪造波形或质量分数展示。
- **音频曲线显示方式**：音频独立 kbps 泳道以虚线呈现，横轴与视频时间轴对齐。
- **HKCU 与真实桌面/开始菜单快捷方式写入**：代码已实现（使用 `windows` crate COM `IShellLinkW` 与 `winreg`），按本机磁盘/系统安全约束，自动化测试全部在 `allow_system_integration=false` 沙箱模式下执行，**未在用户真实桌面/开始菜单和注册表执行写入测试**；界面默认不勾选该项，且必须由用户手动勾选授权。
- **公钥分发**：维护程序信任锚通过 `--pubkey` 或可信 `resources/update_pubkey.txt` 提供。正式对外发布时，发布方应将正式 minisign 公钥内置到发布引导器 `resources/update_pubkey.txt`（或编译期常量），妥善离线保管私钥，切勿把 `.pubkey` 与负载 ZIP 放在同一不可信下载源中单独信任。
