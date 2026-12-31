# 网关与执行

[架构地图](README.md) · [会话同步](sessions.md) · [权限待决问题](questions.md#多人共用的信任边界在哪里)

[startGateway](../packages/gateway/src/gateway.ts) 把几组服务接到同一个协议入口。[methods.ts](../packages/gateway/src/methods.ts) 决定 RPC 交给谁，[sessions.ts](../packages/gateway/src/sessions.ts) 管已打开的会话和用户操作，[engine.ts](../packages/gateway/src/engine.ts) 把项目规则接到 Pi Durable。工作区的文件、Git 和人工终端走[独立处理表](../packages/gateway/src/workspace/index.ts)。

## 试用独立执行进程

默认仍在一个进程里运行。源码开发时，在仓库根目录用 `ARGONIUM_EXECUTION=worker bun run dev` 同时启动网关和支持 Chord 订阅的 Web。只启动后端可用 `dev:gateway`。先停止正在使用同一数据目录的网关。单库试用结束后，去掉环境变量并重启即可。三种模式共用原有的 SQLite 库、会话 ID 和 WebSocket 协议，无需迁移。

| `ARGONIUM_EXECUTION` | 执行方式                                                   | 用途                             |
| -------------------- | ---------------------------------------------------------- | -------------------------------- |
| `inline` 或未设置    | Gateway 直接调用执行层                                     | 默认运行，对照基线               |
| `chord`              | 同进程内两个 Chord Host，通过 `memoryLinkPair` 通信        | 验证请求、事件和多端订阅         |
| `worker`             | Gateway 通过 Chord `ipcLink` 连接一个或多个常驻 Bun 子进程 | 验证多端订阅、进程隔离和崩溃恢复 |

默认打包剔除 Chord 运行库和子进程管理模块。启用 `worker` 或 `chord` 后，Web 仅在网关协商成功时加载 Chord。切换构建模式时要重建 Web。要试用打包版，构建时运行 `ARGONIUM_EXECUTION=worker bun run package:gateway`，启动产物时也设置 `ARGONIUM_EXECUTION=worker`。单独启用它不会打开浏览器或 Skydive。该变量由启动进程读取，写入供应商配置文件无效。

- [Gateway](../packages/gateway/src/gateway.ts) 持有 HTTP、WebSocket、Relay、设备和用户目录。[权限检查](../packages/gateway/src/device-methods.ts)在请求分发前执行。设备令牌留在 Gateway，执行端接收网关生成的连接标识和用户权限快照。两端使用同一系统账号，进程隔离不提供额外沙箱。
- [执行层](../packages/gateway/src/runtime/execution.ts) 独占 Durable、会话索引、模型、工具、工作区和审批。网关与执行层分别对同一数据目录的身份文件和执行状态[加锁](../packages/gateway/src/runtime/storage-lock.ts)，避免重启时同时写库或重复清理后台任务。
- [进程管理](../packages/gateway/src/runtime/supervisor.ts)在 Worker 退出或 Chord 判定连接失效时保留监听端口。单 Worker 模式下网关更新 `instanceId` 并断开客户端，多 Worker 模式支持按进程恢复。恢复期间 `/healthz` 返回 503。确认旧进程退出后退避重启，新进程完成 Durable 恢复后再接受会话请求。首次启动失败会退出并报告错误。进程卡住时需要等 Chord 心跳超时，通常约 30 秒。
- 多端通过 [Chord 订阅](sessions.md#chord-多端订阅)接收更新，继续使用 SessionMirror 的快照和补读机制。普通和分页订阅在执行层分开发送。重连后重新拉取会话，同一分支沿用原消息 ID 去重。待审批可恢复，终端连接、语音流和成员个人问答等内存状态会丢失。已经开始的外部操作可能产生副作用，恢复时要核对执行记录。

用 `bun run verify:worker` 在临时目录验证真实子进程崩溃、新旧客户端并存、断线重连、重复提交、审批竞争、共享内容更新、私人问答隔离、成员撤权和关停。用 `ARGONIUM_EXECUTION=worker bun run verify` 跑完整网关回归。

### 多 Worker 分库

默认只启动一个 Worker。首次试用建议给多进程单独的数据目录，便于随时切回原来的开发环境。

```sh
ARGONIUM_HOME="$HOME/.argonium-pool-dev" ARGONIUM_EXECUTION=worker ARGONIUM_WORKERS=2 bun run dev
```

- **项目分配**。0 号 Worker 继续打开原来的 `argonium.sqlite`，保留原会话路径和无文件夹会话。其他 Worker 各自使用 `workers/<编号>/` 下的数据库、任务日志、计划和编辑记录。每个库各有一个 Chord 进程锁和一个 Durable Harness。启动时从完整索引恢复项目归属，包含空草稿。新项目分给在线进程中项目数最少的 Worker，原项目、复制、分叉和子代理留在原库。
- **统一访问**。[路由](../packages/gateway/src/runtime/pool.ts)按会话 ID 选择进程，合并各库的会话、项目和已授权的共享列表。0 号管理全局配置、人工终端、上传和 Magpie 插件。使用 Magpie 默认模型的新项目固定分给 0 号，其他 Worker 上已有的项目需要使用常规模型。设置写入在锁内重读，临时项目信任只在进程间同步，不写入磁盘。
- **故障恢复**。每个 Worker 有独立的 Chord IPC 连接和重启退避。协商 `sessions.worker.v1` 的客户端保持连接，健康进程上的会话可以继续收发消息和处理审批。只要还有一个进程可用，支持该能力的新客户端也能登录。旧客户端收到 1012 断开通知，等全部进程恢复后重连。整个网关退出时一并关闭所有子进程。
- **恢复期间的限制**。故障库的请求返回 `unavailable`，不会改投其他库或重发在途写入。开发者列表暂时沿用该库最近一次完整查询的摘要。成员只能看到在线库中仍有权访问的对话。跨库设置、项目信任和完整引用统计需要所有进程在线。
- **0 号离线**。其他在线 Worker 仍能列出本地可用的模型，读取已有项目的文件和 Git 状态，并在原项目新建普通会话。网关核对目录归属及文件系统标识，目标进程核对会话索引和用户默认模型。新项目、无文件夹会话、依赖 Magpie 的模型、人工终端、上传和文件管理写入需要等 0 号恢复。原人工终端需手动新开。
- **扩容与回退**。`ARGONIUM_WORKERS` 接受 1–8 的整数。多库启动成功后，`workers/pool.json` 记录数量和每个库的唯一标识。标识也保存在各库的 Durable 会话索引中。旧清单只有数量时，首次成功启动会补齐标识。以后用 `worker` 模式启动可省略数量，也可以调大后重启。当前不自动迁移旧会话或合库，直接减少数量、改用单库模式或缺少已登记数据库会拒绝启动。如果清单与数据库不匹配，网关拒绝接管该库。备份时先停网关，再复制整个数据目录，恢复时使用同一份备份里的清单和所有数据库。不要删除清单来绕过校验。

### 查看和重试 Worker

在网关所在机器上使用同一份 `ARGONIUM_HOME` 和端口。管理连接只接受本机直连和网关自身令牌。即使所有子进程都在恢复，只要网关还在监听就能查询。配对设备和中转连接无权使用，公开的 `/healthz` 仍只报告整体健康状态。

```sh
argonium workers
argonium workers --json
argonium workers retry 1
```

从源码运行时，把 `argonium` 换成 `bun run --cwd packages/gateway cli`。列表会显示进程号、状态、成功重启次数、退避计数和下次重试时间。退避从 250 毫秒增加到最多 10 秒，进程稳定运行 30 秒后再掉线会从头计数。`retry` 只提前执行当前等待中的一次重试。进程健康、正在启动、正在退出或这次重试已被执行时，命令会拒绝操作。数据库和进程锁检查始终有效。

用 `bun run verify:pool` 验证从单库到多库、多端同步、交替和同时终止两个进程、故障期间登录和审批、成员权限、管理命令、旧客户端重连、完整重启和扩容。用 `ARGONIUM_EXECUTION=worker ARGONIUM_WORKERS=2 bun run verify` 跑双进程网关回归。

`bun run verify:worker-builds` 在临时目录打包当前平台的 Gateway 普通包和 AOT 独立程序，再对两种产物分别执行上述进程验证。[五平台工作流](../.github/workflows/workers.yml)覆盖 macOS arm64、Windows 和 Linux 的 x64、arm64。它只测试，不签名、上传或发布安装包。

## 谁可以做什么

用“改一个文件”区分三层判断。开发者在编辑器按保存、要求模型改文件、在终端运行命令，会进入三条不同的执行路径。

| 层次         | 谁做判断                                                                                                                                                              | 实际范围                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 人和设备     | [devices.ts](../packages/gateway/src/devices.ts)、[accessTo](../packages/gateway/src/access.ts)                                                                       | 创建者管理网关身份和配置。管理员操作所有项目。成员只能使用个人资料、本人设备和共享对话的专用接口。           |
| 模型工具     | [beforeTool](../packages/gateway/src/engine.ts)、[needsApproval](../packages/gateway/src/permissions.ts)                                                              | 子代理约束、计划模式、文件路径保护、会话权限模式和规则共同决定拦截、等待或放行。这里主要依据会话和工作目录。 |
| 模型命令进程 | [policyFor](../packages/gateway/src/exec/policy.ts)、[openSandbox](../packages/gateway/src/exec/sandbox.ts)、[JobManager.start](../packages/gateway/src/exec/jobs.ts) | 在启动命令时应用系统沙箱。执行层内的文件工具靠代码检查。编辑器 RPC 和人工终端不会作为模型工具再走一次审批。  |

### 可信协作

| 能力                                                          | 创建者 | 管理员 | 成员   |
| ------------------------------------------------------------- | ------ | ------ | ------ |
| 所有项目的会话、文件、Git、终端、工具审批、会话模式、项目规则 | 允许   | 允许   | 不允许 |
| 共享或停止共享开发会话                                        | 允许   | 允许   | 不允许 |
| 邀请、变更角色与项目授权、代他人配对、撤销他人设备            | 允许   | 不允许 | 不允许 |
| 网关默认权限、跨项目放行、供应商和服务配置                    | 允许   | 不允许 | 不允许 |
| 修改本人名字和管理本人设备                                    | 允许   | 允许   | 允许   |

**管理员是受信任的开发者。** 管理员拥有宿主机终端和操作项目的能力，与网关共用系统账号。创建者专属操作限制产品内的管理接口，无法提供针对恶意管理员的操作系统隔离。

- 创建者沿用 `OWNER_ID`，不可降级或删除。旧管理员保留开发权限。旧成员的项目列表迁移为仅查看明确共享的对话，无权提问。项目按会话根目录匹配，不向子目录的独立项目继承。新成员默认没有项目。
- 创建者在「设置 → 成员」为每个项目选择不可见、仅查看或可提问。开发者从会话顶栏预览并开启共享。成员通过 [collaboration.ts](../packages/gateway/src/collaboration.ts) 查看标题、项目名和当前对话正文，含后续完成的回复。正文可能包含代码和敏感信息，不自动脱敏。工具参数、思考、附件、审批、终端、执行记录和开发会话重放都不提供给成员。分叉和复制不会继承共享。编辑历史消息或切换对话分支时自动停止共享并清空个人问答。重新共享前需重新预览当前分支。
- 可提问的成员通过独立模型请求，使用源会话模型、最近共享正文和个人追问，消耗网关模型额度。每次最多取最近 60 条正文、12 条个人问答消息，合并后截取末尾 32,000 个字符。无工具、项目文件、系统终端和原会话的隐藏提示。问答按人和会话分别在执行层内存保留最近 20 轮，可清空。执行进程重启、关闭共享、归档、删除或失去提问权会清除问答。模型提供方仍按其服务配置处理输入。
- [协议服务](../packages/gateway/src/server.ts)在角色或项目变化时立即停止旧连接的推送和响应，客户端重连并重新授权。成员使用独立的 `collaboration.member` 界面。旧客户端不能通过开发接口恢复成员会话。已送达的内容和已经启动的开发任务不随撤权回收。
- 在仓库根目录运行 `bun --no-env-file packages/gateway/scripts/verify-collaboration.ts` 可用临时网关和脚本模型验证邀请、跨项目拒绝、问答、撤权与重连。

### 模式和沙箱

- [默认设置](../packages/gateway/src/settings.ts)为 `workspace-write`。环境变量 `ARGONIUM_PERMISSION=auto` 将初始默认值改为 `full-access`。已有设置和会话选择优先。
- **只读。** 网关从发给模型的工具列表中移除编辑、写入、终端输入以及命令提权参数。直接调用、脚本内调用和恢复中的调用仍在执行前检查。已保存的允许规则不能批准只读写入。规划模式保留计划文件特例。
- **只读命令。** `environment.sandbox.readOnlyShell` 表示可以运行断网的只读命令。macOS 使用 Seatbelt，Linux 需要 bwrap 支持独立网络和 PID 命名空间，Windows 使用 [MXC](desktop-windows.md#命令沙箱)。只读进程只接收筛选后的环境变量。工作区可写模式的联网能力单独报告，不要根据 `networkIsolation` 推断只读模式。
- **能力不足。** 只读与规划期间不提供 Shell，保留 `read` 并提供 [ls、find、grep](../packages/gateway/src/exec/inspect.ts)。三项检索工具仅在工作区内读取，按字面量匹配，递归跳过 .git 和 node_modules，限制条目数与读取量。已选的沙箱运行失败时，不自动在宿主机重跑。
- **工作区可写。** 沙箱内的普通命令直接运行。可写目录包括工作区、部分工具缓存、特定工作树共享的 Git 目录，以及 Unix 临时目录。Windows 无可用沙箱或显式请求出沙箱时，每条命令单次审批。在 macOS 和 Linux 上，无沙箱时沿用命令识别和授权规则。可用 `ARGONIUM_SANDBOX=off` 关闭后端。
- **完全访问。** 命令无需沙箱与常规审批，外部代理启动和 ACP 单次权限请求自动放行。规划模式和只读子代理仍有限制。切换模式约束后续操作，已启动的进程沿用启动时权限，用户可在任务面板停止。此处的命令策略不适用于人工终端和编辑器 RPC。

## 模型与编辑工具

网关创建者可在[系统提示词与 HTTP 代理](settings-audit-and-prompt-design.md)中配置所有项目共用的角色、`<rules>` 段与出站 HTTP 策略。[提示词组装](../packages/gateway/src/prompt.ts)按请求读取配置，不改变审批、沙箱或工具列表。[代理](../packages/gateway/src/proxy.ts)不改动网关进程环境或终端配置。

[模型适配](../packages/gateway/src/model-harness.ts)只选择编辑接口。按当前对话实际使用的模型 ID 识别 GPT（含 `openai/`、`openai-codex/` 前缀），提供 `apply_patch`。其他模型和未知别名使用 `edit`、`write`。切模型与切工具同时生效，运行中的工具循环沿用原模型。工具说明和 Code Mode 的编辑入口跟随选择。读取、命令、沙箱策略和授权范围保持独立。

[文件操作](../packages/gateway/src/file-operations.ts)先列出涉及的路径，再统一检查只读、计划文件例外、受保护路径和工作区范围。移动会核对源和目标。需要审批时展示整批差异，逐个检查文件版本。已有授权仍按原工具名匹配。新接口不会继承另一个编辑工具的授权。

Pi Durable 1.12.0 的 `write` 保留文件名开头的 `@` 和 Unicode 空格。`read`、`edit` 优先使用原名，找不到时在审批前尝试 macOS 文件名变体和普通空格。审批、预览、执行和历史记录使用选中的路径。执行时文件消失不会改用相似文件。旧版待审批的写入如果目标发生变化，需要重新发起。

**取消写入。** Bun 安装时为 1.12.0 应用[上游修复 7b169fb](https://github.com/earendil-works/pi/commit/7b169fb99184f0e89157807742ed3c215f0daa44) 的本地补丁。写入开始前取消会保留原文件，开始后取消会让当前写入完成，工具仍可能报告已取消。这不保证进程崩溃或磁盘故障时写入完整。升级到包含该修复的版本时，移除根清单里的对应 `patchedDependencies` 和补丁文件，更新锁文件并运行 `bun run test:scripts` 验证。

[补丁](../packages/gateway/src/patch.ts)每个路径只接受一个文件头，支持多个修改块。新增和移动不能覆盖现有文件。原文和改后文本合计限 4 MiB。先验证全部修改，再依次落盘。外部程序仍可并发写入，磁盘错误可能留下部分更改，工具会报告已完成的路径。

## Skills 与 MCP

网关自己管理[资源目录](../packages/gateway/src/resources.ts)，不依赖 `pi-coding-agent` 或 `pi-mcp-adapter`。`$ARGONIUM_HOME` 默认是 `~/.argonium`。

**Skills**　将一个技能放在 `skills/<name>/SKILL.md`。全局目录为 `$ARGONIUM_HOME/skills`、`~/.agents/skills`、`~/.claude/skills`；受信任的工作目录下依次检查 `.argonium/skills`、`.agents/skills`、`.claude/skills`。同名时项目优先，同一范围按上述顺序取第一个。不跟随技能目录内的符号链接。

```markdown
---

name: review-diff
description: Review the current git diff for missing tests and risky behavior.
---

先读 diff 和相关测试，再给出带文件位置的审查结论。
```

系统提示词只列名称、描述、路径；匹配时模型用 `read` 读取正文。`disable-model-invocation: true` 仅保留手动入口。输入 `/skill:review-diff 检查本次修改` 可显式展开；聊天记录显示原命令。会话顶部可开关技能和重新扫描。关闭命令补全不影响手动输入。技能不会增加命令权限，关闭技能也不等于限制对普通项目文件的读取。

**制作桌宠形象**　输入 `/skill:hatch-pet 一只戴围巾的白色小狐狸，等待审批时举起小旗`，让代理在工作目录制作并检查 `.argonpet` 皮肤包。把文件带到使用桌宠的设备，在「设置 → 桌宠 → 形象」导入即可切换。这个[内置技能](../packages/gateway/src/hatch-pet.ts)只在手动调用时展开，不自动安装皮肤；同名的项目或全局技能优先。

**MCP**　在设置的 MCP 页编辑或导入，也可以修改 `$ARGONIUM_HOME/mcp.json` 或 `<cwd>/.argonium/mcp.json`。支持 stdio 和 Streamable HTTP；当前读取文本和结构化结果，不包含 OAuth 登录、MCP Apps、图片返回或服务端提示词。`env` 和 `headers` 是字面值，不做 shell 插值，勿将凭据提交到项目仓库。

```json
{
	"mcpServers": {
		"docs": { "url": "https://example.org/mcp", "exposure": "deferred", "description": "Search product docs" },
		"local": { "command": "my-mcp-server", "args": ["--stdio"], "exposure": "direct" }
	}
}
```

- 默认 `deferred`：会话起初只有服务器简述和 `tool_search`。精确名称优先，否则按 BM25 匹配，默认加载两个、最多三个。搜索不到时返回可分页的工具名，而不是判定工具不存在。用 `server` 指定服务、空查询浏览、`offset` 翻页、完整名称精确加载、`refresh: true` 强制更新指定服务。多于三个冷服务时，不会因一次通用搜索全部启动。每轮结束最多保留六个最近加载的工具定义，必要时可再次搜索。
- `direct`：在发送消息前准备服务的全部可用工具，适合少量高频工具或不擅长搜索的模型。`hidden`：不注册工具，脚本也不能访问。会话顶部或 `/mcp` 的切换只覆盖本会话；设置页编辑服务器可保存默认模式。开启 Code Mode 后脚本可调用已注册的工具，仍走同一个审批入口。
- [客户端](../packages/gateway/src/mcp-client.ts)按会话隔离连接，空闲十分钟关闭。工具目录按工作目录和服务器配置缓存，支持 `tools/list_changed` 更新；工具结果过长会截断。打开历史记录不启动进程。`tools/list` 本身就会启动本地命令，**只配置和信任自己审阅过的服务器**，全局配置也会在工作目录下启动。信任项目不代表批准后续工具操作。
- 项目信任记录保存在网关侧；项目 MCP 文件内容变化后需重新确认。未信任项目不能启用其 Skills 和 MCP。只读模式、规划模式和子代理不执行 MCP。停用、隐藏、改变权限或替换服务后，旧审批不能用来调用新服务。

设计参考：[Pi Skills](https://docs.pi.dev/latest/skills)、[pi-mcp-adapter 的缓存与懒连接](https://pi.dev/packages/pi-mcp-adapter)、[Codex 的直接/延迟分流](https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/mcp_tool_exposure.rs#L158-L162)、[OpenCode 的工具目录保留](https://github.com/anomalyco/opencode/blob/ac31884e0c86bb879844f2832257c6fa8d503314/packages/core/src/mcp/index.ts#L758-L785)和 [Gemini CLI 的目录更新](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/core/src/tools/mcp-client.ts#L508-L525)。

## 一次需要审批的调用

1. [prompt.ts](../packages/gateway/src/prompt.ts) 组合角色、环境和指令文件。先读网关目录的 `AGENTS.md`，再由外向内读到工作目录，每层优先 `AGENTS.md`，其次 `CLAUDE.md`。这些指令文件不受 Skills 与 MCP 的项目信任开关影响。
2. [openEngine](../packages/gateway/src/engine.ts) 注册读写编辑、命令、交互、子代理等工具。工具任务进入 `Approvals` 扩展的 `beforeTool`。例如需要人工决定的写入会先尝试生成[差异预览](../packages/gateway/src/diffs.ts)，然后记录待决项，等待 Durable 信号，期限一天。这里没有预先拉起一个空等审批的命令进程。
3. [投影](../packages/gateway/src/project.ts)把待决项变成 `pendingInteractions`。主会话用休眠任务过滤过期项，子代理的审批也可出现在父会话。[PendingInteractions](../packages/web/src/components/PendingInteractions.tsx) 检查连接、同步和成员权限，提交 `interactions.respond`。
4. `SessionRegistry.respond` 检查当前是否还在等待，按任务找到原调用，通过 `answerApproval` 或 `answerQuestion` 发信号。正常重复回答只有首次送达返回 `accepted: true`。重启时 Durable 重新执行等待中的判断，重建内存里的待决项。网关的进程内字典本身不持久化。
5. 「允许一次」只批准本次调用。网关核对当前请求对应的工具和命令前缀，拒绝客户端扩大范围，只有成功送达的回答能保存规则。客户端通过 `permissions.scopes` 能力识别项目授权和规则管理接口。

| 选择                       | 生效范围                                                                           | 保存和撤销             |
| -------------------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| 允许一次 `allow`           | 当前调用                                                                           | 不保存                 |
| 本会话允许 `allow_session` | 会话索引中的 `grants`，重新打开仍生效，分叉或复制到新会话时不继承                  | 有该会话操作权限的用户 |
| 本项目允许 `allow_project` | 所有使用相同根目录的会话和用户。以网关记录的会话目录为准，子目录单独开会话时不继承 | 创建者、管理员         |
| 全网关允许 `allow_always`  | 所有用户和项目                                                                     | 创建者                 |

项目和网关规则存放在网关数据目录的 `settings.json`。网关不从项目文件读取授权。命令规则匹配完整前缀及其后续参数，例如批准 `bun run` 会涵盖 `bun run build` 和 `bun run test`。组合命令仍逐段检查。文件工具授权覆盖同一工具的所有路径，受独立的路径保护和只读限制约束。共享规则不能授权出沙箱。只允许单次批准的请求不提供保存选项。

[权限页](../packages/web/src/components/settings/PermissionSettings.tsx)通过 `sessions.permissionRules` 查看当前会话适用的规则，通过 `sessions.revokePermission` 按范围和规则撤销。撤销只影响后续调用，其他范围的同名规则仍有效。新客户端用 `settings.update.defaultPermissionMode` 独立更新网关默认值，避免用旧快照覆盖授权。收紧权限后，[任务栏](../packages/web/src/components/JobsPanel.tsx)标明仍在使用较高权限的命令，用户可以逐条停止。

等待审批的 `edit`、`write` 和 `apply_patch` 记录每个目标文件的实际路径、文件标识、大小及时间戳。[网关](../packages/gateway/src/engine.ts)在接受授权和恢复执行时均核对[这些信息](../packages/gateway/src/diffs.ts)。如果等待期间有人新建、替换或修改了文件，旧请求会被拦下。此时可以拒绝请求，让助手重新读取并提出变更。检查与写入之间没有加锁，仍可能发生并发写入。

## 规划模式的边界

[ask 和 exit_plan_mode](../packages/gateway/src/interactive-tools.ts) 共用等待机制。问答按题核对选项和文字，保留备注。提交后的答案、计划决定和修改意见随工具结果回放。

- [规划检查](../packages/gateway/src/plan-mode.ts)只给当前会话的 `plans/<sessionId>.md` 开放读写例外。拒绝计划目录或文件为符号链接、计划文件有多个硬链接等情况。其他文件按只读策略检查，所有编辑工具都不能修改工作区。已在等待普通审批的调用恢复时也要过规划检查。
- 只有主助手能写和提交方案。规划时不向模型提供清单和目标工具，旧调用也不能改清单；用户已有的清单和编辑仍保留。子代理只做调研，即使继承父对话也没有方案写入例外。在规划期间启动的子代理在批准后仍只读。见[规划回归测试](../packages/gateway/src/plan-workflow.test.ts)。
- 新发起的 shell 调用需要通过[只读命令判断](../packages/gateway/src/permissions.ts)。规划期间不拼接用户配置的命令前缀，不接受出沙箱请求。即便原会话选择完全访问，也按只读策略启动。无法提供只读命令沙箱时，仅保留受控的文件操作和检索。已有进程和人工终端保持原状。
- `exit_plan_mode` 提交非空计划，在 Durable 中记住本次审阅的文本。等待审阅时不能通过切换开关直接退出。批准前重新读取文件，若内容改变或文件不可读，仍能退回修改。退回后继续规划，批准后退出规划模式。
- 「新会话实施」由 `implementFresh` 在同目录启动，发送已审阅的计划，沿用权限级别，不继承原会话单独保存的授权。`session_requested` 让正在显示原会话的 Web 给出「打开」提示，点击后才导航。

## 目标与任务清单

**Todo** 是共享的执行进度，不是待批准的计划。主会话用 [`update_plan`](../packages/gateway/src/todo.ts) 建立清单，`edit_tasks({})` 只读最新版本，`edit_tasks({resume:true})` 读取并关联尚未完成的清单，带 `expectedRevision` 和 `changes` 按任务 ID 批量更新。未完成的清单换成另一份或覆盖用户编辑时必须核对版本。最多 50 步，状态为 `pending`、`in_progress`、`completed`、`skipped` 或 `failed`，最多只有一步进行中。跳过不算成功，失败仍需处理。提示词按可独立验证的成果拆分，不要求固定条数。

界面通过 `builtin:todo` 的 `edit` 使用同一套版本和校验规则。编辑不会启动或中断模型、授予权限或代替审批。插话与停止后继续的区别见[清单如何跨回答](task-progress.md#清单如何跨回答)；清除已完成的活动清单不会删除历史记录。

**Goal** 只由用户[显式启动或恢复](../packages/gateway/src/workflow-commands.ts)，与规划模式互斥。仅在目标执行中，主助手可用 `get_goal` 查询，用 `update_goal` 报告完成、遇阻或按用户要求暂停，不能替用户开新目标、重启或加预算。收尾报告不提供工具；回到普通对话后恢复常规工具，不再提供目标工具或 `goal_wait` 参数。工具权限和审批照常生效。子代理和 Code Mode 脚本不能操作这些工作流工具。

- [执行边界](../packages/gateway/src/goal.ts)：在同一次 Durable 运行内，用 `onYield` 判断是否继续，`afterTools` 检查工具轮次。自动继续不作为用户消息展示。排队的用户输入优先。每次启动或恢复最多 20 轮目标推进、100 轮模型回答（含工具轮）；连续三轮未获得新的有效工具结果时停下。模型仍需自行核验结果，不能把清单打勾当作证明。
- [等待后台结果](../packages/gateway/src/goal-wait.test.ts)：本次目标派出或续派的后台子代理按 ID 和轮次匹配。需要命令退出结果时，主助手同时传 `run_in_background: true` 和 `goal_wait: true`；普通通知、PTY、前台等待到期或用户转后台的命令不自动等。等待期间不请求主模型、不增加轮次或停滞次数。匹配结果写入后按原预算继续，用户插话优先；10 分钟未收到结果则暂停，不终止后台工作。已暂停目标的迟到结果只记入历史，不另起回复。
- `--tokens` 是主会话本次目标累计的输入、缓存写入、输出总额，不含缓存读取和独立子代理。恢复不会清零。预算在收到结果后检查，不是供应商计费硬上限，最后一个请求可能超额。
- [分支状态](../packages/gateway/src/workflow-state.ts)随 Durable 对话保存，按分叉点恢复。网关重启或复制正在执行的对话不会自动续跑目标。`ui.extensions` 仅提供会话内置的 `builtin:goal` 和 `builtin:todo` 状态与操作，不加载用户脚本。界面操作必须带上当前 `actionRevision`，防止跨端操作覆盖另一端的修改。

[使用示例](web.md#目标与任务清单) · [自动化用例](../packages/gateway/src/goal.test.ts)

## 三种后台工作

|            | 模型命令                                                                                                                                       | 子代理                                                                                                                                                 | 人工终端                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 创建与归属 | [bash](../packages/gateway/src/exec/tools.ts) → [JobManager](../packages/gateway/src/exec/jobs.ts)，以会话 ID 管理。子代理命令也映射到父会话。 | [Agent 工具](../packages/gateway/src/engine.ts) 或 `subagents.mention` → [单独的 Durable 对话](../packages/gateway/src/subagents.ts)，父索引持有记录。 | [terminal.create](../packages/gateway/src/workspace/index.ts) → [TerminalManager](../packages/gateway/src/workspace/terminals.ts)，以目录和终端 ID 管理。 |
| 如何观察   | 前台输出进入工具调用，转后台后用 `job_output` 读取、`job_list` 查看，运行项进入 `SessionState.processes`。                                     | 父会话有 `subagents` 摘要，子对话可打开阅读。支持插话、续跑、移到后台和交付暂留的报告。                                                                | `terminal.attach` 返回缓冲和序号，后续接收单独的 `terminal_event`。                                                                                       |
| 停止       | 模型可 `job_kill`，用户可 `sessions.stopProcess`。前台等待中中止回复通常会停止命令，已转后台的继续。                                           | `subagents.stop` 可单独停止。前台等待被取消有停止逻辑，后台工作可继续。                                                                                | 收起、切会话或关闭标签只断开订阅。用户确认终止后才发 `terminal.close`，详见[工作区](web.md#同一目录的两个会话会共享什么)。                                |
| 网关重启   | 核对 `jobs/running.json` 中的进程身份后尝试清理遗留进程组，向会话写中断提示，不接管旧进程。                                                    | 内置子代理继续跟踪未完成对话和报告。外部任务标为中断，不自动重跑。                                                                                     | `terminals/` 的历史恢复为 `exited`，无法继续输入到旧进程。                                                                                                |

**等待和唤醒。** 进程是否继续运行（`background`）与是否需要模型再回答（`completion`）分开。`bash` 和 Code Mode 的 `tools.bash` 共用这套行为，不猜测命令是检查还是服务。

| 调用结束时                                                                             | 返回                                      | 进程退出时                                                                         |
| -------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| 已拿到结果                                                                             | `background: false`                       | 本次调用直接返回，不再通知。                                                       |
| 前台等待到期（默认 120 秒，最多 600 秒）                                               | `background: true, completion: "collect"` | 更新原命令和任务面板。即使失败，也不投递消息、不唤醒模型；用 `job_output` 取结果。 |
| 主对话 `run_in_background: true`（先观察约 1 秒）或用户手动转后台                      | `background: true, completion: "steer"`   | 原回复还在执行工具时可供下一步读取；否则只留记录，输出仍可领取。不会启动新回复。   |
| 用户要求稍后汇报，主对话同时传 `run_in_background: true` 和 `wake_on_completion: true` | `background: true, completion: "notify"`  | 未被领取的结果可以唤醒原分支。                                                     |

**结果归谁。** 正在用 `job_output` 等待的调用优先。[投递逻辑](../packages/gateway/src/job-delivery.ts)用本轮第一条输入标识原回复。`steer` 在工具执行期间走 Durable 的 `write`，避免最终答复边界把排队输入变成新请求。`notify` 才使用可唤醒的输入。不同策略不混批，不合并用户消息。主动领取时，按任务 ID 在同一事务里撤回排队片段，保留其他任务。已进入历史的通知不撤回。最多内联 2 KiB 未读输出；更长的只报状态和读取方式，不移动输出游标。

切换分支后只在原分支记结果。停止回复会撤销已有命令的唤醒权限；下次普通输入解除会话静默，不重新订阅旧命令。手动停止进程只记提示，模型自己停止的命令不另发通知。子代理启动的命令只供它领取，不单独叫醒父会话。`/goal` 的 `goal_wait` 仍走原目标内的等待和预算，不允许独立唤醒。

**设计依据。** 参照 Codex 将[进程结束事件](https://github.com/openai/codex/blob/da12e6345b41db623b20b8b1256df4de1f6aa61c/codex-rs/core/src/unified_exec/async_watcher.rs#L308-L357)与[供后续请求使用的状态摘要](https://github.com/openai/codex/blob/da12e6345b41db623b20b8b1256df4de1f6aa61c/codex-rs/core/src/context/world_state/command_sessions.rs#L73-L139)分开，保留 Argonium 自己的等待时间和工具名。DeepSeek Harness 会[把等待超时转成作业](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/shell/tool-bash/src/index.ts#L403-L471)，[默认允许空闲唤醒](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/jobs/tool-jobs/src/index.ts#L352-L427)。这里仅对显式通知采用它的[先取走就撤回](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/jobs/tool-jobs/src/index.ts#L522-L531)做法。行为测试见[进程](../packages/gateway/src/exec/jobs.test.ts)和[对话](../packages/gateway/src/job-branch.test.ts)。

**CodeMode。** 网关用 Pi Durable 的 codemode 扩展和 QuickJS。`argon.codemode` 保留原布尔设置：`false`（默认）关闭，`true` 保留直接调用并增加脚本入口。`"only"` 将支持脚本调用的工具移到脚本里，内置工具的声明和规则放在 `<codemode>` 段，MCP 接口按需用 `api()` 查询。`ask`、`exit_plan_mode`、`Agent` 等仅模型可用的工具仍直接调用。脚本的每次调用仍进 `beforeTool`。

**脚本时限。** 脚本结束不回收已经转入后台的命令。脚本自己指定的 `timeout_ms` 会在等审批时继续计算，可能先于审批到期。[本次复核](sources.md#额外复核)已重现这一点。

## 命令和交互式输入

[模型工具](../packages/gateway/src/exec/tools.ts)共用一个 [JobManager](../packages/gateway/src/exec/jobs.ts)。`bash` 默认通过管道启动一次性命令，`tty: true` 改用 100 列、30 行的 PTY。两种方式都能用 `run_in_background: true`，也可由用户在等待期间手动转后台。原进程和作业 ID 保持不变。仅前台等待提前结束，其他结果等待者不受影响。

- `job_list()` 列出当前对话运行和最近结束的后台作业。`job_output({job_id, wait_seconds})` 读取新增输出，可等到结束或期限届满。读运行中的输出或取消等待不会取消通知。空闲会话收到新输入时，若运行中及已退出未收取的作业清单有变化且非空，模型会收到一次简报（最多 16 项，追加到历史，不改系统提示词）。
- 每会话最多运行 16 个作业，保留 32 个已结束的作业，优先保留其中最多 16 个未收取的结果。输出有内存尾部缓冲、`jobs/<id>.log`、工具返回裁剪等多层处理。对话中的 `process.output` 只保留工具执行期间的输出。实时查看使用[任务面板](web.md#任务面板)。
- `job_input({job_id, chars})` 向当前对话自己启动的后台 PTY 写入原始字符，提交一行须包括换行。输入可能被终端回显，避免发送凭据。只读、规划模式和只读子代理禁用输入。工作区写入模式每次询问，完全访问模式直接发送。启动时选定的沙箱持续生效。
- `job_kill({job_id})` 终止运行中的任务。PTY 依赖本机原生模块，不可用时明确失败。网关重启时尝试清理遗留进程，历史任务列表仅在本次网关运行期间有效。

## 子代理的分支和工作树

`@类型名` 新建任务，`@实例名` 给已有任务发消息。例如 `@explore` 新建的首个实例默认为 `@explore-1`。旧会话中与类型同名的实例可用 `@实例ID` 访问，补全菜单会自动使用 ID。

- [类型发现](../packages/gateway/src/agents.ts)默认提供可修改的 `general-purpose` 和只读的 `explore`。开启自定义后依次读取网关的 `agents/`、项目的 `.argonium/agents/`，后者的同名 Markdown 定义优先。设置中的类型模型、禁用名单等也受自定义开关影响。
- `Agent` 默认后台运行。默认每会话最多同时运行 8 个，每轮默认限 60 个模型回合，触限先要求收尾。前台结果直接返回，后台结果可通知父会话。子代理不能再启动子代理。即使继承了父对话的工具清单，执行前仍要检查子代理类型允许调用的工具。
- 成功继承上下文时，从包含该次调用的消息之前分叉，沿用原对话的工作位置。此时即便同时要求独立工作树也会给出未创建的说明。没有可分叉位置时可退回独立对话。
- 可修改文件的独立子代理请求 `isolation: "worktree"` 时，[worktrees.ts](../packages/gateway/src/worktrees.ts) 从仓库 HEAD 在 `.argonium/worktrees/` 创建工作树和分支，不包含主目录未提交的内容。失败会回到原项目目录并说明。结束时若既没有改动也没有新提交，网关会尝试清理。否则保留工作树供检查，不自动合并。

## 调用网关机器上的外部代理

在消息开头输入 `@codex 检查未提交的改动`、`@claude 分析测试失败原因` 或 `@agy 检查布局`。主模型也可以通过 `Agent` 的 `subagent_type` 指定同名代理。类型名每次新建任务。继续上一轮时用详情里的输入框或 `@codex-1` 等实例名。

- **发现**　[网关启动时](../packages/gateway/src/external-agents.ts)按 PATH 顺序检查可执行文件，也查找 `~/.local/bin` 等常见目录。跨目录优先查找 `codex-acp`、`claude-agent-acp`，找不到时分别回退到 `codex exec --json`、`claude -p`。Antigravity 使用 `agy acp --stdio`。Windows 仅查找 exe。先在网关机器安装并登录对应程序。已有的同名 Markdown 类型优先。可以在设置的「子代理」中逐个关闭，或设 `ARGONIUM_EXTERNAL_AGENTS=off` 并重启网关。
- **上下文**　新任务只传任务说明，在父会话目录运行，能看到未提交的改动。外部程序使用自己的账号、项目指令、工具与模型。续聊需要外部程序返回会话 ID，ACP 还要支持 `session/load`。不会导入父对话。内置代理的继承、工作树、回合上限和运行中插话选项不适用。
- **授权**　外部代理在 Argonium 沙箱外运行，可能修改文件或把代码发给自己的模型服务。工作区可写模式下，每轮启动或续聊前展示任务和程序路径，ACP 工具请求另行询问。完全权限下，网关自动批准启动、续聊和 ACP 单次权限请求，包括正在等待审批的请求。网关不授予永久权限，切回工作区可写后，后续请求重新询问。只读与规划模式下不能启动或续聊，待审批和后续请求都会被拒绝。已启动的程序仍可能继续运行，可在面板中停止。CLI 的内部工具由其自身策略管理。
- **回报**　共享并发限制、前后台、停止和结果回传。详情显示当前任务、活动摘要和本轮报告，最多保留 128,000 个字符。正常结束时先关闭输入流，让程序保存会话，超时才逐级终止。网关正常关闭和崩溃恢复都会将未完成的外部任务标为中断，通知父会话，不自动重跑。重启时只清理能核实进程身份的残留进程组。已写入的文件保留。

## 提供方和模型

1. **添加。** [ProvidersSection](../packages/web/src/components/settings/ProvidersSection.tsx) 从 `providers.types` 选类型，经 `providers.add` 建实例。同一类型可建多个。界面和会话用实例 ID 与模型 ID 引用模型，改名保留 ID。内置类型可隐藏目录模型或补充模型，通用类型维护自己的列表。
2. **保存。** [models.ts](../packages/gateway/src/models.ts) 的 `ProvidersFile` 版本 2 用 ID 作键，`retired` 记录删除的 ID，`seen` 记录环境导入。旧的自定义项、登录过或改过地址的内置项迁移时尽量保留 ID。按原文件是否存在保留 `providers.v1.json`、`endpoints.v1.json`。这描述的是 Argonium 旧格式升级。
3. **认证。** Pi 内置类型的凭据按实例写入 `auth.json`。通用实例的密钥或环境变量引用可在 `providers.json`，请求头也在配置中。两份文件都可能含敏感信息。[配置加载](../packages/gateway/src/config.ts)对提供方的取值优先级为进程环境、`gateway.env`、`ARGONIUM_ENV_FILE` 指向的文件。文件值没有整体注入进程环境，但模型命令本身会继承网关的进程环境。
4. **登录和调用。** [AuthFlows](../packages/gateway/src/auth.ts) 管理交互式登录，`auth_flow` 与模型运行中的待决工具分开。同一类型不同实例的 OAuth 并行登录会被[处理器](../packages/gateway/src/methods.ts)拒绝。[asInstance](../packages/gateway/src/provider-instance.ts) 给 Pi 内置实现传入类型 ID，转换同实例历史，返回时再改回实例 ID。通用实例走 `createProvider`。
5. **刷新和删除。** 提供方变化触发 `providers_changed`、刷新已加载会话及 Web 模型列表。删除前界面调 `providers.references` 列出相关设置和正在引用该实例的非空主会话数，确认后调 `providers.remove`。网关清理已识别的默认模型、轮换列表、子代理和搜索模型设置，未重写全部对话或自定义类型文件。旧会话继续用已删除实例发消息可得到 `run:no_model`。

新会话优先用仍可选的默认模型，否则用列表首项。Pi 的 `getAvailable()` 没列出真实模型或设置 `ARGONIUM_FAUX=1` 时，网关会列出 `faux`。后一个开关不会移除真实模型。兼容实例可省略密钥。显式引用的环境变量缺失时，网关会从可用列表中排除此实例。真实订阅登录和续期仍待实测。

**默认模型和思考级别。** [settings.ts](../packages/gateway/src/settings.ts) 在 `settings.json` 的 `preferences` 下按网关用户保存个人选择。客户端用 `models.setDefaults` 修改个人默认值，`settings.get` 返回合并了网关基础设置的结果。会话中选模型会同时更新个人默认值，传入 `sessionOnly` 时只改当前会话。未发送消息的普通草稿跟随本人默认值。其他已开始的会话、临时指定了模型的草稿和子代理保留原选择。

思考级别按用户、实例 ID 和模型 ID 记忆。新会话和切换模型时优先用记忆值，再用个人或网关默认值，最后回退到 `medium`。网关按模型能力调整级别。删除实例会清理相关偏好。

**运行中切换。** [engine.ts](../packages/gateway/src/engine.ts) 将下一轮的选择写入会话文档 `argonium.selection`。输入栏显示下次使用的模型，当前运行沿用 `pi.agent`。回复完成后在 `afterRun` 应用选择，中止、失败和重启恢复时通过空闲状态检查补上。[验证用例](../packages/gateway/src/model-selection.test.ts)覆盖运行中切换和中止。

### Magpie 社区插件

普通 Bun 网关和桌面完整版支持。网关所有者在「设置 → Magpie 插件」中启用，在「插件」里搜索社区插件，核对包名、版本和来源后安装。切到同页的「账号」按提示登录，再到会话模型菜单选择模型。无需安装 Pi 扩展、Go 程序或另一个 Bun，也不用启动 Magpie 网关。实验性 AOT 版不带可单独执行脚本的 Bun，因而不提供此入口。

- **账号即实例。** 每个插件账号都注册为独立的提供方实例（`magpie-名称` 或 `magpie-名称@槽位`），各自拥有模型列表、用量和登录状态，不设账号池，也不做自动签到。插件支持时可添加更多账号、重命名、查看用量和手动签到。移除插件会撤下模型，登录凭据仍保留在插件自己的 `plugin-auth.json`；要删除凭据，请先在账号行退出登录。
- **信任边界。** 仅提供 `@magpie-community/opencode-…-auth` 认证插件的安装。安装禁用生命周期脚本，但运行时插件拥有网关系统用户的权限，能读写文件和凭据。只安装可信插件，并确认供应商允许这样使用账号。能安装不代表真实账号或每个模型都兼容。
- **状态与退出。** `$ARGONIUM_HOME/magpie.json` 保存开关和账号别名，`magpie/` 下的 `config.json`、`managed-plugins/` 和 `plugin-auth.json` 分别保存插件配置、安装目录和登录凭据。它们与独立 Pi、Magpie 的数据分开。停用或移除插件会撤下模型，但保留凭据。安装、更新或卸载会重启插件宿主，建议先等插件模型的请求完成。
- **实现。** [适配器](../packages/gateway/src/magpie/host.ts)从 `magpie-pi` 的嵌入方式移植。所有会话共用一个 Bun 子进程，通过标准输入输出调用 [Magpie OpenCode 宿主](../packages/gateway/vendor/magpie/vendor.json)。每个账号对应一个 Pi 提供方（`magpie-名称` 或 `magpie-名称@槽位`），请求格式和流式解析由 Pi AI 处理。只接模型和账号，不挂载插件工具或路由服务。
- **更新宿主。** 按 `vendor.json` 从同一上游提交原样提取 `internal/plugin/host.js`、`internal/plugin/market.json` 和 `LICENSE`，记录提交和 SHA-256。检查 `providers`、登录、`load`、`fetch` 和流控字段的变更，运行 `bun run --cwd packages/gateway test src/magpie` 和 `bun run verify`。测试使用本地模拟插件，不连接真实账号。

## 上下文压缩

自动和手动压缩沿用 Pi Durable 选出的历史前缀，近期消息原样保留。[网关](../packages/gateway/src/codex-compact.ts)直接用 Pi AI 实现[两种远程压缩协议](../packages/gateway/src/responses-compact.ts)，不依赖外部扩展。Codex Responses 使用 `compaction_trigger`（Remote V2），复用会话缓存键，按原顺序保留提示词和工具变更。OpenAI 和 Azure Responses 使用原推理端点下的 `/responses/compact`。按 API 而不是模型名选择。其他 API、接管网络请求的 Magpie 插件和带自定义摘要要求的压缩使用文本摘要。

Codex 压缩会复用当前分支上最近一次成功请求实际发送的开头提示词。网关只在内存中暂存，账号、端点、模型或提示词布局不匹配时，改用历史记录重建。默认通过 SSE 压缩；仅当官方 Codex 端点明确返回 `image.context_compression: "enabled"`，且本次压缩范围内有工具返回的图片时，才尝试 WebSocket。

服务端明确以 OAuth 规则拒绝压缩操作时，网关对相同账号、端点和模型暂停远程压缩 30 分钟，期间直接走文本摘要。暂停状态不跨网关重启。普通 403、限流、超时和网络错误不会触发暂停。

加密检查点保存在本地会话数据库中，随历史分支恢复，不写进聊天正文。切换到不兼容的账号或接口时，网关只把原检查点交给签发方生成一次可复用的文本摘要，不向它发送新消息。首次远程压缩失败时回退到 Pi 摘要；已有检查点时先尝试带检查点生成文本摘要，无法恢复则保留原记录，不用占位符覆盖历史。

## 上下文统计

只读请求 `sessions.getContextBreakdown` 读取当前分支实际送给模型的上下文。窗口占用优先采用最近一次有效的模型用量，追加内容按 Pi 的估算器计算。压缩后旧请求无法代表新上下文时，重新估算。分类按文本、图片和工具定义的估算权重分摊总量，返回名称和数字，省略正文与参数。

系统提示词和工具定义先按更新顺序合并。Skills 识别具名技能段和成功读取的 `SKILL.md`，文件内容只算一次。MCP 按工具名前缀识别，调用参数和结果归入工具调用。未加载的定义不占用窗口。自动压缩阈值沿用 Pi 的后台压缩设置，是否触发还取决于可压缩的历史长度。

会话累计用量单独读取所属分支各自的 `pi.usage` 模型记录，包括生成压缩摘要的模型请求。新分支的用量从零开始，不会重复计算公共前缀。独立会话和子代理不计入。
