# Bun 运行时

开发、测试、Relay 和 Gateway 统一使用 Bun 1.4.5 或更高版本。桌面完整版和离线网关固定携带经校验的 Bun 1.4.5、rg 和 fd。纯客户端只带界面。轻量包和本地 tgz 要求目标机提供 Bun，安装方式见[独立网关](desktop-tauri.md#独立网关)。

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
bun --no-env-file packages/gateway/scripts/verify-package.ts dist/argonium-gateway-0.1.0-offline-darwin-arm64 --offline
```

最后一条按当前平台替换目录。轻量包测试去掉 `--offline`。桌面包验证见 [macOS 本地验收](desktop-tauri.md#macos-本地验收)。

## 迁移期间的真实模型和虚拟机记录

macOS 使用桌面包里的 Bun 和 Gateway，临时配置项目已有的 GPT 接口。GPT-5.5 虽然出现在模型列表中，实际请求被上游拒绝。GPT-6.2-sol 通过 Responses API 读取测试文件中的随机标记，第二轮无需工具就能按要求转换大小写。另一次会话通过 Bash 读出同一标记，客户端观察到 33 次非空流式文本状态更新。测试通过 WebSocket 客户端执行，另用原始 release 应用确认 WebView 能连接这个网关。真实密钥未发送到虚拟机。

VMPal 两台 ARM64 虚拟机都使用独立 Bun 1.4.5 和打包的 Gateway，无需安装 Node。均通过真实 PTY 输入、调整尺寸请求、退出码、工作区终端、模拟模型会话、Code Mode 执行 QuickJS 和 tty 命令测试。虚拟机没有 Rust 构建工具链，未构建当地的 Tauri 窗口。

- Ubuntu 26.04.1 还验证了 stty 尺寸、Ctrl+C、跨块中文和 64 KiB 输出。
- Windows 11 24H2 的 ConPTY 会发出 PowerShell 窗口标题。Bun 的 stripVTControlCharacters 会留下标题文本，现已在模型输出中单独过滤，保留原始日志。两台 VM 复测均得到干净的 pty-42。Windows 未启用 PSEC，verify-windows 验证了降级为审批和只读拒绝，未覆盖 MXC 实际隔离。

当前仅供内部测试，旧版数据库迁移不作为切换条件。待验证的项目包括跨平台原生应用打包、签名、长时间运行和 Magpie。

## 评审后的处理

Antigravity 建议提前检查 ConPTY，分离 node-pty 类型，处理多字节分块和快速退出，并隔离启动配置。Bun 适配器使用流式 UTF-8 解码，等待子进程状态与 PTY EOF。如果子进程退出后仍有后代持有终端，最多再等一秒，此后会关闭终端，迟到的输出可能丢失。任务继续使用既有进程组清理，异常退出后的子孙进程回收仍需跨平台验证。Bun 桌面启动指定随包配置，关闭自动安装和自动读取 .env。
