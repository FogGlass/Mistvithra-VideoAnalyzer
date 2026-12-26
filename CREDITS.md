# 署名与上游鸣谢 (Credits & Upstream Attribution)

## 制作署名

- **本项目全程使用 Kimi K3.2 Flash 制作**（需求梳理、UI 视觉体系与 Design Tokens、Rust 核心分析引擎、Tauri 2 桌面与维护程序、React 前端、安装/卸载逻辑、测试与构建发布脚本均由 Kimi K3.2 Flash 协助完成）。
- **项目出品 / 维护者**：**Mistvithra**（GitHub [@FogGlass](https://github.com/FogGlass)）。
- **本仓库代码许可证**：MIT（见 [`LICENSE`](./LICENSE)）。

---

## 参考与调用的前辈仓库（全部链接经 GitHub API 实测可达）

### 功能与设计参考（直接启发方向，未照搬界面代码）

| 项目 / 仓库 | 地址 | 许可证 | 本项目怎么用的 |
|---|---|---|---|
| **VideoEye**（`xxboy61/VideoEye`） | https://github.com/xxboy61/VideoEye | MIT | **功能域参考**：视频码率曲线、帧率、数据包、关键帧与 GOP、编码信息、音视频分离等功能方向参考自它；界面布局、视觉语言和实现代码均为全新编写，不照搬其界面与交互。 |
| **Stringers**（`komako-workshop/stringers`） | https://github.com/komako-workshop/stringers | MIT | **UI 设计方法与风格库**：第一阶段按任务书执行 `npx skills add komako-workshop/stringers` 安装学习（锁定的 commit `b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d`，记录于 `skills-lock.json`）。第二阶段选定其风格库中的极简深色 `flight-deck` 方向作为基底，叠加本项目 `DESIGN.md` 中的 Windows 桌面覆盖规则（`Project overrides`）。仓库中的 `skills-lock.json` 记录了来源与哈希；第三方技能副本本身不随本仓库重复分发。 |

### 媒体处理引擎（运行时下载并独立进程调用，未静态链接入库）

| 项目 / 仓库 | 地址 | 许可证 | 本项目怎么用的 |
|---|---|---|---|
| **FFmpeg**（`FFmpeg/FFmpeg`） | https://github.com/FFmpeg/FFmpeg | 上游多许可证（LGPL/GPL）；本软件所选 gyan.dev Release Full Static 构建明确为 **GPLv3** | **核心媒体引擎**：通过软件私有管理的 `ffmpeg.exe` / `ffprobe.exe` 独立命令行进程读取容器信息、数据包时间戳与大小、帧 `pict_type`。不把 libav* 链接进主程序。对应源码 commit 与精确版本写入每次安装后的 `data/ffmpeg/version.json`（本项目实测构建 9.1 对应 commit `74e4393595`）。 |
| **gyan.dev FFmpeg Windows 构建脚本**（`GyanD/codexffmpeg`） | https://github.com/GyanD/codexffmpeg （官方页面 https://www.gyan.dev/ffmpeg/builds/ ） | 构建脚本仓库自有说明；产出的 Full Static 二进制按发布页声明以 **GPLv3** 分发 | **FFmpeg Windows Release Full Static 预编译构建来源**：程序只从官方入口 `ffmpeg.org/download.html` 指向的 `www.gyan.dev` 域解析 `ffmpeg-release-full.7z` 与 `.sha256`，SHA256 验证通过前不解压、不执行。 |

### 桌面框架、前端与图表核心依赖

| 项目 / 仓库 | 地址 | 许可证 | 用途 |
|---|---|---|---|
| **Tauri 2**（`tauri-apps/tauri`） | https://github.com/tauri-apps/tauri | MIT / Apache-2.0 | Windows 桌面窗口容器、Rust↔前端 IPC、原生文件拖放。 |
| **Tauri 官方插件集**（`tauri-apps/plugins-workspace`，使用 `tauri-plugin-dialog`） | https://github.com/tauri-apps/plugins-workspace | MIT / Apache-2.0 | 原生文件/目录选择与保存对话框。 |
| **Apache ECharts**（`apache/echarts`） | https://github.com/apache/echarts | Apache-2.0 | 码率曲线、音频泳道、FPS 曲线 Canvas 图表引擎（版本 6.1.0）。 |
| **React / React DOM**（`facebook/react`） | https://github.com/facebook/react | MIT | 主程序与安装/卸载 GUI 的前端组件框架。 |
| **Vite**（`vitejs/vite`） | https://github.com/vitejs/vite | MIT | 前端开发与生产打包构建工具。 |
| **TypeScript**（`microsoft/TypeScript`） | https://github.com/microsoft/TypeScript | Apache-2.0 | 前端与共享类型严格类型系统。 |

### 核心 Rust 开源库（仓库地址与许可证均取自 `cargo metadata` 实测字段）

| Crate | 仓库地址 | 许可证 | 用途 |
|---|---|---|---|
| `tokio` / `tokio-util` | https://github.com/tokio-rs/tokio | MIT | 异步运行时、子进程与超时/取消管理。 |
| `serde` / `serde_json` | https://github.com/serde-rs/serde · https://github.com/serde-rs/json | MIT OR Apache-2.0 | 数据模型序列化与 JSON 解析。 |
| `reqwest`（rustls） | https://github.com/seanmonstar/reqwest | MIT OR Apache-2.0 | HTTPS 官方源解析与流式断点续传下载。 |
| `sevenz-rust` / `lzma-rust` | https://github.com/dyz1990/sevenz-rust | Apache-2.0 | 纯 Rust 安全解压 7z 官方 Full Static 归档。 |
| `zip` | https://github.com/zip-rs/zip2 | MIT | 签名安装负载 ZIP 打包与读取。 |
| `minisign-verify` / `minisign` | https://github.com/jedisct1/rust-minisign-verify · https://github.com/jedisct1/rust-minisign | MIT | 负载 Ed25519 minisign 签名验证（`minisign` 仅用于打包签名工具）。 |
| `windows`（windows-rs） | https://github.com/microsoft/windows-rs | MIT OR Apache-2.0 | COM `IShellLinkW` 快捷方式与文件属性安全判断。 |
| `winreg` | https://github.com/gentoo90/winreg-rs | MIT | 只读枚举系统字体注册表，可选 HKCU 卸载项登记。 |
| `sha2` / `hex` | https://github.com/RustCrypto/hashes · https://github.com/KokaKiwi/rust-hex | MIT OR Apache-2.0 | SHA256 哈希计算与十六进制编码。 |
| `fs2` | https://github.com/danburkert/fs2-rs | MIT / Apache-2.0 | 真实磁盘可用空间检查与跨进程文件排他锁。 |
| `regex` / `url` / `thiserror` / `futures-util` | https://github.com/rust-lang/regex · https://github.com/servo/rust-url · https://github.com/dtolnay/thiserror · https://github.com/rust-lang/futures-rs | MIT / Apache-2.0 双许可 | 文本解析、URL 域白名单校验、错误模型与异步流处理。 |

---

## 许可证与商标说明

- `FFmpeg` 是 FFmpeg 项目的注册商标/项目名称；本项目不隶属于 FFmpeg 官方，仅在用户授权下下载并独立调用官方推荐构建方提供的未修改可执行程序。
- `Video Analyzer` 为项目暂定名称，仓库与品牌署名标识使用 **Mistvithra**。
- 本鸣谢文档如实记录参考、工具与依赖来源，不暗示上述前辈项目为本项目背书。
