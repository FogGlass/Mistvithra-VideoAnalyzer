# Video Analyzer — Windows 11 x64 构建与测试说明

本文说明如何在 **严格不污染 C 盘 / 不修改 D 盘 / 不改系统环境变量** 的前提下，从源码构建 `VideoAnalyzer.exe`、`VideoAnalyzer-Maintenance.exe`、打包签名负载，并运行全部测试。

## 1. 前置条件

| 组件 | 版本 / 位置要求 |
|---|---|
| Windows | Windows 11 x64（已安装 Evergreen WebView2 Runtime） |
| Rust MSVC 工具链 | `x86_64-pc-windows-msvc`（本机实测 `1.98.1`），通过 rustup 安装 |
| MSVC 2022 Build Tools | VS 2022 C++ x64 生成工具与 Windows 10/11 SDK（`cl.exe` / `link.exe` / `lib.exe`） |
| Node.js | ≥ 22.6（使用内置 `node:test`、`--experimental-strip-types` 与全局 `WebSocket`） |
| pnpm | `12.30.1`（仓库 `packageManager` 字段指定；本机工作区位于 `.tools/pnpm`） |

**本项目不会调用 `vcvars64.bat`**：因为它内部会调用 `reg.exe`（在部分安全沙箱中被拦截），并修改进程环境。`scripts/msvc-env.mjs` 直接从 `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC` 与 `Windows Kits\10` 目录版本号构造 `INCLUDE`、`LIB`、`PATH`、`CC`、`AR`，并调用显式 `rustc.exe` / `cargo.exe`。

## 2. 磁盘与缓存隔离（重要）

`scripts/msvc-env.mjs` 强制把所有编译缓存写入当前项目所在盘（E:）：

- `CARGO_HOME` → `<workspace>\.cache\cargo-home`（内含 `config.toml` 写 `check-revoke = false` 以规避离线环境 CRL 吊销检查失败；仅对子进程生效，不改全局 Git 配置）
- `CARGO_TARGET_DIR` → `<workspace>\target`
- `TEMP` / `TMP` → `<workspace>\.tmp\tool-tmp`
- npm 缓存 / pnpm store / XDG cache → `<workspace>\.cache\*`
- Rust 测试里的 `std::env::temp_dir()` 因此也落在 `<workspace>\.tmp\tool-tmp`，不会写 C 盘。

pnpm 12 默认拦截依赖的构建脚本；本仓库 `pnpm-workspace.yaml` 使用 pnpm 12 新语法 **仅放行 esbuild**，其余依赖构建脚本全部禁止：

```yaml
allowBuilds:
  esbuild: true
```

安装依赖（全部缓存落 E 盘）：

```bash
node scripts/with-msvc-env.mjs pnpm install
```

## 3. 构建产物

### 推荐：构建单文件自包含安装包 `VideoAnalyzer-Setup-<version>.exe`

```bash
node scripts/build-installer.mjs
# 可选指定离线签名密钥目录（目录内需有 minisign.key / minisign.pub / minisign.pub.b64；缺失会自动生成新的）
node scripts/build-installer.mjs --key-dir "E:\path\to\signing-keys"
```

这个脚本做什么：
1. 构建 Design Tokens、`tsc --noEmit`、`vite build`；
2. `tauri build --no-bundle` 构建 `target/release/VideoAnalyzer.exe`；
3. 用 `pack_payload` 示例把 `VideoAnalyzer.exe + VERSION.txt + 许可证` 打成负载 ZIP 并用 Ed25519 minisign **签名**（**刻意不把维护程序 exe 放进 payload**，避免自引用膨胀）；
4. 通过环境变量 `VA_EMBEDDED_PAYLOAD_ZIP` 触发 `installer-app/build.rs` 把 `payload.zip`、`.minisig`、`.sha256`、`.pubkey` 复制到 `OUT_DIR` 并开启 `cfg(va_embedded_payload)`，Rust 用 `include_bytes!` / `include_str!` 把负载与公钥编译进安装器二进制（**私钥不会进入二进制，也不会进入 `OUT_DIR`**）；
5. 构建 `installer-app`（`tauri build --no-bundle`），输出 **`dist-release/VideoAnalyzer-Setup-<version>.exe`**。

运行时行为：用户拿到这一个 exe 双击，默认只显示内嵌包信息（公钥编译期固化，外部无法替换），安装后自动把自身复制为 `<安装目录>\VideoAnalyzer-Maintenance.exe` 并写进安装清单；卸载也从它启动。
本版本**自更新不开放**：安装/卸载界面顶部只有「安装 / 卸载」两个入口；后端 `--mode update` 仅保留给开发者测试命令行（`maint-release-e2e.mjs` 覆盖）。

### 可选：构建不带内嵌负载的两个裸 Release exe

```bash
node scripts/build-windows.mjs
```

脚本依次执行：
1. 生成 Design Tokens（`tokens.css`、`tokens.ts`、`tokens.js`）；
2. `tsc --noEmit` 严格类型检查；
3. `vite build`（多页入口 `index.html` 与 `maintenance.html` 输出到 `dist/`）；
4. 分别在 `src-tauri` 和 `installer-app` 目录执行 `tauri build --no-bundle`。

**为什么使用 `--no-bundle`？**
- 避免 Tauri CLI 下载 NSIS / WiX 工具链到 C 盘缓存；
- 避免 WiX 依赖 Windows VBSCRIPT 组件的问题；
- 我们的安装、更新、修复、卸载由**自己的 Tauri GUI 维护程序**负责，不需要 NSIS 安装向导外壳。

输出位置：
- `target/release/VideoAnalyzer.exe`
- `target/release/VideoAnalyzer-Maintenance.exe`

其他参数：
- `node scripts/build-windows.mjs --debug`：构建 Debug 版本（含 `debug_assertions`）。
- `node scripts/build-windows.mjs --main-only` / `--maint-only`：只构建其中一个。
- 直接命令行构建也可使用：`node scripts/with-msvc-env.mjs tauri build --no-bundle`（工作目录需位于对应 crate 目录；脚本已封装）。

### 便携直接运行 vs 安装目录运行

- **直接运行 `target/release/VideoAnalyzer.exe`**：默认数据目录为 `<exe所在目录>\data`（即 `target\release\data`）。
  可通过环境变量 `VA_DATA_DIR` 或命令行 `--data-dir <路径>` 指定数据目录（例如指向已安装 FFmpeg 的数据目录）。
- **安装到目标目录运行**：负载包含 `VideoAnalyzer.exe`、`VideoAnalyzer-Maintenance.exe`、`VERSION.txt`、`resources/licenses/*`、`THIRD_PARTY_NOTICES.txt`。安装后主程序默认读写 `<安装目录>\data`（`settings.json`、`fonts/library`、`ffmpeg/`、`exports/`），维护程序默认读取同一 `<安装目录>\data`。

## 4. 打包与签名维护负载（供安装 / 更新 / 修复测试或发布）

使用工具脚本（内部调用 `crates/va-core/examples/pack_payload.rs`）：

```bash
# 打包并用指定私钥目录的 minisign 密钥签名（若密钥不存在会自动生成一对 Ed25519 本地密钥）
node scripts/pack-payload.mjs --version 0.1.0 --key-dir "E:\Workbuddy Projects\.sandbox\signing" --out-dir "E:\Workbuddy Projects\.sandbox\payloads"
```

产物（假设输出 `VideoAnalyzer-0.1.0-payload.zip`）：
- `VideoAnalyzer-0.1.0-payload.zip`：包含 `manifest.json`（版本 + 逐文件路径/大小/SHA256）
- `VideoAnalyzer-0.1.0-payload.zip.sha256`：外层 ZIP SHA256 旁车
- `VideoAnalyzer-0.1.0-payload.zip.minisig`：minisign 预哈希签名
- `VideoAnalyzer-0.1.0-payload.zip.pubkey`：公钥 Base64（方便你部署到可信位置，**程序不会自动把它当信任锚使用**）

将公钥放到维护程序的可信位置（三选一）：
1. 启动参数 `--pubkey <Base64公钥>`（推荐引导器使用）；
2. `<VideoAnalyzer-Maintenance.exe 所在目录>\resources\update_pubkey.txt`；
3. `<data>\update_pubkey.txt`。

然后启动维护程序：

```powershell
# 安装
.\VideoAnalyzer-Maintenance.exe --mode install --install-dir "E:\Apps\VideoAnalyzer" --payload "E:\pkgs\VideoAnalyzer-0.1.0-payload.zip" --pubkey "RW..."

# 更新（也可在主程序菜单「工具 → 版本更新 / 打开更新程序…」启动维护程序）
.\VideoAnalyzer-Maintenance.exe --mode update --install-dir "E:\Apps\VideoAnalyzer" --payload "E:\pkgs\VideoAnalyzer-0.2.0-payload.zip" --pubkey "RW..."

# 修复
.\VideoAnalyzer-Maintenance.exe --mode repair --install-dir "E:\Apps\VideoAnalyzer" --payload "E:\pkgs\VideoAnalyzer-0.2.0-payload.zip" --pubkey "RW..."

# 卸载
.\VideoAnalyzer-Maintenance.exe --mode uninstall --install-dir "E:\Apps\VideoAnalyzer"
```

- 若不传 `--payload`，维护程序会自动查找同目录下的 `VideoAnalyzer-payload.zip` 或 `payload.zip`；界面上也可点「选择负载包…」手动指定。
- 发布构建**必须**提供有效 minisign 签名和匹配的公钥，否则后端直接拒绝，不会写入文件。
- 若目标目录有 `.video-analyzer-install` 标记且非空，视为受管安装目录允许更新/修复；否则非空目录会被拒绝以防误覆盖。

## 5. 测试矩阵与命令

### 5.1 统一静态与单元验证

```bash
node scripts/verify-all.mjs
```

覆盖：
- Design Tokens 生成、引用无循环/无悬空、组件与安装器 Token 零 hex/px 硬编码、深/浅主题 WCAG 文字 ≥4.5:1 / 图形 ≥3:1、三曲线色距 CIE76 ΔE ≥25；
- `src/` 下全部 CSS 零 hex 字面值、零悬空 `var(--va-*)`；
- 前端逻辑单测（断档区间合并、框选吸附、时间刻度格式化、字体栈构造）；
- `tsc --noEmit`；
- Rust `va-core` 单元测试（包聚合守恒、负起始时间戳与分数尾桶守恒、B 帧不误报断档、稀疏元数据字段、字体 sfnt 校验与去重与路径保护、SHA256 门控与路径穿越拒绝、安装事务回滚、minisign 官方测试向量与篡改拒绝、发布构建拒绝未签名负载、卸载服务端 `DELETE` 强制与非清单个人文件保留等）。

### 5.2 真实媒体端到端测试（Rust 层）

前提：独立 FFmpeg 已安装在 E 盘数据目录（默认读取 `E:\Workbuddy Projects\.sandbox\appdata`，也可设 `VA_E2E_DATA_DIR` 为 E 盘其他目录；每次运行前会复核两个 exe 的完整 SHA256）。

```bash
node scripts/with-msvc-env.mjs cargo test -p va-core --test real_media_e2e -- --ignored --nocapture --test-threads=1
```

该测试用独立管理的 FFmpeg 9.1 实时生成并分析真实文件：
- H.264 B 帧 MP4（验证 PTS/DTS 切换与 0.1/0.5/1s 桶宽字节守恒、AAC 与容器均值分离、I/P/B 与 GOP 扫描）；
- 双视频双音轨 MKV（验证流选择互不串流）；
- VFR MKV（验证 FPS 曲线波动）；
- MPEG-TS（1/90000 time_base 桶守恒）；
- 预取消 CancellationToken 确定性取消；
- 伪造损坏 MP4 被 `ffprobe` 拒绝并报错。

### 5.3 真实 Windows Release 程序 GUI 端到端测试（CDP 驱动 WebView2）

先运行 `node scripts/build-windows.mjs` 产出 Release exe，然后：

```bash
node tests/desktop/main-release-e2e.mjs
node tests/desktop/maint-release-e2e.mjs
```

测试方式：
- 以子进程环境变量设置 `WEBVIEW2_USER_DATA_FOLDER`（独立 E 盘目录）和 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=<port> --remote-allow-origins=*"` 启动真实 exe，并通过 `CDP`（`Input.dispatchMouseEvent` 真实鼠标点击/框选、`Input.dispatchKeyEvent` 键盘、`Runtime.evaluate` 状态与后端校验、`Page.captureScreenshot` 截图）驱动真实窗口。
- 所有测试进程的 `TEMP`/`TMP`/`APPDATA`/`LOCALAPPDATA` 均重定向到 E 盘 `.sandbox` 下；数据目录也在 E 盘。
- `scripts/cdp-webview2.mjs` 在测试子进程的 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 中加入了 `--no-sandbox --disable-gpu-sandbox`：因为外层执行沙箱/Job 会阻止 Chromium 再创建嵌套的完整性沙箱子进程，导致 WebView2 渲染进程无法启动。这些参数只作用于测试脚本启动的 WebView2 实例（正常桌面双击运行不会带这些参数）。
- 维护程序测试全部在 `allow_system_integration=false` 下进行，不写注册表、不创建真实桌面/开始菜单快捷方式（并做只读前后对比断言）。维护负载测试包含：发布版拒绝未签名负载、攻击者私钥签名负载被拒绝、真实 minisign 签名安装 → 数据保留更新 → 损坏文件修复 → 默认保留 + `DELETE` 门槛卸载 + 个人非清单文件保留 + 自清理助手清理维护程序自身 exe。

## 6. 设计预览与 Design Tokens 维护

修改视觉规范时，只改：
1. `DESIGN.md` 中 `## Project overrides`（紧邻 YAML frontmatter 下方，位置有测试约束）；
2. `packages/design-tokens/tokens.json`；
3. 如需调整基础组件样式，修改 `packages/design-tokens/components.css`。

执行 `node packages/design-tokens/scripts/build.mjs` 会重新生成 CSS / TS / JS 产物并同步到 `preview/vendor/`；`verify.mjs` 会自动校验对比度和引用完整性。主程序与维护程序在 Vite 构建时直接从 `@video-analyzer/design-tokens` 引用生成产物，改 Token 即三端同步。
