# macOS 原生壳实验（暂停）

日常开发与发布统一使用 [Tauri](desktop-tauri.md)。下文仅供单独复现原生壳。

这个 macOS 应用采用 Swift、AppKit 和 WKWebView。它与 [Tauri 版](desktop-tauri.md) 并存，使用独立的应用标识、窗口状态和 WebKit 存储。安装版默认连接正式网关，开发入口使用独立的开发网关和应用标识。

在 Apple 芯片 Mac 上用 macOS 26 或更高版本 SDK 构建。先安装 Xcode 命令行工具并执行 `bun install --frozen-lockfile`。首次构建会校验并缓存 Bun、rg 和 fd 的归档，不需要 Rust。

| 根目录命令                                                                        | 用途                                                                                                  |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bun --no-env-file packages/desktop-mac/build.mjs --open`                         | 构建并启动。重新构建前请退出之前运行的 Native 版                                                      |
| `bun --no-env-file packages/desktop-mac/build.mjs --dmg`                          | 在 `packages/desktop-mac/dist/` 生成 DMG，裸应用位于 `.build.noindex/Argonium Native.app`             |
| `bun --no-env-file scripts/native-smoke.mjs ".build.noindex/Argonium Native.app"` | 用临时目录、独立端口和非持久化 WebView 验证打包产物。覆盖本机自启、复用外部网关、配对远端、权限与退出 |
| `bun run desktop`                                                                 | 启动当前正式的 Tauri 开发版                                                                           |

- ⌘⇧G 切换透明和实色侧栏，⌘⇧K 打开原生快速操作面板。菜单里的“网关”可切换本机和远端。默认只回收应用自己启动的子进程，选择关窗常驻后用 ⌘Q 退出。
- 应用从包内加载 `argonium://app/`，复用浏览器版的 React、插件、会话和编辑器。与 [Windows 原生版](desktop-windows.md) 共用 [host.js](../scripts/native-host.js)，各平台单独提供 native.css。侧栏内容和尺寸仍由 Web 控制。透明区域透出 AppKit 材质，macOS 26 起使用 NSGlassEffectView，较早系统使用 NSVisualEffectView，开启降低透明度时显示实色。
- 文件桥限本机模式及受信主框架。远端仅使用 WebSocket 传输数据。应用内含 Node、Gateway 和 PTY。安装版默认探测 127.0.0.1:7979，开发入口默认使用 7980，可用 ARGONIUM_PORT、ARGONIUM_HOME 指定本机端口和目录。
- 初次演示可执行 `open ".build.noindex/Argonium Native.app" --args --preview-zh`，仅在本客户端未选语言时预设简体中文、One Dark 深色方案并略过本地外观向导。后端初始化流程照常。

## 本机设置和验证

- 在“网关”菜单启用局域网共享前需要确认。只允许重启当前应用管理的网关，重启会中断任务和终端。启用后监听所有 IPv4 接口，退出后重置为仅本机。仅在可信网络使用。切换到远端不会自动停止原有的本机网关。
- 可选的 `ARGONIUM_UPDATE_FEED` 指向 HTTPS JSON，提供 `version`（例如 `0.2.0`）、可选的 `notes` 与 HTTPS `url`。设置后“显示”菜单提供手动版本检查。应用不会自动下载或安装。
- WKWebView 的透明背景仍依赖非公开的 `drawsBackground`。开关不可用时回退实色，设置 `ARGONIUM_SOLID_SIDEBAR=1` 可完全跳过该调用。
- 冒烟测试 用回环地址测试共享重启，并模拟通知回调。实际通知权限与点击、跨屏切换、其他输入法候选窗以及较早 macOS 还需要人工验证。当前仅做本机临时签名。
