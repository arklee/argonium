# Bun 运行时

开发、测试、Relay 和 Gateway 统一使用 Bun 1.5.0 或更高版本。桌面完整版和离线网关固定携带经校验的 Bun 1.5.0、rg 和 fd。纯客户端只带界面。轻量包和本地 tgz 要求目标机提供 Bun，安装方式见[独立网关](desktop-tauri.md#独立网关)。

工作区终端与代理的 tty 命令共用 [Bun.Terminal 适配器](../packages/gateway/src/exec/bun-pty.ts)。没有 Node 启动分支或 node-pty 依赖。代码中的 `node:fs` 等由 Bun 实现，`@types/node` 仅供类型检查。esbuild 的 `platform: "node"` 用于解析服务端内置模块。Pi 的 env/node 和 SQLite 入口也运行在 Bun 里。

## 本地验证

在仓库根目录执行以下命令。工作区测试使用 Vitest，直接执行 `bun test` 会绕过工作区脚本。

```sh
bun install --frozen-lockfile
bun run doctor
bun run check
bun run test:integration
bun --no-env-file packages/gateway/scripts/verify-bun-pty.ts
bun run build
bun run package:gateway:offline --skip-web
bun --no-env-file packages/gateway/scripts/verify-package.ts dist/argonium-gateway-0.1.1-offline-darwin-arm64 --offline
```

最后一条按当前平台替换目录。轻量包测试去掉 `--offline`。桌面包验证见 [macOS 本地验收](desktop-tauri.md#macos-本地验收)。

## 差异预览和 Web 传输

网关通过 `Bun.diff.lines` 计算文件审批和审阅预览，保留原有行号及上下文格式。只比较文本，补丁应用和撤销仍沿用原有实现。

`bun run build` 在 Vite 构建后为至少 4 KiB 的 JS、CSS、SVG、JSON 和 Wasm 资源生成更小的 `.br`、`.gz` 副本。[Gateway 与 Relay 共用的静态文件处理](../packages/server/web-assets.ts)按 `Accept-Encoding` 选择副本，并设置 `Vary`。没有副本时可回退到原文件。自行部署 Web 根目录时请完整替换构建目录，避免混用新旧副本。Tauri 的内嵌 WebView 只打包原文件，完整版随附的 HTTP 服务另带压缩副本。

### Web 按需加载与大文件预览

终端、任务日志、TUI、设置内容、Git、执行和上下文面板、文件冲突对比按需加载。悬停或聚焦设置按钮和面板菜单项时会预取对应模块。Markdown 识别出公式后才加载 KaTeX 和样式。检查首屏资源时，用空白会话并关闭侧栏面板，再分别打开功能观察网络请求。恢复已有会话可能立即用到这些模块。

Git、文件预览和回合审查的文本差异默认显示前 400 行，每次再展开 400 行。跳转到评论时会直接展示到目标行。已闭合的 Markdown 代码块、代码预览和差异共用一个按需启动的高亮 Worker。高亮失败、超时或超过[渲染上限](../packages/web/src/lib/highlight-types.ts)时保留纯文本。发布时请保留整个 `assets/` 目录，包括 Worker、语言和主题模块。

## 可选的 AOT 网关

使用 Bun 1.5.0 在目标平台构建。常规发布仍使用 Bun 加 esbuild 产物。AOT 版将网关、Code Mode Worker 和 QuickJS Wasm 一起编入可执行文件，Web 目录、搜索工具、许可证和 Windows MXC 执行器留在包内。请保留整个目录。编译时关闭自动加载 `.env` 和 `bunfig.toml`，不启用从磁盘加载外部代码。

以下示例适用于 macOS ARM64，其他平台按实际产物替换目录和可执行文件名。

```sh
bun run package:gateway:aot
pkg="$PWD/dist/argonium-gateway-0.1.1-aot-darwin-arm64"
bun --no-env-file packages/gateway/scripts/verify-package.ts "$pkg" --aot
ARGONIUM_VERIFY_EXECUTABLE="$pkg/bin/argonium" bun run verify

bun run package:client --skip-web --bundles app
bun run package:desktop:aot --skip-web --bundles app
bun run smoke:desktop:mac --aot
```

macOS ARM64 上的 AOT 网关通过 105 项模拟模型集成检查，覆盖会话恢复、审批、子代理、PTY 和 Code Mode。Ubuntu 和 Windows ARM64 在各自虚拟机里从 esbuild 产物执行原生编译，验证了 Web 压缩、会话创建、终端能力、rg 和 fd。Bun 编译器仍会提示部分动态导入无法静态分析，真实模型及供应商登录、x64 和非 macOS 桌面包尚待验证。遇到兼容性问题可重新运行 `bun run package:gateway:offline` 或 `bun run package:desktop`，沿用原数据目录。

## Bun 1.5.0 升级验证

2026-12-19 使用常规 Bun 运行时和现有 esbuild、Vite、Vitest 工具链验证。六个[运行时目标](../scripts/runtime-assets.json)的离线网关均已构建并校验归档。以下运行测试只覆盖 ARM64。

- macOS 通过 `bun run check`、105 项网关集成检查和协作验证。轻量网关、离线网关、Tauri 完整版与纯客户端均通过冒烟测试。
- Ubuntu 26.04.1 和 Windows 11 24H2 运行了离线包，验证 Web、会话创建、真实 PTY、rg 和 fd。Ubuntu 另验证了 Bubblewrap 只读限制、项目内写入和项目外写入拦截。Windows 未启用 PSEC，验证了降级审批和只读拒绝，尚未验证 MXC 隔离。

本轮使用模拟模型，未复测真实模型或 Linux、Windows 桌面窗口。

## 迁移到 Bun 1.4.5 时的真实模型和虚拟机记录

macOS 使用桌面包里的 Bun 和 Gateway，临时配置项目已有的 GPT 接口。GPT-5.5 虽然出现在模型列表中，实际请求被上游拒绝。GPT-6.2-sol 通过 Responses API 读取测试文件中的随机标记，第二轮无需工具就能按要求转换大小写。另一次会话通过 Bash 读出同一标记，客户端观察到 33 次非空流式文本状态更新。测试通过 WebSocket 客户端执行，另用原始 release 应用确认 WebView 能连接这个网关。真实密钥未发送到虚拟机。

VMPal 两台 ARM64 虚拟机都使用独立 Bun 1.4.5 和打包的 Gateway，无需安装 Node。均通过真实 PTY 输入、调整尺寸请求、退出码、工作区终端、模拟模型会话、Code Mode 执行 QuickJS 和 tty 命令测试。虚拟机没有 Rust 构建工具链，未构建当地的 Tauri 窗口。

- Ubuntu 26.04.1 还验证了 stty 尺寸、Ctrl+C、跨块中文和 64 KiB 输出。
- Windows 11 24H2 的 ConPTY 会发出 PowerShell 窗口标题。Bun 的 stripVTControlCharacters 会留下标题文本，现已在模型输出中单独过滤，保留原始日志。两台 VM 复测均得到干净的 pty-42。Windows 未启用 PSEC，verify-windows 验证了降级为审批和只读拒绝，未覆盖 MXC 实际隔离。

当前仅供内部测试，旧版数据库迁移不作为切换条件。待验证的项目包括跨平台原生应用打包、签名、长时间运行和 [Magpie 社区插件](gateway.md#magpie-社区插件)的真实供应商账号。

## 评审后的处理

Antigravity 建议提前检查 ConPTY，分离 node-pty 类型，处理多字节分块和快速退出，并隔离启动配置。Bun 适配器使用流式 UTF-8 解码，等待子进程状态与 PTY EOF。如果子进程退出后仍有后代持有终端，最多再等一秒，此后会关闭终端，迟到的输出可能丢失。任务继续使用既有进程组清理，异常退出后的子孙进程回收仍需跨平台验证。Bun 桌面启动指定随包配置，关闭自动安装和自动读取 .env。
