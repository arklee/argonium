# 网关与执行

[架构地图](README.md) · [会话同步](sessions.md) · [权限待决问题](questions.md#多人共用的信任边界在哪里)

[startGateway](../packages/gateway/src/gateway.ts) 把几组服务接到同一个协议入口。[methods.ts](../packages/gateway/src/methods.ts) 决定 RPC 交给谁，[sessions.ts](../packages/gateway/src/sessions.ts) 管已打开的会话和用户操作，[engine.ts](../packages/gateway/src/engine.ts) 把项目规则接到 Pi Durable。工作区的文件、Git 和人工终端走[独立处理表](../packages/gateway/src/workspace/index.ts)。

## 谁可以做什么

用“改一个文件”区分三层判断。成员在编辑器按保存、成员要求模型改文件、成员自己在终端运行命令，会进入三条不同的执行路径。

| 层次         | 谁做判断                                                                                                                                                              | 实际范围                                                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 人和设备     | [devices.ts](../packages/gateway/src/devices.ts)、[accessTo](../packages/gateway/src/access.ts)                                                                       | owner 始终是管理员。其他管理员也可管理配置与用户。成员按分配的项目路径和子路径工作。对话操作查会话目录，文件变更查请求路径，终端输入等查终端目录。读列表另行放行，包括跨项目打开会话、读文件、看 Git 和附加终端等。 |
| 模型工具     | [beforeTool](../packages/gateway/src/engine.ts)、[needsApproval](../packages/gateway/src/permissions.ts)                                                              | 子代理约束、计划模式、文件路径保护、会话权限模式和规则共同决定拦截、等待或放行。这里主要依据会话和工作目录。                                                                                                        |
| 模型命令进程 | [policyFor](../packages/gateway/src/exec/policy.ts)、[openSandbox](../packages/gateway/src/exec/sandbox.ts)、[JobManager.start](../packages/gateway/src/exec/jobs.ts) | 在启动命令时应用系统沙箱。网关进程内的文件工具靠代码检查。编辑器 RPC 和人工终端不会作为模型工具再走一次审批。                                                                                                       |

**项目成员资格不提供操作系统级的租户隔离。** `accessTo` 对分配项目内的 `sessions.setPermissionMode` 没有单独排除 `full-access`，[会话权限菜单](../packages/web/src/components/SessionControls.tsx)也提供这个选项。`policyFor` 的输入没有成员的项目列表。项目列表、写入资格、数据可见范围因此要分别讨论。

### 模式和沙箱

- [默认设置](../packages/gateway/src/settings.ts)为 `workspace-write`。进程环境 `ARGONIUM_PERMISSION=auto` 会把起始默认值改为 `full-access`。已有设置和会话自己的选择可以覆盖它。`read-only` 下文件工具禁止写入，计划模式另有阻止规则。
- macOS 探测 Seatbelt，Linux 探测 bwrap，成功时分别报告 `full` 和 `partial`。两者均未隔离网络。沙箱可用时，受限模式下的普通命令通常直接在沙箱内执行。工作区可写范围还包括临时目录、部分缓存，特定工作树还包括共享 Git 目录。策略另列 Git hooks 和敏感读取路径。
- `unsandboxed` 可附 `justification` 申请单次在沙箱外运行。理由在参数定义中可选，适用的授权规则也可免去询问。`full-access` 不包系统沙箱，文件工具的 `canRead` 也放行。子代理和计划模式仍有各自的检查。
- 探测失败、Windows 或 `ARGONIUM_SANDBOX=off` 时按权限规则决定是否询问。可识别的只读命令或已授权命令仍可能直接执行。已选择的沙箱启动失败时，该次命令失败，不自动无沙箱重跑。

## 模型与编辑工具

[模型适配](../packages/gateway/src/model-harness.ts)只选择编辑接口。按当前对话实际使用的模型 ID 识别 GPT（含 `openai/`、`openai-codex/` 前缀），提供 `apply_patch`。其他模型和未知别名使用 `edit`、`write`。切模型与切工具同时生效，运行中的工具循环沿用原模型。工具说明和 Code Mode 的编辑入口跟随选择。读取、命令、沙箱策略和授权范围保持独立。

[文件操作](../packages/gateway/src/file-operations.ts)先列出涉及的路径，再统一检查只读、计划文件例外、受保护路径和工作区范围。移动会核对源和目标。需要审批时展示整批差异，逐个检查文件版本。已有授权仍按原工具名匹配。新接口不会继承另一个编辑工具的授权。

[补丁](../packages/gateway/src/patch.ts)每个路径只接受一个文件头，支持多个修改块。新增和移动不能覆盖现有文件。原文和改后文本合计限 4 MiB。先验证全部修改，再依次落盘。外部程序仍可并发写入，磁盘错误可能留下部分更改，工具会报告已完成的路径。

## 一次需要审批的调用

1. [prompt.ts](../packages/gateway/src/prompt.ts) 组合角色、环境和指令文件。先读网关目录的 `AGENTS.md`，再由外向内读到工作目录，每层优先 `AGENTS.md`，其次 `CLAUDE.md`。这些是模型上下文。当前 `projects.setTrust` 只是空处理。
2. [openEngine](../packages/gateway/src/engine.ts) 注册读写编辑、命令、交互、子代理等工具。工具任务进入 `Approvals` 扩展的 `beforeTool`。例如需要人工决定的写入会先尝试生成[差异预览](../packages/gateway/src/diffs.ts)，然后记录待决项，等待 Durable 信号，期限一天。这里没有预先拉起一个空等审批的命令进程。
3. [投影](../packages/gateway/src/project.ts)把待决项变成 `pendingInteractions`。主会话用休眠任务过滤过期项，子代理的审批也可出现在父会话。[PendingInteractions](../packages/web/src/components/PendingInteractions.tsx) 检查连接、同步和成员权限，提交 `interactions.respond`。
4. `SessionRegistry.respond` 检查当前是否还在等待，按任务找到原调用，通过 `answerApproval` 或 `answerQuestion` 发信号。正常重复回答只有首次送达返回 `accepted: true`。重启时 Durable 重新执行等待中的判断，重建内存里的待决项。网关的进程内字典本身不持久化。
5. 「允许一次」只批准本次调用。网关核对当前请求对应的工具和命令前缀，拒绝客户端扩大范围，只有成功送达的回答能保存规则。`allow_session` 把规则写入会话索引的 `grants`，重连后仍然有效。`allow_always` 写入**网关级**设置，要求管理员权限，出沙箱请求不能保存为长期授权。

等待审批的 `edit`、`write` 和 `apply_patch` 记录每个目标文件的实际路径、文件标识、大小及时间戳。[网关](../packages/gateway/src/engine.ts)在接受授权和恢复执行时均核对[这些信息](../packages/gateway/src/diffs.ts)。如果等待期间有人新建、替换或修改了文件，旧请求会被拦下。此时可以拒绝请求，让助手重新读取并提出变更。检查与写入之间没有加锁，仍可能发生并发写入。

## 规划模式的边界

[ask 和 exit_plan_mode](../packages/gateway/src/interactive-tools.ts) 共用等待机制。问答按题核对选项和文字，保留备注。提交后的答案、计划决定和修改意见随工具结果回放。

- [规划检查](../packages/gateway/src/plan-mode.ts)只给当前会话的 `plans/<sessionId>.md` 开放读写例外。拒绝计划目录或文件为符号链接、计划文件有多个硬链接等情况。其他文件按只读策略检查，所有编辑工具都不能修改工作区。已在等待普通审批的调用恢复时也要过规划检查。
- 新发起的 shell 调用需要通过[只读命令判断](../packages/gateway/src/permissions.ts)。规划期间不拼接用户配置的命令前缀，不接受出沙箱请求。有系统沙箱时，即便原会话选择完全访问，也按只读策略启动。沙箱不可用或关闭时只有工具和命令规则，无法提供操作系统级隔离。已有进程、人工终端和网络访问策略保持原状。
- `exit_plan_mode` 提交非空计划，在 Durable 中记住本次审阅的文本。等待审阅时不能通过切换开关直接退出。批准前重新读取文件，若内容改变或文件不可读，仍能退回修改。退回后继续规划，批准后退出规划模式。
- 「新会话实施」由 `implementFresh` 在同目录启动，发送已审阅的计划，沿用权限级别，不继承原会话单独保存的授权。`session_requested` 让正在显示原会话的 Web 给出「打开」提示，点击后才导航。

## 三种后台工作

|            | 模型命令                                                                                                                                       | 子代理                                                                                                                                                 | 人工终端                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 创建与归属 | [bash](../packages/gateway/src/exec/tools.ts) → [JobManager](../packages/gateway/src/exec/jobs.ts)，以会话 ID 管理。子代理命令也映射到父会话。 | [Agent 工具](../packages/gateway/src/engine.ts) 或 `subagents.mention` → [单独的 Durable 对话](../packages/gateway/src/subagents.ts)，父索引持有记录。 | [terminal.create](../packages/gateway/src/workspace/index.ts) → [TerminalManager](../packages/gateway/src/workspace/terminals.ts)，以目录和终端 ID 管理。 |
| 如何观察   | 前台输出进入工具调用，转后台后用 `job_output` 读取、`job_list` 查看，运行项进入 `SessionState.processes`。                                     | 父会话有 `subagents` 摘要，子对话可打开阅读。支持插话、续跑、移到后台和交付暂留的报告。                                                                | `terminal.attach` 返回缓冲和序号，后续接收单独的 `terminal_event`。                                                                                       |
| 停止       | 模型可 `job_kill`，用户可 `sessions.stopProcess`。前台等待中中止回复通常会停止命令，已转后台的继续。                                           | `subagents.stop` 可单独停止。前台等待被取消有停止逻辑，后台工作可继续。                                                                                | 收起、切会话或关闭标签只断开订阅。用户确认终止后才发 `terminal.close`，详见[工作区](web.md#同一目录的两个会话会共享什么)。                                |
| 网关重启   | 核对 `jobs/running.json` 中的进程身份后尝试清理遗留进程组，向会话写中断提示，不接管旧进程。                                                    | 内置子代理继续跟踪未完成对话和报告。外部任务标为中断，不自动重跑。                                                                                     | `terminals/` 的历史恢复为 `exited`，无法继续输入到旧进程。                                                                                                |

**等待和唤醒。** `bash` 默认等 120 秒，`timeout` 最多 600 秒，超过后转后台。`run_in_background` 先等约 1 秒看是否立即退出。每会话最多 16 个运行中的作业。输出有内存尾部缓冲、`jobs/<id>.log`、工具返回裁剪等多层处理。对话中的 `process.output` 只保留工具执行期间的输出。实时查看使用[任务面板](web.md#任务面板)。

后台结果通过 [tellSession](../packages/gateway/src/engine.ts) 回到**会话当前指向的对话**。正常结束可提交 `input` 唤醒模型，静默时只 `write` 一条提示。用户停止回复设置 `jobsQuiet`。下次普通输入会解除静默，用户也可以显式交付暂留的子代理报告。用户手动停止的后台命令只记提示，模型自己停止的命令不会额外通知。

**脚本时限。** 网关用 Pi Durable 的 codemode 扩展和 QuickJS，默认关闭，设置 `argon.codemode` 可切换。脚本的工具调用仍进 `beforeTool`，`ask`、`exit_plan_mode`、`Agent` 及子代理控制工具只向模型开放。脚本结束不回收已经转入后台的命令。脚本自己指定的 `timeout_ms` 会在等审批时继续计算，可能先于审批到期。[本次复核](sources.md#额外复核)已重现这一点。

## 命令和交互式输入

[模型工具](../packages/gateway/src/exec/tools.ts)共用一个 [JobManager](../packages/gateway/src/exec/jobs.ts)。`bash` 默认通过管道启动一次性命令，`tty: true` 改用 100 列、30 行的 PTY。两种方式都能用 `run_in_background: true`，也可由用户在等待期间手动转后台。原进程和作业 ID 保持不变。仅前台等待提前结束，其他结果等待者不受影响。

- `job_list()` 列出本会话中运行和最近结束的后台作业。`job_output({job_id, wait_seconds})` 读取新增输出，可等到结束或期限届满。显式等待拿到终态后不重复通知，取消等待会保留通知。空闲会话收到新用户输入时，若活跃作业清单有变化且非空，模型会收到一次简报。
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
- **授权**　即使完全访问模式，每轮也先展示任务和程序路径，单次批准后在 Argonium 沙箱外运行。程序可能修改文件或把代码发给自己的模型服务。ACP 请求的单次许可会再次询问。CLI 的内部工具由其自身策略管理。只读与规划模式下不能启动或续聊。切换到这两种模式会自动拒绝待审批的启动和 ACP 工具请求，也会拒绝后续请求。已启动的程序仍可能继续运行，可在面板中停止。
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

## 上下文统计

只读请求 `sessions.getContextBreakdown` 读取当前分支实际送给模型的上下文。窗口占用优先采用最近一次有效的模型用量，追加内容按 Pi 的估算器计算。压缩后旧请求无法代表新上下文时，重新估算。分类按文本、图片和工具定义的估算权重分摊总量，返回名称和数字，省略正文与参数。

系统提示词和工具定义先按更新顺序合并。Skills 识别具名技能段和成功读取的 `SKILL.md`，文件内容只算一次。MCP 按工具名前缀识别，调用参数和结果归入工具调用。未加载的定义不占用窗口。自动压缩阈值沿用 Pi 的后台压缩设置，是否触发还取决于可压缩的历史长度。

会话累计用量单独读取所属分支各自的 `pi.usage` 模型记录，包括生成压缩摘要的模型请求。新分支的用量从零开始，不会重复计算公共前缀。独立会话和子代理不计入。
