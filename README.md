# Argonium

Argonium 从 Argon 演变而来。现在，常驻网关通过 Pi Durable 运行编程助手，持有对话、工具和工作目录。浏览器和 Tauri 桌面窗口运行同一套 Web 客户端。关掉一个客户端后，仍在运行的网关可以继续工作，其他设备可以接着看、接着答。

## 下载与首次使用

到 [GitHub Releases](https://github.com/arklee/argonium/releases/latest) 下载对应系统和架构的安装包。第一次在本机使用，选文件名以 `argonium-desktop-` 开头的完整版。打开后配置模型供应商，再选择项目目录开始对话。要用麦克风听写或边通话边交办开发任务，请看[实时语音设置](docs/live-voice.md)。

已有网关时选 `argonium-client-`。单独部署网关请看[独立网关](docs/desktop-tauri.md#独立网关)。平台支持、签名状态和校验方法见[发行说明](docs/release.md)。

## 从哪里读

第一次接手，先看 **[架构地图与状态归属](docs/README.md)**。这套文档记录当前代码，后续重构的范围和技术选择仍待讨论。

| 想弄清的问题                                                 | 去哪里看                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 如何试用新版对话、流式输出、工具分组和说明设置？             | [第二阶段体验](docs/web.md#体验第二阶段) · [性能实测](docs/sources.md#前端第二阶段) |
| 如何体验插话、按状态查会话、点开文件与差异、开多个终端？     | [前端计划](docs/questions.md#前端计划) · [正式界面](docs/web.md#体验第一阶段)       |
| 发出一句话，另一台设备为什么能同步？断线或重启后怎么办？     | [协议与会话](docs/sessions.md)                                                      |
| 哪套界面在运行？消息、右栏、设置和 GUI 插件如何拼在一起？    | [Web 客户端](docs/web.md)                                                           |
| 谁能操作项目？谁审批工具？后台命令、子代理和模型配置归谁管？ | [网关与执行](docs/gateway.md)                                                       |
| 前后端和整体架构有哪些分歧需要讨论？                         | [待决问题](docs/questions.md)                                                       |
| 旧稿还能信哪些？哪些结论做过验证？                           | [资料沿革与核验记录](docs/sources.md)                                               |

## 安装方式

跨平台构建、测试产物和版本标签发布见 [GitHub Actions 打包与发布](docs/release.md)。

macOS、Windows 和 Linux 统一使用 Tauri。[桌面完整版](docs/desktop-tauri.md)自带 Bun、Gateway、Web、rg 和 fd。只连接已有网关时可以使用纯客户端。服务器已有 Bun 1.5.0+ 时可用轻量包，缺少运行时或无法在线安装时用 [Gateway 离线包](docs/desktop-tauri.md#独立网关)。供 bun add 安装的包当前只做本地安装测试，尚未发布。

## 本机开发

在仓库根目录使用 Bun 1.5.0 或更高版本。测试用 `bun run test`，以便执行各工作区的 Vitest 和脚本测试。版本约束与命令见 [package.json](package.json)。

```sh
bun install --frozen-lockfile
bun run doctor
bun run dev
```

[开发脚本](scripts/dev.mjs)同时启动网关和 Vite。打开终端打印的完整链接。链接包含网关所有者令牌，请勿公开。给另一台设备连接时使用配对流程。

| 模式                                 | 数据目录                   | 网关端口     | Web                  |
| ------------------------------------ | -------------------------- | ------------ | -------------------- |
| 日常开发 `bun run dev`               | `~/.argonium-dev`          | 7980         | Vite 5173            |
| Git 附加工作树                       | 按工作树路径分配的独立目录 | 根据路径选取 | 相邻端口             |
| 已安装应用、`bun run argonium serve` | `~/.argonium`              | 7979         | 网关托管已构建的 Web |
| 集成测试                             | 独立临时目录               | 动态分配     | 不启动 Vite          |

开发模式不会迁移正式版的会话和设置。可用 `ARGONIUM_HOME`、`ARGONIUM_PORT`、`ARGONIUM_WEB_PORT` 覆盖开发默认值。工作树端口冲突时请显式指定空闲端口。没有可用模型时，网关提供脚本模型 `faux`，可用来观察流式回复，也能触发真实工具调用。

| 在根目录运行                             | 作用                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `bun run dev:web`、`bun run dev:gateway` | 单独启动开发页面或带文件监听的网关                                                                      |
| `bun run dev:cli pair`                   | 给当前开发网关配对。正式网关使用 `bun run argonium pair`                                                |
| `bun run doctor desktop`                 | 检查当前平台的 Tauri 工具链                                                                             |
| `bun run dev:desktop`、`bun run client`  | 启动 Tauri 开发版或纯客户端。完整版也可以用 `bun run desktop` 启动                                      |
| `bun run check`                          | 运行 Biome 检查、工作区类型检查和 `bun run test`，任一步失败立即停止                                    |
| `bun run test:integration`               | 顺序执行网关协议及重启验证和多人协作验证。可单独运行 `bun run verify` 和 `bun run verify:collaboration` |
| `bun run build`                          | 类型检查并构建 Web 到 `packages/web/dist`                                                               |
| `bun run package`                        | 打包当前平台的 Tauri 完整版，等同于 `bun run package:desktop`                                           |
| `bun run icons`                          | 从 `packages/web/public/favicon.svg` 重建各平台图标                                                     |

### 清理本地构建产物

先退出正在开发的应用并停止构建。用 `bun run clean:all --dry-run` 查看将要删除的路径。每个清理命令都支持 `--dry-run`。

- `bun run clean` 清理网页构建、临时应用、打包用运行时和原生中间文件。再次运行桌面冒烟测试前需要重建应用。
- `bun run clean:dist` 删除已知发行物，`bun run clean:cache` 清理本项目的运行时下载和编译缓存。
- `bun run clean:all` 合并上述三组。清理范围仅限仓库内[列明的路径](scripts/clean.mjs)，不清空整个 dist 或系统缓存。

Tauri 桌面端开发另需 Rust 和系统依赖。三种发行包和验收步骤见[桌面端](docs/desktop-tauri.md)。可选的 Relay 见[运行方式](docs/README.md#运行方式)。项目成员权限、模型命令沙箱和人工终端的边界各不相同，多人使用前请先看[网关与执行](docs/gateway.md#谁可以做什么)。
