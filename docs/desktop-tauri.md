# Argonium 桌面端

三个发行物复用同一套 React 和 WebSocket 协议。在仓库根目录运行命令。

| 发行物  | 开发                        | 构建                      | 内容                                                   |
| ------- | --------------------------- | ------------------------- | ------------------------------------------------------ |
| Desktop | `npm run desktop`           | `npm run package:desktop` | Tauri 2、Web、本机 Node 24、Gateway、当前平台的 PTY    |
| Client  | `npm run client`            | `npm run package:client`  | Tauri 2 和 Web。需连接正在运行的网关，可用一次性配对码 |
| Gateway | `npm run argonium -- serve` | `npm run package:gateway` | 无窗口的 CLI、Web 和 PTY。目标机需要 Node 22.19+       |

先执行 `npm ci`，桌面开发机另需 Rust stable 和 [Tauri 的平台依赖](https://v2.tauri.app/start/prerequisites/)。按当前操作系统和 CPU 架构构建。完整版首次组装用 curl 和 tar 获取并解压官方 Node 24.24.0，按 [desktop-node.mjs](../scripts/desktop-node.mjs) 固定的 SHA-256 校验，归档缓存在该包的 dist/。重复构建可加 `-- --skip-web` 复用已有 Web 产物。

默认安装包在 `packages/desktop-tauri/src-tauri/target/release/bundle/`。macOS 下构建完成会把裸应用移到 `.build.noindex/tauri/release/`，供冒烟测试使用，减少 Spotlight 里的重复入口。显式设置 `CARGO_TARGET_DIR` 时保留自定义输出路径。独立网关在仓库根目录的 `dist/`。Electron 保留为 `npm run desktop:electron`、`npm run package:electron`。不同壳使用不同的浏览器存储，已有远端连接需要重新配对。网关数据仍在 `~/.argonium` 或 `ARGONIUM_HOME`。

## 宿主边界

- [host.js](../packages/desktop-tauri/host.js) 在 React 加载前安装 `window.argonDesktop`。打包只替换桌面副本的入口，Gateway 托管的 Web 仍走普通浏览器入口。Web 不导入 Tauri SDK。
- [main.rs](../packages/desktop-tauri/src-tauri/src/main.rs) 管理窗口、菜单、通知、主题、文件系统对话框和外链。窗口仅加载随包的界面，远端地址只用于网络连接。Client 和远端模式不提供本机文件桥。
- Desktop 和 Client 共用 48px 顶部工具栏。macOS 叠加原生红绿灯，Windows 由 [WindowControls](../packages/web/src/components/WindowControls.tsx) 显示窗口按钮和原生菜单入口，Linux 保留系统标题栏。空白处可拖动、双击切换最大化，标签拖拽和会话重命名仍交给页面处理。
- [gateway.rs](../packages/desktop-tauri/src-tauri/src/gateway.rs) 管理本机网关。默认探测 `127.0.0.1:7979`，端口可由 `ARGONIUM_PORT` 指定。只停止自己的子进程。Gateway 菜单可切换连接、开启局域网共享或关窗常驻。共享切换会重启本应用管理的网关，可能打断工作。关窗常驻会隐藏窗口，再次启动可唤回，退出应用会停止其子进程。独立常驻请运行 Gateway。
- 网关仍需验证令牌。连接旧网关时需更新网关或在 `ARGONIUM_ALLOWED_ORIGINS` 现有列表中补入 `tauri://localhost`（macOS/Linux）及 `http://tauri.localhost`（Windows）。不要放行任意来源。
- 更换壳时保持 Web 桥的调用语义、网关命令和产物目录约定，替换宿主、原生 IPC 和安装包构建，再登记新来源。用相同的启动、配对、权限与退出用例验收。

## macOS 本地验收

```sh
npm run package:desktop -- --bundles app
npm run package:client -- --skip-web --bundles app
npm run smoke:desktop:mac
```

测试用临时目录、动态端口和隐私窗口，检查真实 WebView 渲染、Web Crypto、WebSocket 认证、本机文件权限和网关退出归属。开发构建只需准备资源时使用 `npm run desktop -- --prepare`，再到 `packages/desktop-tauri/src-tauri` 运行 `cargo test --locked --all-features`。

## 当前限制

- Mac 本地包未做正式分发签名、公证。Windows NSIS、Linux deb 和 AppImage 配置需在相应平台验收，尤其应检查进程树、WebView 的 Origin、中文输入、粘贴与 GPU 渲染。
- Windows 需实机确认边缘缩放、多显示器 DPI、菜单、最大化和还原。自绘最大化按钮尚未接入 Windows 11 悬停贴靠布局。
- `ARGONIUM_UPDATE_FEED` 可指定更新提示源，只打开 HTTPS 下载页。通知关闭会注销回跳，已经显示的系统通知可能暂留。系统通知授权、点击回跳和局域网真机连接需要人工验收。
- 独立网关沿用机器上的 Node。完整版包含 Node、自有网关和浏览器用的静态资源。两者都依赖目标架构的原生 PTY。
