# 协议与会话

[架构地图](README.md) · [Web 如何消费事件](web.md#会话状态怎样进入组件) · [工具如何等待人](gateway.md#一次需要审批的调用)

从一个具体情景看协议。电脑 A 发消息，手机 B 能在另一个连接上批准命令。A 关掉页面，B 仍能看到回复。这里有三条独立的链路。RPC 提交操作，会话事件同步内容，全局事件提示列表和通知等变化。人工终端还有自己的输出流。

## 连接和身份

1. [Web 连接配置](../packages/web/src/lib/connection.ts)读取链接片段或已保存的网关。直连时，可由 [CLI](../packages/gateway/src/cli.ts) 或已登录客户端申请配对码，再用 HTTP `POST /pair` 换设备令牌。短码和长链接共用一次兑换机会，有效期 10 分钟。邀请新成员在兑换时才建用户。[DeviceStore](../packages/gateway/src/devices.ts) 维护设备与用户的映射。
2. 走中转时，[网关](../packages/gateway/src/relay.ts)主动连 [Relay](../packages/relay/src/main.ts) 的 `/g`，客户端连 `/c/<gatewayId>`。[tunnel.ts](../packages/shared/src/tunnel.ts) 用长配对码建立配对通道，兑换后再用设备凭据建立会话通道。中转维护网关登记和通道映射，业务帧在两端加解密。若 Web 也由中转托管，页面代码仍由中转方提供。
3. 直连升级时 [server.ts](../packages/gateway/src/server.ts) 校验 Host 和 Origin。直连和已建立的设备隧道都进入 `accept(transport)`。首帧 `hello` 提交令牌和协议版本，限时 10 秒。网关自身令牌对应 owner，设备令牌对应配对用户。失败可收到 `fatal`，设备被吊销也会断开现有连接。
4. [版本区间](../packages/shared/src/version-negotiation.ts)有交集才接受。当前 [protocol.ts](../packages/shared/src/protocol.ts) 的最小与当前版本均为 5。`welcome` 带环境、实例、能力列表和用户 ID。[客户端](../packages/shared/src/client.ts)把环境、实例和能力放进连接状态，Web 另调 `users.list` 找出 `current` 用户。能力表示服务支持的功能，每次请求的权限仍由网关检查。

### 不要混用这些标识

| 标识                                          | 范围与用途                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gatewayId` / `environment.id` / `instanceId` | 中转寻址用持久的随机 ID。Web 本地状态使用环境 ID，当前由 `gateway:` 加主机名组成。协议服务每次启动生成新实例 ID，镜像用它判断是否重开会话。见 [config.ts](../packages/gateway/src/config.ts)、[gateway.ts](../packages/gateway/src/gateway.ts)、[server.ts](../packages/gateway/src/server.ts)。 |
| `sessionId` / `sessionPath`                   | 对外会话和重新打开它的路径。原库的会话 ID 是 `c` 加创建时的对话 ID，[其他分库](gateway.md#多-worker-分库)增加 `w<编号>-` 前缀。路径是 `argonium:<sessionId>`。这是协议标识，不能当作 JSONL 文件名。                                                                                              |
| `conversationId`                              | Pi Durable 对话。一个会话可以在多个历史对话之间切换。子代理另有对话及可打开的 `<父会话ID>~<子代理ID>` 只读视图。                                                                                                                                                                                 |
| 请求 `id` / `clientMessageId` / `seq`         | 分别用来配对一次 RPC 的响应、去重一次会话输入、排列同一会话的事件。RPC 成功和模型完成是两个时刻。                                                                                                                                                                                                |
| `item.id` / `entryId` / `toolCallId`          | 界面条目、已写入的对话条目、工具调用。流式助手条目可先有界面 ID，写入后才有 `entryId`。工具状态通过调用 ID 关联。                                                                                                                                                                                |

## 无文件夹会话

在侧栏「无文件夹」旁点 `+`，或在发第一条消息前用输入框下方的选择器切换。桌面和远程 Web 都由网关创建目录，不会使用当前项目或默认工作目录。它不是隐私模式，也不改变工具的沙箱和审批规则。

- `sessions.create { folderless: true }` 需要网关声明 `sessions.folderless`。每个新对话独立使用 `${ARGONIUM_HOME}-chats/chat-…`（通常在 `~/.argonium-chats`），与网关凭据分开。设置 → 常规可改成网关上的其他绝对路径，只影响新会话。
- 切换、归档、重启不清理文件，也没有定时过期。复制、分叉和新会话实施计划沿用原目录。它们归到同一组，不出现在项目列表中，也不能按项目共享。
- 删除前 `sessions.folderlessInfo` 提示路径、文件量或共享状态。最后一个引用删除时只自动清理空目录。有文件则默认保留，勾选一并删除才传 `deleteFolder: true`。网关会复核目录身份，不清理替换过的目录或普通项目。

## 从提问到显示

假设 A、B 都已连接。以下为普通文本提问路径。以 `@类型` 开头的输入可能走[子代理分支](gateway.md#子代理的分支和工作树)。

| 步骤              | 发生的事                                                                                                                                                                                                                                                                                                      | 核查位置                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 选会话         | A 发 `sessions.create({cwd})`，网关检查目录，创建对话并写索引。B 用 `sessions.open({sessionPath})` 打开。两者都把会话加入该连接的 `attached`，收到 `{state, seq}` 快照。已有 ID 也可用 `sessions.attach`。                                                                                                    | [methods.ts](../packages/gateway/src/methods.ts)、[SessionRegistry](../packages/gateway/src/sessions.ts)                                    |
| 2. 提交           | [Composer](../packages/web/src/components/Composer.tsx) 送到 [sendPrompt](../packages/web/src/stores/app.ts)，生成 `clientMessageId`。网关把它作为 `requestId` 交给 `conversation.submit`，可随输入写作者、图片。Web 普通发送指定 `steer`，协议另支持排队跟进。RPC 根据提交前状态返回 `started` 或 `queued`。 | [SessionRegistry.prompt](../packages/gateway/src/sessions.ts)、[engine.ts](../packages/gateway/src/engine.ts)                               |
| 3. 运行           | Durable 执行模型和工具。网关通过 `conversation.watch` 收到视图。审批、后台进程和子代理状态变化也可以触发 `LoadedSession.refresh`。                                                                                                                                                                            | [engine.watch](../packages/gateway/src/engine.ts)、[LoadedSession.refresh](../packages/gateway/src/sessions.ts)                             |
| 4. 投影           | `projectSession` 把条目、`pi.live`、`pi.inbox`、`pi.agent` 和网关补充信息整理成目标 `SessionState`。主回复运行状态、等待交互、后台进程和子代理是不同字段，`idle` 仍可有后台工作。                                                                                                                             | [project.ts](../packages/gateway/src/project.ts)、[数据类型](../packages/shared/src/transcript.ts)                                          |
| 5. 生成并验证事件 | `eventsBetween` 尝试生成增量，先用共享 `applySessionEvent` 归并，再按协议 JSON 语义比对目标，不能精确还原则发一个 `reset`。网关将选中的事件逐个应用到本地状态，递增 `seq`、放入缓冲并广播给已订阅的连接。                                                                                                     | [diff.ts](../packages/gateway/src/diff.ts)、[reducer.ts](../packages/shared/src/reducer.ts)、[server.ts](../packages/gateway/src/server.ts) |
| 6. 显示           | A、B 各自的 `SessionMirror` 顺序应用同一个 reducer。Web 订阅镜像，更新 Zustand，再把条目和工具状态分组成可见行。若 B 批准了调用，结果也经此路径到 A。                                                                                                                                                         | [session-store.ts](../packages/shared/src/session-store.ts)、[Web 显示路径](web.md#会话状态怎样进入组件)                                    |

**去重的边界。** 已验证在同一对话重发相同 `clientMessageId` 不会重复生成用户消息。普通 RPC 的请求 ID 没有这层语义。Web 在请求超时或断开时提示结果未知，不自动重发。手动再次发送会生成新 ID。不能把该用例外推到所有写操作或切换分支之后。

**会话标题。** 首条用户消息写入后，网关用会话当前模型并行[生成短标题](../packages/gateway/src/session-title.ts)，只取这条消息的文字，不等待或附带助手回答。生成期间或失败时，列表仍用首条消息预览。手动改名或清空标题后，迟到的自动标题不会覆盖它。

### 运行中插话

1. Web 给普通消息指定 `streamingBehavior: "steer"`。Pi 忙时把消息留在收件箱，在工具结束等可接收点取用。收到提交回执不等于模型已经取走消息。
2. [会话投影](../packages/gateway/src/project.ts)读取 `pi.inbox` 与 `pi.live`，把 `queue.pending` 随快照、`queue_updated` 或 `reset` 下发。待发 ID 顺序对应 `steering` 再接 `followUp`。有附件时不提供仅能还原文字的编辑操作。待发项一旦被取走，按钮随镜像消失。
3. 网关声明 `sessions.sendPending` 时，可用原会话、待发 ID 与运行 ID 请求「停止并发送」。[引擎](../packages/gateway/src/engine.ts)在事务内核对身份，暂将选中项改为跟进，避免当前工具结束时被当作插话取走。只中止捕获的任务，等待结束后再核对，沿用同一提交继续运行，保留请求 ID、作者和图片。过期操作返回 `stale`，并发或其他运行占用时可能返回 `busy`。客户端不从摘要重建消息，也不定时猜测是否送达。
4. 普通停止走 `sessions.abort`。保留下来的插话在无运行时显示「发送」，调用时运行 ID 为 `null`。后台作业和文件副作用见[停止语义](gateway.md#三种后台工作)。两次事务之间若网关退出，重连后以实际待发列表为准，尚未验证每个崩溃时点。

### 增量到底发生在哪一层

- **分页。** 支持 `sessions.history` 的连接在 `open/create/attach` 显式选择 `paged`，否则继续使用全量快照。快照和重置保留最近至多 80 轮，正文和工具输出按约 512 Ki 个 UTF-16 单元软限缩页，不切开一轮。`history.before` 是首条已读的用户 ID，`remaining` 是之前的用户数。旧页只包含消息、相关工具和新游标，不推进事件序号；镜像在当前尾部前插旧页，丢弃跨连接、重置和换分支的过期响应。
- **计算。** [历史窗口](../packages/gateway/src/history.ts)使用 Pi Durable 的 `ConversationTranscript` 合并 160–320 条的滚动视图。冷启动时，索引记录的尾条目和实际分支匹配才跳过前缀。旧索引首次打开、旧客户端或编辑分支等需要全部历史的操作会补齐记录。普通翻页不会扩大网关实时投影，持续打开时的新记录仍会累积。[投影](../packages/gateway/src/project.ts)按不可变条目复用已提交的历史，预览和撤销记录变更时失效，实时消息、审批和任务另算。[事件比对](../packages/gateway/src/diff.ts)仍用共享归并器验证结果，不能还原目标时发 `reset`。
- **传输。** 正文与思考块沿用 `assistant_delta`。参数变化、流式结束常用 `item_replaced`。运行中工具输出已有非空前缀且只追加时，`tool_output_delta` 携带调用 ID、UTF-16 偏移和后缀。进程追加另带 `processId`。[归并器](../packages/shared/src/reducer.ts)检查 ID 和偏移。首次输出、截断或替换仍可用 `tool_updated` 或 `exec_process`，工具结束用 `tool_ended` 给出完整结果或错误。只有进程变化时不重复传已结束的父调用。
- **范围。** 协议仍为 v5。分页连接的实时事件可用 `reuse` 引用上一序号中同一运行工具或进程输出的相同前后缀，镜像重建完整输出再交给归并器。回放和旧连接不使用 `reuse`。这项优化不新增后台日志订阅，也不改变人工终端流。镜像逐事件归并，Web [合并发布和复用行](web.md#会话状态怎样进入组件)。

### 工具说明怎样随请求生效

[网关设置](../packages/gateway/src/settings.ts)保存 `argon.toolDescriptions`。全局默认开启，按提供方实例 ID 和模型 ID 覆盖。[引擎](../packages/gateway/src/engine.ts)初始化时在自己的模型注册表接入[请求处理](../packages/gateway/src/tool-descriptions.ts)。每次 `stream` 或 `streamSimple` 按实际模型取值。

开启时只对出站请求副本中的 `bash` 和 `codemode` 增加可选 `description` 和用途提示。关闭时直接使用原工具定义和原提示，保留正常功能说明及审批字段。已发出的请求与历史调用不改写。[命令工具](../packages/gateway/src/exec/tools.ts)在执行参数校验前剔除这个展示字段，避免错误类型阻塞命令。模型可以不填。[显示偏好和标题](web.md#体验第二阶段)由 Web 处理。

### 其他连接如何得知变化

默认模式下，网关合并短时间内的 `sessions_changed`，Web [调度列表刷新](../packages/web/src/lib/session-list-refresh.ts)后重取摘要。摘要来自索引及装载状态，过滤已删除、子代理和通常的空会话。它不包含完整对话。

`global_event` 按用户权限分发，包括列表失效通知、项目和提供方变化、登录流程及实时系统通知。`session_event` 只发给该会话的订阅者。`terminal_event` 另按终端订阅单播。会话的 `sinceSeq` 不能补回全局通知或终端输出。尤其要注意，工作开始、结束和待输入通知由特定事件触发，[通知逻辑](../packages/gateway/src/gateway.ts)没有从 `reset` 重新推导它们。

### Chord 多端订阅

[试用模式](gateway.md#试用独立执行进程)下，Web 和桌面 WebView 在 `hello` 中声明 `sync.chord.v1`。通过认证且 `welcome` 确认该能力后，[客户端](../packages/shared/src/chord.ts)在原连接上传递 Chord 帧。旧客户端、未启用的网关和原生手机端沿用原协议。如果模块加载失败、网关报告订阅不可用或握手超时，客户端会重连并回退到原协议。

[网关](../packages/gateway/src/runtime/sync.ts)按连接创建独立的 Chord Host，只开放当前身份对应的视图。它通过原有权限检查读取数据，和执行进程的内部 Host 隔离。Chord 的 `follow` 和 `watch` 负责初始值、增量、流量控制和取消订阅。发消息、审批、共享等操作仍走 RPC。

- 创建者和管理员订阅会话摘要与已打开会话的事件。Worker 继续按普通和分页两种方式生成事件。Chord 可能合并相邻更新，网关为每条连接保留最近 128 个事件，合计最多约 52 万个字符，单条超长事件可单独保留。客户端发现缺口时，使用每个会话自己的 `sinceSeq` 调用 `sessions.attach` 补读或更新快照。
- 成员订阅获准查看的共享列表和当前对话。选择对话只改变本连接的视图。个人问答及清空操作同步到同一用户的其他设备。停止共享会移除对话，调整项目权限会断开旧连接，重连后按新权限建立订阅。

## 断线、重启与卸载

多 Worker 模式下，开发者客户端可在 `hello` 声明 `sessions.worker.v1`。网关在 `welcome.workers` 列出每个进程的编号、代号和可用状态。某个 Worker 失联时，网关通过 `worker_changed` 更新该进程的代号，保持 `instanceId` 不变。镜像保留受影响的会话快照并暂停写入，恢复后按路径重开活动会话。已卸载的会话仍按需打开。普通事件和 Chord 缓冲中的实时事件都要匹配当前 `workerGeneration`，即使旧进程的序号更大也会丢弃。断线重连时会逐个比较代号，未重启的进程仍支持增量补读。

成员不会收到进程信息。共享对话所在的进程离线时，Chord 订阅移除对应的标题和正文。恢复后重新检查授权，如果成员已切换到其他对话，则保留新选择。

| 情形                         | 网关和客户端的处理                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧事件或重复事件             | 镜像忽略 `seq` 小于等于已应用位置的帧。正常只接受下一个序号。                                                                                                                                     |
| 出现缺口，或重连到同一实例   | 镜像暂存实时事件并请求 `sessions.attach({sessionId, sinceSeq})`。每个会话最多保留 2,000 个事件、估算 8 MiB，遇 `reset` 或超大事件清空回放窗口。能覆盖缺口就回放，已追平返回空数组，否则返回快照。 |
| 网关重启                     | `instanceId` 改变时按 `sessionPath` 执行 `sessions.open`，允许新快照的序号更低。没有路径的本地记录会被忘记。Durable 的任务恢复和客户端重订阅是两个步骤。                                          |
| 关闭页面或 `sessions.detach` | 释放连接或其订阅。Web 的 [SessionRetention](../packages/web/src/lib/session-retention.ts) 也会对超出预算的闲置镜像执行 detach。没有订阅且没有工作的会话才可被网关回收。                           |
| 删除                         | 删除走 `SessionRegistry.remove`，中止正在运行的回复、停止监听、移出加载表、标记删除并处理后台工作。                                                                                               |

假设 B 最后应用的事件序号是 42，重连时网关在 45，缓冲仍含 43。B 会收到 43 至 45，再接上同步期间暂存的 46。若最早只剩 44，则先采用快照。换了网关进程，即使新进程恰好也到了 45，B 仍应重新打开。

**启动。** [引擎](../packages/gateway/src/engine.ts)读取会话索引及 Pi Durable 的运行、工作流、队列和待切换模型文档。先恢复中断的目标状态，再给运行、压缩、待交付、子代理和异常恢复等会话建立监听，最后启动调度器。普通历史只读取摘要，按需打开正文、技能和 MCP 目录。索引保留上次结果，`loaded: false` 不等于失败。旧索引缺结果时，依据失败记录或最后一条助手消息补齐；不能确定时重新投影，不根据用户消息猜测成功。

**回收。** [网关](../packages/gateway/src/gateway.ts)每 30 秒汇总所有连接的订阅。[会话表](../packages/gateway/src/sessions.ts)只对无订阅且空闲的会话保留最近 10 个、估算 128 MiB、最多 5 分钟的缓存。包括命令、子代理、审批、队列和进行中的请求在内的工作不受此预算限制。卸载关闭监听、MCP 连接并释放投影和回放缓存，不删除历史、不终止任务。重新打开等待旧资源关闭，序号跳过一位，让断线客户端拿快照而非误认已追平。预算是数据体积估算，不是进程内存上限。

**复测。** `bun --no-env-file packages/gateway/scripts/measure-sessions.ts --sessions 1000 --turns 200` 用隔离目录、脚本模型和独立进程，比较重启、打开一个长会话和全部打开后的指标。计时不包含客户端和网络。流式投影和大输出另用 `bun --no-env-file packages/gateway/scripts/measure-stream.ts` 检查。

## 编辑、分叉和复制

| 操作                                             | 会话 ID | 对话和工作目录                                                                       |
| ------------------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `sessions.editMessage`                           | 保留    | 回到目标用户条目之前，建立新对话分支，重新绑定监听，再提交新文本。                   |
| `sessions.switchBranch`、`sessions.navigateTree` | 保留    | 前者切换编辑版本，后者可切换历史对话或在选中点分叉。同一会话的其他订阅者也跟着改变。 |
| `sessions.fork`                                  | 新建    | 复制到目标用户消息之前，并把该消息文本交还客户端填入输入框。                         |
| `sessions.clone`                                 | 新建    | 当前实现复制活动对话到末尾。协议允许的可选 `leafId` 未被处理。                       |

这些操作沿用工作目录。它们不会自动创建 Git 工作树，也不会撤销命令的文件副作用。参见 [branches.ts](../packages/gateway/src/branches.ts)、[tree.ts](../packages/gateway/src/tree.ts)、[会话操作](../packages/gateway/src/sessions.ts)和[已复现的克隆差异](questions.md#协议要兑现哪些行为)。

## 查一个 RPC 是否可用

按 [Methods 和 Capability](../packages/shared/src/protocol.ts) → [网关处理表](../packages/gateway/src/methods.ts)及[工作区处理表](../packages/gateway/src/workspace/index.ts) → [授权](../packages/gateway/src/access.ts) → Web 调用点追踪。服务先查处理函数，缺失返回 `not_found`，有处理函数再检查权限，拒绝返回 `forbidden`。此外还需核对入参是否真的被使用。

| 从代码看到的线索                                                            | 当前网关行为                                                                                                                            |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions.tree`                                                             | 有 `getTree`、导航与标签。没有 `getTreeSummary` 和 `getTreeNodeDetail`，Web [退回读取整棵树](../packages/web/src/stores/tree-view.ts)。 |
| `fs.search`、`git`、`terminal`                                              | 有相应处理函数，分别按 rg、Git、原生 PTY 探测结果声明。`fs.findFiles` 在缺少 rg 时仍有目录遍历路径。                                    |
| `sessions.commands`、`sessions.setSkillEnabled`、`sessions.reloadResources` | 返回启用的技能命令、切换技能和重新加载。内置斜杠命令由 Web 处理。                                                                       |
| `projects.setTrust`、`mcp.config.*`、`sessions.mcpAction`                   | [项目授权、MCP 配置和会话覆盖](gateway.md#skills-与-mcp)。不支持登录操作。                                                              |
| `sessions.completeCommand`                                                  | 为 `/goal` 提供符合当前状态和输入前缀的操作。                                                                                           |
| `settings.prompt.get`、`settings.prompt.save`、`network.proxy` 能力         | [系统提示词与代理](settings-audit-and-prompt-design.md)由网关创建者配置。                                                               |
| `tools.status`                                                              | 只探测 rg 和 fd，不安装或下载。                                                                                                         |
| `accounts.*`                                                                | 在 [Magpie 处理表](../packages/gateway/src/magpie/handlers.ts)中管理插件账号。                                                          |

[基线核验](sources.md#整理前的基线)的统计数字不代表当前版本。共享包的测试可以证明客户端兼容某事件，不能单凭它判断本服务正在发送该事件。
