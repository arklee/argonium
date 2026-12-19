# 架构地图与状态归属

[项目入口](../README.md) · [协议与会话](sessions.md) · [Web](web.md) · [网关](gateway.md) · [待决问题](questions.md) · [资料与核验](sources.md)

**基线为 2026-12-17 的 `ce9b7e0`。** 现状页同时覆盖基线之后、本工作树已接通的[前端第一阶段](web.md#体验第一阶段)、[第二阶段](web.md#体验第二阶段)、[第三阶段审阅](review-mode.md)和[第四阶段的审批、问答与规划](web.md#审批问答与计划审阅)，验证范围见[核验记录](sources.md#核验记录)。工作树另有未跟踪的[界面原型](web.md#两个入口)，不在该提交或默认构建中。旧稿里的实施顺序、其他项目的决策和本次提出的问题均不代表新架构已定。

## 进程与通信

浏览器、手机浏览器和桌面窗口都运行 Web 客户端。桌面主进程用 IPC 提供本机操作，也可以启动网关子进程。窗口与网关之间仍走下图的网络协议。

```text
Web + shared ──┬── WebSocket 直连 ──┐
               └── Relay 隧道 ──────┤
管理 CLI ───────── 本机 WebSocket ──┘
                                    ↓
                       GatewayServer.accept
                         认证、版本、订阅
                                    ↓
                       createHandler / accessTo
                          ├─ 设备、用户、设置、模型
                          ├─ workspace → 文件、Git、上传、PTY
                          └─ SessionRegistry
                              ├─ 会话索引、状态投影、事件缓冲
                              └─ Engine / Pi Durable
                                  ├─ 模型、工具、审批、子代理、命令
                                  └─ SQLite 中的对话和任务
```

远程使用时，工作目录、模型凭据、Git 和进程都在网关所在机器上。代码树里没有独立手机应用或聊天渠道包。

## 八个工作区

| 工作区与入口                                                              | 职责及依赖方向                                                                                                                                                    |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [web](../packages/web/src/main.tsx)                                       | React 19、Vite、Zustand。装配界面、连接、消息显示和工作区。依赖 shared、gui-sdk 和 gui-plugins。                                                                  |
| [shared](../packages/shared/src/index.ts)                                 | JSON 协议、WebSocket 客户端、会话镜像、归并函数、隧道与桌面桥类型。网关也用它验证事件。无 React 或 Electron 运行时依赖。                                          |
| [gateway](../packages/gateway/src/gateway.ts)                             | 常驻 Node 服务。依赖 shared、ws、Pi Durable 及配套 Pi 库、原生 PTY 等。[清单](../packages/gateway/package.json)把 Pi 系列依赖固定在 1.10.0。                      |
| [macOS 原生预览](desktop-mac.md) · [Windows 原生预览](desktop-windows.md) | AppKit 和 WebView2 的构建、运行与验证。                                                                                                                           |
| [desktop-tauri](desktop-tauri.md)                                         | 默认桌面壳。完整版可管理本机网关，纯客户端只连接已有网关。                                                                                                        |
| [desktop](../packages/desktop/src/main.mjs)                               | Electron 主进程。加载构建后的 Web，管理本机网关、窗口、菜单和通知。经 [preload](../packages/desktop/src/preload.cjs) 暴露受限的原生操作。包之间靠产物和进程衔接。 |
| [relay](../packages/relay/src/main.ts)                                    | 独立 Node + ws 中转服务。登记网关、转发通道，可托管 Web。隧道两端在客户端和网关。                                                                                 |
| [gui-sdk](../packages/gui-sdk/src/index.ts)                               | 前端宿主与 GUI 模块间的类型契约，另有[内置接口](../packages/gui-sdk/src/builtin.ts)。                                                                             |
| [gui-plugins](../packages/gui-plugins/src/catalog.ts)                     | 内置 GUI 目录和部分实现，依赖 SDK。另一些目录项由 Web 适配器实现。目录里有名称也可能缺少网关能力。                                                                |

## 运行方式

- **开发和浏览器**。[main.ts](../packages/gateway/src/main.ts) 用 [loadConfig](../packages/gateway/src/config.ts) 读取配置，调用 `startGateway`。它先打开引擎，装配设备、会话、登录流程、工作区和协议服务，再启动恢复、等待 `resumeAll()`、监听端口，最后按配置连接中转。开发时 Vite 单独服务页面。网关自身提供 `/healthz`、`/pair` 和可选的静态 Web。
- **桌面**。默认使用 [Tauri](desktop-tauri.md)，通过 `npm run desktop` 启动完整版，或用 `npm run client` 打开纯客户端。
- **Electron 备用入口**。`npm run desktop:electron` 启动。`ensureLocalGateway` 先请求本机 `/healthz`，无响应才启动自己的网关。开发态用 Node + tsx，打包后用 Electron 自带的 Node 运行网关包。窗口加载 `argonium://app/`。桌面支持远程模式、`--gateway` 无窗口模式及关窗后继续服务的设置。关窗、退出应用、关闭外部网关是三件不同的事。
- **独立网关**。[cli.ts](../packages/gateway/src/cli.ts) 的 `serve` 走同一入口，`pair`、`invite`、`users`、`devices`、`revoke` 连接已经运行的本机服务。[package:gateway](../scripts/package-gateway.mjs) 打包 CLI、原生 PTY 和 Web，目标机需装 Node。[package:desktop](../packages/desktop-tauri/run.mjs) 还带 Tauri 壳和 Node。两者按构建机平台和架构组装。
- **可选中转**。`npm run relay` 单独启动 Relay，默认监听 `0.0.0.0:7900`。只有配置 `ARGONIUM_RELAY_URL` 的网关才主动注册。配对、令牌、握手分别见[连接流程](sessions.md#连接和身份)。直连不需要中转。

## 状态由谁持有

区分三种范围，最容易判断一项改动要动哪一边。设备断开只会失去连接，网关重启会失去进程内状态，切换会话分支还会改变正在看的 Durable 对话。

| 数据                                                         | 写入者和依据                                                                                                                                                                                                                              | 切换或重启时发生什么                                                                                |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 对话条目、模型选择、运行中的任务与信号                       | [engine.ts](../packages/gateway/src/engine.ts) 通过 Pi Durable 的 Harness、Conversation 和任务接口操作 `argonium.sqlite`                                                                                                                  | 重新打开对话并恢复可继续的任务。外部命令有独立规则。                                                |
| 会话与对话的映射、目录、标题、归档、置顶、分支、子代理、授权 | 同一库中的 `SessionIndex` 文档，种类为 `argonium.sessions`。网关还有内存副本。                                                                                                                                                            | 换分支可更换 `conversationId` 并保留 `sessionId`。删除标记为 `deleted`，不物理删除 Durable 历史。   |
| 当前协议状态与事件序号                                       | [LoadedSession](../packages/gateway/src/sessions.ts) 从对话视图、索引、审批和作业等生成 `SessionState`，持有 `seq` 和最近事件                                                                                                             | 快照可重新生成，事件缓冲只在进程内。网关重启后按路径重新打开。                                      |
| 会话列表、项目、成员                                         | [会话列表](../packages/gateway/src/sessions.ts)读索引并结合运行态。[项目](../packages/gateway/src/methods.ts)合并未删除记录的 `cwd` 与 `prefs.json`。成员的可工作路径另存于 [users.json 的读写逻辑](../packages/gateway/src/devices.ts)。 | 隐藏项目、删除会话和移除成员授权互不等价。项目偏好和引导进度是网关范围。                            |
| 配置与凭据                                                   | [settings.ts](../packages/gateway/src/settings.ts)、[models.ts](../packages/gateway/src/models.ts)、[devices.ts](../packages/gateway/src/devices.ts) 管理网关目录内的文件                                                                 | 提供方实例、设备和用户可跨重启保留。尚未兑换的配对码和进行中的登录流程在内存中。                    |
| 计划、改动预览与实际文件                                     | 网关目录下的 `plans/` 和 [write-diffs.jsonl](../packages/gateway/src/diffs.ts) 供工具交互和展示。实际内容由工作目录及 Git 持有。                                                                                                          | 对话回退不还原磁盘。[edit 撤销记录](review-mode.md#撤销范围)仅存于网关内存。                        |
| 命令、子代理、终端                                           | [JobManager](../packages/gateway/src/exec/jobs.ts)、[子代理记录](../packages/gateway/src/subagents.ts)、[TerminalManager](../packages/gateway/src/workspace/terminals.ts) 分别管理                                                        | 命令重启后对账清理，子代理可续跑，PTY 可恢复已退出的历史。详见[生命周期](gateway.md#三种后台工作)。 |
| 浏览器看到的会话、草稿、面板                                 | [SessionMirror](../packages/shared/src/session-store.ts) 维护有序镜像，[useApp](../packages/web/src/stores/app.ts) 发布给界面。草稿和视图另有本地状态。                                                                                   | 重新连接可补齐镜像。另一台设备不会自动获得本机未发出的草稿或编辑缓冲。                              |

## 选择下一条阅读路径

- 改消息、重连、分支或同步，沿[一次请求怎样变成屏幕上的一行](sessions.md#从提问到显示)追踪。
- 改布局、插件或工作区，先分清[哪些由 Web 自己注册](web.md#界面从哪里装配)。
- 改权限、命令或模型，先查[网关的三层判断](gateway.md#谁可以做什么)和[模型实例](gateway.md#提供方和模型)。
- 讨论重做多少、保留什么，带着[已复现的差异和未测量的假设](questions.md)进入讨论。
