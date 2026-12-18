# Windows 原生预览

Windows 版使用 C#、WinForms 和 WebView2，复用 [Mac 版](desktop-mac.md) 的 [前端桥](../scripts/native-host.js)、React 界面及 Gateway。[Tauri 版](desktop-tauri.md) 仍是默认桌面入口。

## 运行

解压 `packages/desktop-windows/dist/Argonium-win-x64.zip` 或 `Argonium-win-arm64.zip`，保留目录结构，双击其中的 `Argonium.exe`。包内已有 .NET、Node、Gateway 和对应架构的 PTY。系统需要 WebView2 Runtime。

- 拖动顶栏空白区域可移动窗口，双击最大化。Windows 11 上可悬停最大化按钮打开贴靠布局。系统支持时使用 Mica，其他情况下使用实色。
- 按 Alt+M 或右键托盘图标可切换网关、开启关窗常驻或退出。常驻只对本应用启动的网关生效。双击托盘图标或再次运行程序可唤回窗口。退出时通过关闭标准输入管道通知子进程停止。
- 默认连接 `127.0.0.1:7979`。可用 `ARGONIUM_HOME` 与 `ARGONIUM_PORT` 指定网关数据目录和端口。客户端的 WebView2 数据保存在 `%LOCALAPPDATA%\Argonium\Native`。
- 局域网共享默认关闭，每次启动需重新启用。确认后会重启自启网关，中断运行中的任务和终端，启用时监听所有 IPv4 接口。只在可信网络中使用。切换远端不会关闭本机共享，退出应用会停止自启网关。
- WebView2 将 `http://argonium.localhost` 映射到包内 ui 目录。普通浏览器访问网关时仍使用原始 Web 资源。旧网关需升级或在 `ARGONIUM_ALLOWED_ORIGINS` 中补入上述来源。远端模式禁用本机文件接口。可执行文件及未知格式默认只在资源管理器中定位。

## 构建和测试

在仓库根目录运行 `npm ci`，另需 .NET 10 SDK、curl、tar。Mac 交叉构建还需要 zip。跨架构时按 package-lock.json 下载并校验原生终端模块。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:windows` | 在 Windows 构建并启动本机架构 |
| `npm run package:windows -- --arch x64` | 构建 x64 便携包 |
| `npm run package:windows -- --arch arm64` | 构建 ARM64 便携包 |
| `npm run smoke:windows` | 在 Windows 对本机架构产物做隔离测试。可追加 `-- <解压后的程序目录>` |

[测试脚本](../scripts/native-smoke.mjs) 使用临时目录和动态端口，检查渲染、WebSocket 认证、远端权限、模拟通知点击、网关复用与退出。重启测试只绑定回环地址。已在 Windows 11 ARM64 上测试两个架构，x64 使用兼容模式。尚需验证原生 x64 硬件、多屏缩放和真实系统通知。当前为未签名的本地预览包。
