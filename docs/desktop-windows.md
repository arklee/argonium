# Windows 原生壳实验（暂停）

日常开发与发布统一使用 [Tauri](desktop-tauri.md)。下文仅供单独复现原生壳。

Windows 版使用 C#、WinForms 和 WebView2，复用 [Mac 版](desktop-mac.md) 的 [前端桥](../scripts/native-host.js)、React 界面及 Gateway。[Tauri 版](desktop-tauri.md) 仍是默认桌面入口。

## 运行

解压 `packages/desktop-windows/dist/Argonium-win-x64.zip` 或 `Argonium-win-arm64.zip`，保留目录结构，双击其中的 `Argonium.exe`。包内已有 .NET、Bun、Gateway、rg 和 fd。系统需要 WebView2 Runtime。

- 拖动顶栏空白区域可移动窗口，双击最大化。Windows 11 上可悬停最大化按钮打开贴靠布局。系统支持时使用 Mica，其他情况下使用实色。
- 按 Alt+M 或右键托盘图标可切换网关、开启关窗常驻或退出。常驻只对本应用启动的网关生效。双击托盘图标或再次运行程序可唤回窗口。退出时通过关闭标准输入管道通知子进程停止。
- 安装版默认连接 `127.0.0.1:7979`。开发入口默认使用 `~/.argonium-dev` 和 7980，WebView2 配置保存在开发目录的 `webview2` 下。可用 `ARGONIUM_HOME` 与 `ARGONIUM_PORT` 指定网关数据目录和端口。客户端的 WebView2 数据保存在 `%LOCALAPPDATA%\Argonium\Native`。
- 局域网共享默认关闭，每次启动需重新启用。确认后会重启自启网关，中断运行中的任务和终端，启用时监听所有 IPv4 接口。只在可信网络中使用。切换远端不会关闭本机共享，退出应用会停止自启网关。
- WebView2 将 `http://argonium.localhost` 映射到包内 ui 目录。普通浏览器访问网关时仍使用原始 Web 资源。旧网关需升级或在 `ARGONIUM_ALLOWED_ORIGINS` 中补入上述来源。远端模式禁用本机文件接口。可执行文件及未知格式默认只在资源管理器中定位。

## 构建和测试

在仓库根目录运行 `bun install --frozen-lockfile`，另需 .NET 10 SDK、curl、tar。Mac 交叉构建还需要 zip。终端由 Bun.Terminal 驱动。

| 命令                                                                      | 用途                                                             |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `bun --no-env-file packages/desktop-windows/build.mjs --open`             | 在 Windows 构建并启动本机架构                                    |
| `bun --no-env-file packages/desktop-windows/build.mjs --zip --arch x64`   | 构建 x64 便携包                                                  |
| `bun --no-env-file packages/desktop-windows/build.mjs --zip --arch arm64` | 构建 ARM64 便携包                                                |
| `bun --no-env-file scripts/native-smoke.mjs`                              | 在 Windows 对本机架构产物做隔离测试。可追加 `<解压后的程序目录>` |

[测试脚本](../scripts/native-smoke.mjs) 使用临时目录和动态端口，检查渲染、WebSocket 认证、远端权限、模拟通知点击、网关复用与退出。重启测试只绑定回环地址。已在 Windows 11 ARM64 上测试两个架构，x64 使用兼容模式。尚需验证原生 x64 硬件、多屏缩放和真实系统通知。当前为未签名的本地预览包。

## 命令沙箱

Windows 网关使用 [Microsoft Execution Containers](https://learn.microsoft.com/en-us/windows/apps/develop/mxc/platform-support) 的 ProcessContainer。是否可用取决于网关所在机器，连接远端时与桌面客户端的系统无关。

- 打包时，[安装脚本](../scripts/windows-sandbox.mjs)校验固定版本的 SDK 归档，提取对应架构的 `wxc-exec.exe` 和许可证。源码开发在仓库根目录运行 `bun scripts/windows-sandbox.mjs` 后重启网关。无须在用户机器上安装完整 SDK。
- [启动自检](../packages/gateway/src/exec/windows.ts)检查可执行文件摘要、PSEC、拒绝路径能力，随后在独立临时目录测试读取与拒写。没有系统支持或自检失败时不使用 MXC，具体原因见握手的 `environment.sandbox.reason`。
- 优先使用已配置的 Git Bash 或常见安装位置的 Git Bash，缺失时自动选择 Windows PowerShell。可在设置中手动选择。命令仍使用 `bash` 工具名。普通命令和交互命令交给同一个执行器。只读模式拒绝命令联网和文件写入，工作区可写模式允许出站联网。每次调用有独立的容器 ID。
- 无 MXC 时，只读使用文件检索工具，不启动命令。工作区可写模式的每条命令都需单次批准，明示在宿主机执行。完全访问模式仍直接执行。人工终端和外部代理独立于这套沙箱。

### 独立验证

[Windows 网关测试](../packages/gateway/scripts/verify-windows.ts)使用临时目录、回环连接和模拟模型。把测试客户端构建到待测运行时的 `gateway` 目录，在 Windows 中使用该运行时的 Bun 执行。可在最后追加 Git Bash 的绝对路径。

```sh
bun --bun esbuild packages/gateway/scripts/verify-windows.ts --bundle --platform=node --format=esm --outfile=packages/desktop-windows/dist/win-arm64/runtime/gateway/check.mjs
packages/desktop-windows/dist/win-arm64/runtime/bun.exe packages/desktop-windows/dist/win-arm64/runtime/gateway/check.mjs
```

2026-12-19 在 Windows 11 ARM64 26100.4349 上，官方探测报告 PSEC 不可用。ARM64 和兼容模式 x64 已验证回退，覆盖 PowerShell，ARM64 另测 Git Bash。仍需在支持 PSEC 的系统实测 MXC 内的文件、网络、子进程和交互式终端约束。
