# Argonium 桌面端

macOS、Windows 和 Linux 统一使用 Tauri。在目标系统的仓库根目录运行 `bun run package` 打包完整版，Windows 生成 NSIS 安装程序。Windows 桌面端使用系统 WebView2，不打包 .NET 运行时。

三个发行物复用同一套 React 和 WebSocket 协议。[macOS](desktop-mac.md) 和 [Windows](desktop-windows.md) 的独立原生壳已暂停开发，不参与以下构建。

| 发行物  | 开发                     | 构建                      | 内容                                                   |
| ------- | ------------------------ | ------------------------- | ------------------------------------------------------ |
| Desktop | `bun run desktop`        | `bun run package:desktop` | Tauri 2、Web、Bun、Gateway、PTY、rg 和 fd              |
| Client  | `bun run client`         | `bun run package:client`  | Tauri 2 和 Web。需连接正在运行的网关，可用一次性配对码 |
| Gateway | `bun run argonium serve` | `bun run package:gateway` | 轻量版 CLI、Web 和 PTY。目标机需要 Bun 1.5.0+          |

先执行 `bun install --frozen-lockfile`，桌面开发机另需 Rust stable 和 [Tauri 的平台依赖](https://v2.tauri.app/start/prerequisites/)。按当前操作系统和 CPU 架构构建。完整版用 curl 和 tar 组装运行时，按[清单](../scripts/runtime-assets.json)校验 Bun 1.5.0、ripgrep 和 fd 的归档。构建缓存位于 `packages/gateway/dist/runtime-cache`。重复构建可加 `--skip-web` 复用已有 Web 产物。

默认安装包在 `packages/desktop-tauri/src-tauri/target/release/bundle/`。macOS 下构建完成会把裸应用移到 `.build.noindex/tauri/release/`，供冒烟测试使用，减少 Spotlight 里的重复入口。显式设置 `CARGO_TARGET_DIR` 时保留自定义输出路径。独立网关在仓库根目录的 `dist/`。不同壳使用不同的浏览器存储，已有远端连接需要重新配对。网关数据仍在 `~/.argonium` 或 `ARGONIUM_HOME`。

完整版另有实验性构建 `bun run package:desktop:aot`，仅把随包 Gateway 编译为原生可执行文件。macOS 默认将该版本的裸应用放在 `.build.noindex/tauri/release/aot/`。常规构建和发布流程不启用 AOT。参见 [AOT 构建和验证](bun-runtime.md#可选的-aot-网关)。

## 独立网关

所有版本都包含同一份 Gateway 和 Web 静态页面。解压版从包内运行 `bin/argonium`。Windows 常规版使用 `bin\argonium.cmd`，AOT 版使用 `bin\argonium.exe`。默认监听本机 127.0.0.1 的 7979 端口，数据放在用户目录的 `.argonium`。用 `argonium pair` 配对客户端。升级时可以替换程序目录，数据目录应放在包外。

| 构建命令                           | 目标机准备                              | 产物                                                 |
| ---------------------------------- | --------------------------------------- | ---------------------------------------------------- |
| `bun run package:gateway`          | Bun 1.5.0+，自备 rg 和 fd               | tar.gz，含 QuickJS WASM，终端使用 Bun.Terminal       |
| `bun run package:gateway:registry` | Bun 1.5.0+，自备 rg 和 fd               | 本地测试用 tgz，安装时 Bun 安装 quickjs-wasi         |
| `bun run package:gateway:offline`  | 匹配的系统与 CPU，无需 Node、Bun 或 npm | tar.gz，含 Bun、Bun.Terminal、QuickJS WASM、rg 和 fd |
| `bun run package:gateway:aot`      | 构建机与运行平台须匹配，无需预装 Bun    | 实验性原生网关，Windows 入口为 `bin\argonium.exe`    |

在联网构建机上制作 Linux x64 包。把所需的单个归档传到服务器即可。tgz 版本当前带 private 标记，按平台生成，未发布到 registry。使用 `bun add -g ./argonium-gateway-0.1.1-registry-linux-x64.tgz` 后可直接运行 `argonium`。离线版本直接解压，须保留完整目录。

```sh
bun run package:gateway:registry --target=linux-x64
bun run package:gateway:offline --target=linux-x64
```

```sh
tar -xzf argonium-gateway-0.1.1-offline-linux-x64.tar.gz
./argonium-gateway-0.1.1-offline-linux-x64/bin/argonium serve
```

`--target` 支持 darwin、linux、win32 与 arm64、x64 的组合。Linux x64 包用 glibc baseline Bun，目标机需支持 SSE4.2 和 glibc 2.17+，另需兼容的内核。见 [Bun 平台要求](https://bun.com/docs/installation)。Windows ARM64 的 Bun 和 MXC 是原生 ARM64，rg 和 fd 用 Windows 11 可模拟执行的 x64 GNU 版，避免干净系统缺少 VCRUNTIME140.dll。

离线覆盖网关自身启动、Web 和内置搜索。按功能仍需系统 Shell、Git、Linux 的 bwrap 或 Windows 的 PSEC 等。桌面壳还依赖系统 WebView。代理使用的编译器、外部 CLI、模型和凭据由部署方提供。云模型需要能访问相应接口。没有 rg 时工作区全文搜索不可用，缺少 fd 时文件补全可回退。包内工具通过 ARGONIUM_BUNDLED_TOOLS 供工作区使用，不改用户全局 PATH。

用 `bun --no-env-file packages/gateway/scripts/verify-package.ts <解压目录> --offline` 验证离线包。轻量版去掉 `--offline`，原生版将其换为 `--aot`。测试从独立临时配置启动，检查 Web 入口的 Brotli、gzip 和原始响应、终端能力、内置工具路径、全文搜索和文件补全。

## 关窗与托盘

Desktop 启动自己的网关后，系统托盘（macOS 菜单栏）会显示 Argonium 图标。关窗默认只隐藏窗口，手机等设备仍可连接。升级时保留已保存的 `keep_running` 值，包括 `false`。在托盘或 Gateway 菜单中勾选 **Keep Gateway Running After Closing the Window** 即可开启。

- **Open Argonium** 唤回窗口，Windows 也可左键点图标。桌面环境不显示托盘时，重新启动应用可唤回。
- **Quit Argonium and Stop Local Gateway** 完整退出并停止本应用启动的网关，其他设备会断开。关闭常驻选项后，下次关窗也会退出。
- 托盘跟随本机网关的托管状态，不跟随当前页面。切到远程网关不会停止正在托管的网关。没有托管网关时（例如直接连接远程、复用独立网关或使用 Client），不显示托盘，关窗退出，不影响独立网关。

## 宿主边界

新增功能时先区分**用户所在的桌面**与**提供项目和账户的网关**，不要把连接地址、客户端名称或操作系统当成授权。Web 通过 [hostFeatures](../packages/web/src/lib/host-features.ts) 读取当前能力；权限敏感的操作在调用时重新检查，并由原生层或网关独立判定。

| 能力                                            | Desktop 自带网关                 | Desktop 复用本机独立网关 | Desktop 远程 / Client | 浏览器或仅安装 Gateway |
| ----------------------------------------------- | -------------------------------- | ------------------------ | --------------------- | ---------------------- |
| 桌面壳提供的原生另存为、悬浮窗（视平台）        | 可用                             | 可用                     | 可用                  | 无原生桥               |
| 直接打开、定位、移入废纸篓等本机路径操作        | 可用                             | 可用                     | 不可用                | 不可用                 |
| [Skydive](live-voice.md#skydive-桌面助手实验性) | macOS、Windows，鼠标操作仅 macOS | 不可用                   | 不可用                | 不可用                 |

`edition` 区分完整版 Desktop 和不带网关的 Client；`isLocalGateway()` 复核当前连接和启动凭据；`managed` 标识该网关由当前壳启动。原生 IPC 分别使用 `require_main`、`require_local`、`require_managed`。需要配套信令时，将方法登记在网关的 `DESKTOP_METHODS`，不要放入通用 `CAPABILITIES`。只有桌面托管进程、内嵌来源、直连回环、非配对的创建者连接能看到和调用这些方法。桌面采集和操作留在本地，不能将原生命令注册为网关方法。

- Tauri 主窗口使用普通不透明窗口。独立原生壳的 Liquid Glass、Mica、`native.css` 和 `native-host.js` 不参与 Tauri 构建。冒烟测试检查实际页面、侧栏与工作区的背景滤镜，以及是否误加载原生材质样式。
- macOS、Windows 的 Desktop 和 Client 可在「设置 → 桌宠 → 显示位置」选择「桌面」或「窗口内」，也可右键桌宠切换。桌面模式使用[透明置顶窗口](../packages/desktop-tauri/src-tauri/src/overlays.rs)，由主窗口通过 React portal 渲染，共用会话和提醒。主窗口最小化或关窗常驻时仍可用，退出应用时一起关闭。Linux 和浏览器只提供窗口内模式。
- 两种位置分别记忆。拖到左右边缘松手可收成挂签，提醒以圆点显示。点击仍可查看会话，拖离边缘恢复原大小。面板向内展开，上方空间不足时会优先使用下方空间。
- [host.ts](../packages/desktop-tauri/host.ts) 编译成桌面专用的 `host.js`，在 React 加载前安装 [window.argonDesktop](../packages/shared/src/desktop-bridge.ts)。Web 不导入 Tauri SDK。网关提供的网页保留普通浏览器入口。增加系统功能时，先定义最小的桥接口，让 Web 根据实际提供的方法决定是否显示，最后在 Rust 端核对调用窗口、来源和权限。
- [外链](../packages/web/src/lib/external-links.ts)统一传递完整网址。登录、终端、普通链接和图片跨域读取失败后的跳转共用 `open_external`。[主窗口](../packages/desktop-tauri/src-tauri/src/main.rs)处理第三方组件的弹窗请求时复用同一规则，只把 HTTP 和 HTTPS 交给系统浏览器。用 opener 的 Rust 接口，不再让插件注入第二个点击处理器。打开失败时可手动复制链接。
- [本机文件](../packages/desktop-tauri/src-tauri/src/files.rs)只在 Desktop 连接本机网关时可用。文件树、Git 和聊天文件菜单[按当前连接判断](../packages/web/src/stores/desktop.ts)，不依赖 SSH 或 WSL 管理器。本机删除走系统废纸篓，失败时保留错误，不自动改为永久删除。浏览器、Client 和远端模式使用网关的删除确认。
- [文件和图片另存为](../packages/web/src/lib/download.ts)独立于本机路径权限。桌面各模式都通过[系统对话框](../packages/desktop-tauri/src-tauri/src/downloads.rs)选目标，网关只给出建议文件名。取消不写入，保存失败不再触发浏览器下载。Gateway 文件下载上限为 20 MiB，桌面保存接口的 Base64 数据上限为 64 MiB（原始数据 48 MiB）。
- Desktop 和 Client 共用 48px 顶部工具栏。macOS 叠加原生红绿灯，Windows 和 Linux 默认由 [WindowControls](../packages/web/src/components/WindowControls.tsx) 显示窗口按钮和原生菜单入口。Linux 可在「设置 → 外观 → 窗口」开启系统标题栏，立即生效并保存在本机 desktop.json。两种模式都可从右上角菜单进入 Gateway。空白处可拖动、双击切换最大化，标签拖拽和会话重命名仍交给页面处理。
- 听写、试录和通话由[同一个采集模块](../packages/web/src/lib/microphone.ts)管理授权、音轨和关窗清理。Linux 的 WebKitGTK 由 [linux.rs](../packages/desktop-tauri/src-tauri/src/linux.rs) 处理麦克风授权。首次听写或语音通话前会弹出确认框，授权仅对本次应用进程有效。拒绝后可重新点击麦克风。若允许后仍无声音，请检查系统的声音输入、麦克风隐私设置和虚拟机的麦克风转发。
- [gateway.rs](../packages/desktop-tauri/src-tauri/src/gateway.rs) 管理本机网关。默认探测 `127.0.0.1:7979`，端口可由 `ARGONIUM_PORT` 指定。只停止自己的子进程。Gateway 菜单可切换连接、开启局域网共享或关窗常驻。共享切换会重启本应用管理的网关，可能打断工作。关窗常驻会先静音，隐藏窗口后结束听写、试录和语音通话。若隐藏失败则恢复原来的麦克风状态，最小化不触发。再次启动可唤回，退出应用会停止其子进程。Linux 菜单中的 Gateway → Quit Argonium 可完整退出。独立常驻请运行 Gateway。
- 网关仍需验证令牌。连接旧网关时需更新网关或在 `ARGONIUM_ALLOWED_ORIGINS` 现有列表中补入 `tauri://localhost`（macOS/Linux）及 `http://tauri.localhost`（Windows）。不要放行任意来源。
- 更换壳时保持 Web 桥的调用语义、网关命令和产物目录约定，替换宿主、原生 IPC 和安装包构建，再登记新来源。用相同的启动、配对、权限与退出用例验收。

### 跨设备能力约定

新增功能先问两个问题：**在哪台设备上执行，谁可以发起？** 文件另存为由当前客户端执行；项目任务由所连网关执行；Skydive 由被操作的桌面执行，目前只能在该桌面连接自管网关时从本机发起。Desktop 可以一边托管网关供手机连接，一边作为客户端连接别处，不需要把整个应用切成互斥的角色。

远程协助是后续设计，尚未开放。手机配对不等于获准查看或控制电脑。建议手机只能向明确标识的目标桌面请求协助，由目标桌面逐次同意，分开授权查看与操作，持续显示共享状态并提供本机随时停止入口。断线或授权到期即结束。不能直接向普通网关连接开放现有 Skydive 或原生命令。

## macOS 本地验收

```sh
bun run package:desktop --bundles app
bun run package:client --skip-web --bundles app
bun run smoke:desktop:mac
```

测试用临时目录、动态端口和隐私窗口，检查真实 WebView 渲染、Web Crypto、WebSocket 认证、本机文件权限和网关退出归属。[桌面启动检查](../packages/desktop-tauri/smoke-webview.ts)验证四种连接下的 Skydive 能力、侧栏入口和面板，检查窗口控件和麦克风 API，并用非法网址和无效下载数据实际调用原生命令，确认请求被拒绝。macOS 自带网关模式还会在同一 WebView 内用[两个本地 WebRTC 对端](../packages/desktop-tauri/smoke-media.ts)验证数据通道、合成画面的 H.264 编解码、视频尺寸读取和合成音频 RTP 包的发送及接收。它不会创建 Skydive 在线会话、采集屏幕、操作鼠标、请求录音或弹出保存框。

开发时可先运行 `bun run check`（包含桌面桥的类型检查）。再用 `bun run client --prepare` 准备资源，运行 `cargo test --manifest-path packages/desktop-tauri/src-tauri/Cargo.toml --locked --all-features`。打包工作流也在各目标平台运行 Rust 测试。

## 桌面端回归检查清单

麦克风、标题栏、登录外链和听写 404 的原因、修复及验证范围见[桌面兼容性排查与修复记录](desktop-compatibility-review.md)。

三端都要检查首次录音、拒绝后重试、无输入设备、通话中关窗、中文选词回车、终端多行粘贴、图片复制、文件拖放、另存为取消和写入失败。测试通知要分别点击正文、按钮和关闭，确认只有前两种情况唤回目标会话。外链要检查浏览器启动失败时的提示。

| 平台    | 需要在目标系统确认的行为                                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------- |
| macOS   | 系统麦克风授权、窗口红绿灯、跨屏缩放、通知授权和关窗后唤回                                                      |
| Windows | WebView2 麦克风请求、NSIS 安装后的通知身份、窗口贴靠、不同 DPI 显示器间移动                                     |
| Linux   | GNOME 和 KDE 下分别抽查 Wayland 与 X11，核对系统标题栏切换、菜单定位、拖动缩放、无通知服务、声音输入和 GPU 渲染 |

## 当前限制

- Mac 本地包未做正式分发签名、公证。Windows NSIS、Linux deb 和 AppImage 配置需在相应平台验收，尤其应检查进程树、WebView 的 Origin、中文输入、粘贴与 GPU 渲染。
- Windows 需实机确认边缘缩放、多显示器 DPI、菜单、最大化和还原。自绘最大化按钮尚未接入 Windows 11 悬停贴靠布局。
- 通知关闭会注销回跳，已经显示的系统通知可能暂留。系统通知授权、点击回跳和局域网真机连接需要人工验收。
- 当前离线包已在 macOS arm64、Ubuntu arm64 和 Windows 11 arm64 上解压验证。Linux x64 已生成，尚未实机验证。
