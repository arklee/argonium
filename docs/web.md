# Web 客户端

[架构地图](README.md) · [协议与会话](sessions.md) · [前端计划](questions.md#前端计划) · [前端待决问题](questions.md#前端的组织单位是什么)

## 两个入口

浏览器和 Tauri 桌面窗口都使用 [index.html](../packages/web/index.html) → [main.tsx](../packages/web/src/main.tsx) → [App.tsx](../packages/web/src/App.tsx)，连接真实网关。早期盘点里的静态原型 `prototype.html` 不在当前源码中，不能用来判断功能是否可用。

## 体验第一阶段

在[本机开发](../README.md#本机开发)启动的正式页面里，用同一目录的两个会话 A、B 试下面的操作。需要验证「停止并发送」时，Web 和网关都要使用本工作树版本。

1. **运行中输入。** 在 A 等待工具完成时用回车或发送补充一句。消息还在输入框上方时可点「停止并发送」。等它被自然取走，按钮随之消失。[提交与去重](sessions.md#运行中插话)由网关控制。
2. **查找会话。** 左侧默认按项目展开。新项目排在置顶项目之后、其他项目之前。提问只会把会话移到项目内的最前面，不改变项目顺序。清空搜索后，拖动项目名或右键选「上移」「下移」，可在同一分组内调整顺序，置顶和未置顶项目分别排序。右键选「项目分组」，可输入组名或留空移出。分组和顺序保存在当前浏览器，按网关、环境与用户区分。点「按状态」可跨项目查看。
3. **看文件和差异。** Agent 写文件后，右栏保持原状。点正文里的本地文件链接打开文件，有行号时定位。点「已编辑」汇总看该轮记录到的工具差异，点其中的文件定位到对应差异。要看当前仓库连同旧改动，用「＋ → 工作区更改」。
4. **切换工作区。** 右上角打开空面板，或点「＋」两次分别选「新建终端」。终端、文件和其他视图同排，可以切换、拖动、关闭。切到 B，再回 A，观察 A 的标签、未保存编辑和终端。关闭终端标签后可从「＋」重新打开。要结束进程，用终端工具栏的「终止终端」并确认。

## 体验第二阶段

打开默认页面，选择一个能运行工具的模型。正文、过程和输入框共用居中的阅读区域，项目列表、顶栏与工作区共用[明暗主题](../packages/web/src/index.css)。窄屏可从左上角打开会话列表。新会话的右栏默认收起。

1. 让助手先检查两个文件，报告发现后再运行一条统计命令。若中间有可见回复，回复前后的调用会分别折叠。点击摘要在原地展开或收起调用列表。点失败数展开失败项并定位到第一项，审批仍单独显示。
2. 用顶栏的「工具调用显示」切换简洁、常规、详细。或在[设置 → 对话 → 工具调用](../packages/web/src/components/settings/SettingsDialog.tsx)修改。简洁默认只显示摘要，常规列出操作，详细还会展开参数和结果。[显示偏好](../packages/web/src/lib/transcript/tool-level.ts)按浏览器来源保存，切换时重置工具组和操作的临时展开选择。
3. 同一设置区可切换是否让模型写说明，也可指定某个模型始终开启或关闭。它影响网关[下一次请求](sessions.md#工具说明怎样随请求生效)。用 `wc -l README.md` 试验，没写说明时仍能从命令得到标题。详情保留实际命令，便于核对。
4. 流式输出时向上滚动或选中文字，阅读位置会停住。回到底部继续跟随。长回复和工具的测量方法见[第二阶段核验](sources.md#前端第二阶段)。

### 预测下一条消息

若回复结束时窗口不可见，前 10 秒内返回仍可触发预测；后台不会发起预测。输入框旁的上下文用量面板会显示本次预测未返回建议的原因，例如模型没有明确建议、超时或最后一次请求没有缓存读写。「本轮」命中率汇总了工具调用前后的多次请求，不等于最后一次请求的命中率。

在「设置 → 对话 → 输入框」开启，默认关闭。当前会话成功回复且输入框为空时，可能出现灰色建议。按 `Tab` 填入草稿，不会自动发送。采纳或自行输入只会隐藏建议，清空输入框后原建议会再次出现。按 `Esc` 可移除这条建议。

建议按网关、环境和用户保存在本机，最多保留 50 个会话，每个会话只显示与最后一条回复匹配的建议。切回会话或重新打开窗口会恢复已有建议，不会再次调用模型。

开启后，网关用刚完成回复的模型做一次临时采样。它沿用最后一次请求的完整有效上下文（包括系统提示、工具声明和历史消息）和缓存键，在末尾追加助手回复和预测指令。预测不执行工具，不写入聊天记录。多个客户端对同一回复共享一次采样；输入草稿或关闭开关会取消本端请求。

预测默认继承原推理强度。对 OpenAI Responses、Codex Responses 和 Anthropic Messages，只有 Pi 标记支持对话内调整推理强度（`supportsMidConvoEffort`）、主回复实际记录了对应档位且能安全追加 `low` 时，才把高于 `low` 的档位降到 `low`。不直接关闭推理，以免丢失历史档位标记。下一轮正常对话仍用原设置。

关闭时不发预测请求。若主请求禁用缓存、供应商未报告任何缓存读取或写入，或网关在发送前替换了请求内容（例如展开远程压缩记录），网关会跳过预测。预测有独立的输出上限和 10 秒超时，超时或输出被截断时不显示建议。即使已有缓存，也不能保证下次命中；缓存读取、未命中的输入、推理和新输出都可能计费。供应商返回的预测用量计入会话总用量。

## 目标与任务清单

在输入框点「＋ → 目标」，或直接发送 `/goal 修复导出失败，并运行回归测试`。目标模式会持续推进，不必每轮手动发送「继续」。想先确认方案时请改用[规划模式](#审批问答与计划审阅)。

- `/goal --tokens 50k 修复导出失败并验证`：设置总预算。展开目标栏可看轮次、用量、执行时间和停止原因。
- `/goal pause` 或点暂停。暂停后可用 `/goal edit 新目标` 修改，再用 `/goal resume` 继续。预算耗尽时可用 `/goal resume --tokens 80k` 提高**总额**，不是再加 80k。
- `/goal complete` 手动标记完成，`/goal clear` 清除目标。未完成的目标不会被新目标静默覆盖。停止或重启后需要手动恢复；[自动停止条件](gateway.md#目标与任务清单)。

普通对话也能用任务清单。比如告诉助手「请用任务清单跟踪这次迁移，做完一步就更新」。清单跟随当前工作，最后一步完成后仍会显示到回答结束。之后点回答上方的用时查看执行过程，点步骤数查看清单，两者可独立展开。跳过的步骤单列，不算完成。清单不占用输入框，也不要求开启目标或规划模式。

长清单默认显示当前或下一项附近的 5 项，点「查看全部任务」读完整说明。助手切换任务后，第一组工具操作会带上任务名，可展开核对过程。工作中插话，清单随收到插话的回答继续；停止后点「继续」可以接回未完成的清单。重开应用或另问新问题不会自动重启旧任务。详见[任务进度与执行记录](task-progress.md)。

在当前清单中，可以添加任务，点铅笔修改标题和描述、调整顺序、标记完成、重新打开或移除任务。编辑仅改变清单，不会启动或停止执行；要让空闲的助手继续工作，请再发送消息。若另一端或助手已修改清单，请核对最新内容再编辑。清除已完成的清单后仍保留本轮记录。旧版无任务 ID 的清单只能查看或在完成后清除。

## 审批、问答与计划审阅

[待处理区](../packages/web/src/components/PendingInteractions.tsx)位于输入框上方。点标题收起或展开，多个请求用左右箭头切换。草稿和对话输入分开。切换会话或切换请求时，[问答和计划反馈草稿](../packages/web/src/stores/interaction-drafts.ts)留在当前页面内存里，刷新页面会丢失。已处理的请求不能再次提交。

1. **审批。** 核对[文件路径与差异或命令与工作目录](../packages/web/src/components/InteractionCard.tsx)，选择「拒绝」或「允许一次」。使用下拉菜单查看可选授权范围。创建者和管理员可保存项目授权，网关级规则仅创建者可以保存。若只允许单次审批，卡片隐藏更多选项。
2. **问答。** [ask](../packages/web/src/components/AskCard.tsx) 按题显示单选、多选或自由输入。选项题也能填写自己的答案和补充说明。点题号回看，全部答完才能提交。焦点在卡片内时可按数字选项、Enter 继续。在文本框用 ⌘/Ctrl + Enter 继续，普通 Enter 保留给输入。历史里的[已回答摘要](../packages/web/src/components/transcript/InteractionSummary.tsx)可展开核对各题和备注。
3. **规划。** 输入区开启「规划模式」后，助手可调查和编写计划。提交的[计划卡片](../packages/web/src/components/PlanApprovalCard.tsx)先在对话里展示。点「审阅计划」在右栏读原文，点「展开审阅」扩大阅读区域，宽度足够时显示标题目录。窄屏可点「对话」返回。每个会话复用一个计划标签，和上一阶段的代码审阅分开。
4. **决定。** 「提出修改」可填写意见并退回。对话和侧栏共享这份草稿。「开始实施」在当前会话继续。「新会话实施」直接启动，通知里的「打开」只负责切到新会话。已处理的标签保留提交时的文本和处理结果。点「打开文件」看磁盘上的文件，若版本已变，需退回修改后再审阅。[网关检查与沙箱范围](gateway.md#规划模式的边界)

## 系统提示词与代理

网关创建者点击左下角齿轮，在「Agent → 系统提示词」编辑角色和通用规则，也可以搜索 `rules`。清空规则表示不发送这一段，恢复默认则使用网关的默认规则。保存后，已有对话的下一次模型请求也生效。

「通用 → 网络 → HTTP 代理」提供自动、直连和手动模式，作用于网关发出的模型与 AI 服务 HTTP 请求。两个入口都需要网关提供对应能力。[保存、权限与适用范围](settings-audit-and-prompt-design.md)

## 管理账号和选择模型

在设置的「模型」分组下，「内置供应商」用于添加账号和兼容接口，「Magpie 插件」用于安装社区插件和登录插件账号。两者的模型都能在会话中直接选择。

在「内置供应商」中，同一类型可添加多个实例，例如「个人」和「公司」。点「管理模型」可直接修改可见列表，展开「连接设置」可修改地址和认证。内置供应商列出自带的目录。兼容接口通过「从该地址获取」预览模型，勾选后保存。全选和取消只作用于当前筛选结果。手动输入模型 ID 后按回车或点加号，可设置显示名称、上下文长度和推理能力。[目录合并逻辑](../packages/web/src/components/settings/provider-catalog.ts)

聊天工具栏只显示模型名，悬停可查看供应商。[模型选择器](../packages/web/src/components/ModelCombobox.tsx) 默认打开当前账号的模型列表。在左侧切换供应商，窄窗口用顶部下拉框。搜索账号、模型名或 ID 时会跨供应商查找，清空搜索后回到之前浏览的账号。

收藏按网关环境、用户、实例和模型区分，保存在当前客户端。切换时勾选「仅本会话」可保留个人默认值。运行中修改会在下一轮生效。详见[持久化行为](gateway.md#提供方和模型)。

## AI 服务

网关所有者在设置的「应用」分组下打开「AI 服务」，配置联网搜索、语音输入和图像生成。配置对整个网关生效，三项默认关闭，各自独立。打开开关后按提示选择来源并保存。关闭开关会保留配置。已有账号可直接从「内置供应商」复用。删除绑定的账号会关闭对应服务。

- **联网搜索**可跟随当前对话模型、固定搜索模型或使用独立搜索服务。跟随模式下，当前模型不支持搜索时不会切换到其他账号。支持读取网页正文的来源还会提供 `url_context`。查询词和要读取的网址会发给所选服务。
- **语音输入**启用后，点击输入框旁的麦克风开始录音。音频通过网关发给转写服务，转写文字插入草稿，确认后再发送。网页需要 HTTPS 或 localhost。设置里的「试录音」也会调用转写服务，结果只显示在设置页。
- **图像生成**复用 ChatGPT、OpenAI 或兼容接口。模型调用时会把提示词发给该服务，生成结果直接显示在对话中，不会自动写入工作区。
  - 每个供应商分别记住上次保存的模型。内置 GPT Image 2.6 和 2.5 的 Flare、Sunburst 等常用模型 ID，也可手填 ID。OpenAI API 可按需刷新模型列表，勾选标记表示该账号的列表中包含这个 ID。检查配置不会实际生图。
  - Codex 订阅默认沿用 Codex 客户端的 `gpt-image-2` 请求。订阅服务可能忽略请求的版本。展开生图详情可以对照请求的模型 ID 和服务端返回的模型 ID。未返回时不会推断实际版本，也不会自动换用付费 API。

「检查配置」只检查来源与凭据是否可读取，不验证远端服务或额度。实际调用可能计费。独立服务密钥保存在网关数据目录的 `ai-services.json` 中，客户端只能查看密钥状态。也可在网关环境里设置 `TAVILY_API_KEY`、`BRAVE_API_KEY`、`BOCHA_API_KEY`、`OLLAMA_API_KEY`、`GROQ_API_KEY`、`SILICONFLOW_API_KEY` 或 `ZHIPU_API_KEY`。页面中保存的独立密钥优先。更改自定义转写接口地址时，需重新填写该地址所需的密钥。

## 执行记录

在右栏新建标签时选择「执行记录」，按当前分支的对话轮次排查 Agent 的行为。主对话里的调用摘要始终原地展开，不会打开或切换右栏标签。

- **先看顺序。** 最近一轮默认展开。每次模型请求下列出它直接调用的工具，用缩进和箭头标出脚本内部的调用。主对话里合并的进程轮询也会列出，因此这里的计数可能不同。可按模型、工具名、调用 ID、命令或文件搜索，叠加「只看失败」筛选。筛选后计数只含匹配项，请求编号不变。
- **点请求看用量。** 查看记录的模型、耗时、停止原因、直接调用的工具、Token 用量与模型输出。这里展示的是会话中记录的请求步骤，不是完整的 HTTP 报文。
- **点工具查细节。** 「参数」「输出」「预览」分开显示。失败项优先显示输出；预览沿用工具视图，可看差异、复制命令等。展开「调用 ID 与来源」可核对上级调用和来源。子代理有独立的对话入口。

点「返回」或在详情中按 Esc 回到原列表，保留筛选和阅读位置。「回到对话」定位对应的工具组或轮次。

## 上下文与用量

点击输入框下方的圆环可查看上下文窗口、剩余容量，以及本轮和本会话的输入、输出、总 token 数、缓存命中率和预估费用。输入包含缓存读取和写入，命中率按缓存读取量除以总输入量计算。没有价格时显示「—」。

- **本轮** 从最近一条用户消息开始，合计已结束的模型请求，包括工具调用前后的多次请求。
- **本会话** 合计当前会话各分支的模型请求和压缩摘要，共享历史只算一次。子代理独立统计。网关未返回用量汇总时，按已加载的对话记录计算。
- **查看上下文构成** 打开右栏「上下文」。按占用量排列系统提示词、项目指令、Skills、内置和 MCP 工具定义、工具调用与结果及对话消息。分类为估算值，可展开查看明细。[网关统计口径](gateway.md#上下文统计)

## 窗口如何连上网关

[Shell](../packages/web/src/App.tsx) 优先接收配对链接，再读[连接配置](../packages/web/src/lib/connection.ts)。未配置时显示连接页。有配置时，`useApp.connect` 创建 `WebSocketAgentClient`、`SessionMirror`、缓存管理和事件订阅。连接后刷新会话、项目、模型、用户等，按环境尝试打开上一次的会话。首次 owner 命名由 `AdminSetup` 提示，和 `Onboarding` 分开。

[网关切换器](../packages/web/src/components/EnvironmentSwitcher.tsx) 用 URL 记住连接，直连可探测健康状态。切换通常整页重载。忘记本机记录与在服务端吊销设备是不同操作。连接令牌、URL 和已保存网关在浏览器 localStorage 的 `argon.token`、`argon.backendUrl`、`argon.gateways` 中，保留了旧前缀。

[Tauri 宿主](../packages/desktop-tauri/host.ts)向 Web 页面提供主题、通知、网关切换和本机文件接口。[desktop store](../packages/web/src/stores/desktop.ts)仅在连接本机网关时开放目录选择、打开、定位和移入废纸篓。远端连接走网关配对，不提供 SSH/WSL 环境管理或远端运行时安装。

## 会话状态怎样进入组件

1. **列表和正文分开更新。** [app store](../packages/web/src/stores/app.ts) 的 `sessions` 放摘要，`sessionStates` 放镜像发布的状态引用，`activeSessionId` 选中当前视图。[Sidebar](../packages/web/src/components/Sidebar.tsx) 能从摘要判断未打开会话是否等待输入。点开时使用 `attach` 或 `open`，新建时优先复用同一目标的空闲空会话。
2. **镜像逐条，界面可以合并。** 对已有会话的运行中更新，`pendingStates` 按会话只保留最近一次，用动画帧或 100 毫秒计时器刷新。新建、移除和非运行状态走即时路径。[SessionMirror](../packages/shared/src/session-store.ts) 在此之前已经处理序号、补齐缺口并应用事件。
3. **订阅到会话，显示到行。** `Shell` 订阅有没有活动会话，`ActiveChat` 订阅活动状态。[ChatView](../packages/web/src/components/ChatView.tsx) 组合顶栏、等待交互、输入框与侧栏。仅流式正文或工具变化时可以跳过外框更新，[SessionContent](../packages/web/src/components/conversation/SessionContent.tsx) 让正文和插槽独立取得最新会话。成员连接进入独立的 [共享对话视图](../packages/web/src/components/MemberWorkspace.tsx)，通过专用接口获取正文和个人问答。开发会话的只读模式和成员身份分别判断。
4. **输入不直接写入历史。** [Composer](../packages/web/src/components/Composer.tsx) 处理草稿、附件及 [内置命令](../packages/web/src/lib/builtin-commands.ts) `/compact`、`/name`、`/new`。普通消息交给 `sendPrompt`，特定 [@ 提及](../packages/web/src/lib/subagent-mentions.ts) 可转给子代理。等待发送的占位、服务端排队项和已确认的用户条目各有来源。[待处理区](#审批问答与计划审阅)与消息输入框可以同时使用。
5. **客户端有独立的淘汰策略。** [SessionRetention](../packages/web/src/lib/session-retention.ts) 对可淘汰的空闲镜像使用 10 个和估算 128 MiB 的软预算。活动、正在写入、[通话中](live-voice.md)、同步、待交互及部分有关联的会话等会保留。预算只计算镜像状态的估算大小。
6. **图片草稿独立于镜像。** [图片草稿](../packages/web/src/lib/image-drafts.ts)只存在当前窗口内存中，按会话 ID 隔离。粘贴后立即切换也能在原会话看到图片。发送失败保留，成功只清掉这次提交的图片。所有会话合用 64 MiB 编码预算，每张至少按 1 MiB 计，超额拒绝新增，不挤掉旧草稿。刷新、退出、更换网关或身份会清空，不写入 localStorage。

[状态视图](../packages/web/src/lib/session-order.ts)重用已过滤的项目和置顶列表。[会话摘要](../packages/gateway/src/sessions.ts)有待响应交互时优先归入「等你处理」。重试中或无运行但仍有待发输入时归入「等待中」。运行中仅有插话时仍算「运行中」。其余按停止、失败、完成和空闲区分。只有摘要、缺少可靠结束信息时显示空闲。后台命令另看[任务面板](#任务面板)。

### 正文、工具和差异

长历史在支持 `sessions.history` 的网关上按完整用户轮次向前翻页，首屏最多 80 轮，大输出时页更小。上滑靠近顶部时补一页，保留阅读位置。Home 补到第一轮，任务定位和恢复阅读位置会按需追溯；打开审阅历史时补齐当前会话，执行记录可手动加载更早的记录。旧网关仍返回完整快照，在[显示层分页](../packages/web/src/lib/transcript/page.ts)。

[Transcript](../packages/web/src/components/Transcript.tsx) 使用一条显示路径。先由 [projectSegments](../packages/web/src/lib/transcript/build.ts) 分轮和分组，再由 [projectRows](../packages/web/src/lib/transcript/rows.ts) 为用户消息、正文、过程、通知和轮次尾部等分配稳定的行键。工具展开只改变组内内容。`virtua` 按视窗挂载行，[useReading](../packages/web/src/components/conversation/useReading.ts) 管理跟随和定位，[视图缓存](../packages/web/src/lib/transcript/cache.ts) 保存高度与阅读位置。

- **正文。** 顺序追加时复用不变的轮次和行，工具更新可使相关轮次重算。回放替换历史时允许重建。[Markdown](../packages/web/src/components/Markdown.tsx) 保留 Streamdown 和安全链接处理。流式期间[按块切分](../packages/web/src/lib/transcript/stream-blocks.ts)保留以空行结束的稳定前缀，重新解析尾部。常见管线表格暂缓展示最后一行的残片，未闭合代码块先用纯文本，结束后完整解析。单个超长段落仍会产生解析成本。
- **回复中的项目图片。** `![预览](out/preview.png)` 由原会话所在的网关读取，不从浏览器所在机器取文件。支持 `fs.inlineImage` 的网关只自动读取会话目录内、解析符号链接后仍在目录内的 PNG、JPEG、GIF、WebP、SVG（最多 10 MiB）。历史消息显示文件的当前内容，不保存快照。文件不可用或网关不支持时显示文件链接。第三方对话和工具输出不触发自动读取。
- **工具。** [网关投影](../packages/gateway/src/project.ts)提供工具语义与状态。[ProcessGroup](../packages/web/src/components/transcript/ProcessGroup.tsx) 展示连续调用的摘要与失败入口。[ToolCallCard](../packages/web/src/components/ToolCallCard.tsx) 展示单个操作和证据。[标题规则](../packages/web/src/lib/transcript/tool-title.ts)优先采用有效用途说明，审批时使用实际动作。脚本有子调用时按子调用计数，脚本自己的结果和错误仍可查。文件按路径去重，调用另计。内联媒体、子代理等仍可独立展示。

- [任务入口](../packages/web/src/components/JobsPanel.tsx)显示运行中的命令。[本轮更改卡](../packages/web/src/components/transcript/TurnChangesCard.tsx)汇总成功的 `edit` 与 `write`。点文件跳到右栏差异，可[展开审阅](../packages/web/src/components/TurnReview.tsx)、逐行评论或切到工作区 Git 更改。仅 `edit` 支持有条件的撤销。[使用方式与限制](review-mode.md)

[文件导航](../packages/web/src/gui/adapters/file-navigation.ts)由用户点击或快捷键触发。普通文件按目标复用标签，轮次差异和 Git 工作区共用一个审阅标签，可在[工具栏](../packages/web/src/components/ReviewToolbar.tsx)切换范围。链接经过[分类与解码检查](../packages/web/src/lib/file-links.ts)，文件仍由网关解析读取。工具事件、后台通知、内容刷新和审批卡不触发开关、替换标签或自动聚焦。`session_requested` 仅提示，点击后才切会话。切换会话会使之前的[工作区操作句柄](../packages/web/src/gui/adapters/workspace-command.ts)失效。

## 界面从哪里装配

| 入口                                                                                                                                                                           | 实际装配                                                                                         | 容易误读之处                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [外壳](../packages/web/src/App.tsx)和[设置分区](../packages/web/src/components/settings/SettingsDialog.tsx)                                                                    | 直接渲染导航、对话、设置等，部分页面检查 `requires`                                              | 设置 ID `accounts` 对应「内置供应商」。[Magpie 插件页](../packages/web/src/components/settings/PluginsSection.tsx)用 [PluginAccounts](../packages/web/src/components/settings/PluginAccounts.tsx) 管理插件账号。 |
| [registerBuiltinSlots](../packages/web/src/slots/builtin.tsx)                                                                                                                  | Web 注册文件、Git、终端、会话检查器侧栏入口，后面三项分别检查 `git`、`terminal`、`sessions.tree` | 文件编辑器可展开到工作区主视图，检查器可展开到会话主视图。使用插槽不代表实现已移到独立包。                                                                                                                       |
| [内置目录](../packages/gui-plugins/src/catalog.ts) → [builtinDefinitions](../packages/web/src/gui/definitions.ts) → [GuiRuntime](../packages/web/src/gui/runtime/lifecycle.ts) | goal、todo、plan-mode、pet 有独立模块。子代理、媒体、诊断与 MCP 等由 Web 侧分支注册。            | [计划模式](../packages/gui-plugins/src/plan-mode/index.tsx) 对接 `planMode`。[目标与任务清单](#目标与任务清单)使用网关内置的 `ui.extensions`。                                                                   |
| [useBuiltinSlots](../packages/web/src/slots/builtin-gui.ts)                                                                                                                    | 连接时同步内置定义，断线时暂停，切换网关或实例后重新注册。                                       | 不加载第三方 GUI 模块或 iframe。Magpie 的模型插件由网关管理。                                                                                                                                                    |

## 同一目录的两个会话会共享什么

假设同一窗口中，A、B 都在一个项目目录。A 打开文件并编辑，然后切换到 B。

| 状态                         | 切换结果与来源                                                                                                                                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 输入草稿、当前回复、折叠选择 | 已有内容的[输入草稿](../packages/web/src/lib/drafts.ts)按环境和会话路径存在 localStorage，空白会话退回按目标目录。回复归会话，折叠属于视图。                                                                                                         |
| 右栏与主区域                 | [面板](../packages/web/src/stores/side-panel.ts)的开合、标签、顺序、选择和[主区域导航](../packages/web/src/gui/runtime/navigation.ts)随会话切换。宽度仍按浏览器保存。                                                                                |
| 文件、Git 和评论             | [适配器](../packages/web/src/gui/adapters/workspaces.ts)按网关地址、环境、会话和目录切换状态。A 和 B 可有各自的编辑缓冲、光标、滚动位置、文件树展开项和[审阅评论](../packages/web/src/stores/review-comments.ts)。磁盘文件、Git 和实际工作树仍共享。 |
| 人工终端                     | [点击创建](../packages/web/src/gui/adapters/panel-commands.ts)立即为该会话留一个标签。返回的终端 ID 只绑定该标签。用户切回时按 ID 从网关附加和追赶缓冲，列表变化不会自动接管其他终端。                                                               |

**恢复边界。** 页面内切换会话可恢复右栏。整页刷新后面板、未保存编辑和标签布局不保证恢复。同一浏览器标签页可用时，[sessionStorage 记录](../packages/web/src/stores/terminal-workspace.ts)只用于在原会话提供「重新打开终端」，不保存命令和输出，不自动打开。仍需对应网关保有终端或已退出的历史。其他设备看不到本机草稿或布局。

**沿一次保存追踪。** [FilePanel](../packages/web/src/components/FilePanel.tsx) 用 `fs.readFile` 建立基线，[CodeEditor](../packages/web/src/components/CodeEditor.tsx) 编辑缓冲，[saveDraft](../packages/web/src/stores/editor-drafts.ts) 提交带 `expected` 的 `fs.writeFile`。[writeTextFile](../packages/gateway/src/workspace/fs-api.ts) 优先比较哈希，没有哈希时比较大小和修改时间。冲突返回 `conflict`，Web 保留草稿，强制保存是另一条显式路径。模型的 `edit` 工具不走这个 RPC。

**沿一次文件上传追踪。** [uploadFile](../packages/web/src/lib/upload.ts) 按能力选择整份上传或开始、分块、校验提交。[工作区处理器](../packages/gateway/src/workspace/index.ts) 管理网关上的上传文件。输入框将文件引用写进提示文本，图片则可随 `sessions.prompt` 单独传递。

**沿一次外部变化追踪。** 文件树和 Git 分别有[目录刷新](../packages/web/src/lib/file-tree-refresh.ts)和[仓库刷新](../packages/web/src/lib/git-refresh.ts)。网关在创建、移动、删除、复制等处理器中调用 `changed`，普通 `fs.writeFile` 没有调用它。不能把 `fs_changed` 当作所有写入的完整日志。终端由 [terminal-session](../packages/web/src/lib/terminal-session.ts) 单独订阅和追赶输出。

## 任务面板

输入框上方逐条显示命令和子代理。前台命令运行约半秒后才显示，短命令直接看对话。点命令查看日志，点子代理查看对话，点方块只停止该项。结束后保留 15 秒，也可以点「×」提前收起，不删除记录。右栏「＋ → 任务」打开当前会话的任务列表，可转后台、停止进程、查看子代理、检查最近结束的命令及退出码。每会话保留至多 32 个已结束的作业，含不在面板显示的短命令，优先保留待领取的结果。

前台等待到期、主动后台运行、手动转后台都不会默认另起回复。只有明确要求稍后汇报时，助手才应开启[完成唤醒](gateway.md#三种后台工作)。后台成功结果归回原命令，展开可查看任务号、退出码、返回的输出和仍可用的日志。失败、中断或找不到原命令的结果保留为可展开的简短记录，不再为每次成功单列一张卡片。

点命令打开独立的[输出标签](../packages/web/src/components/JobLog.tsx)。可复制输出，在当前对话中能找到原调用时可点「定位到对话」。关标签只停止查看。右栏不会随任务启动自动展开。

当前打开的日志页按字节位置增量读取，最多回看内存中最近 256 KiB，超出窗口时提示截断。多个客户端和模型各自读取，不争用同一游标。PTY 页面只供查看，人工输入仍使用独立的终端标签。
