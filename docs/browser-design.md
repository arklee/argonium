# Browser：独立 Chrome、内置预览与 Skydive

2026-12-20 · **分期实施。** [架构地图](README.md) · [网关权限](gateway.md) · [现有 Skydive](live-voice.md)

**Browser Use 和 Skydive 共享一张标签页、一支可见指针和一套接管机制，但不自动共享画面外发和点击权限。** 用户可以从“你指给我看”切到“就点这个”，不用重新描述页面。普通调研和测试不需要持续上传视频、打开麦克风或登录 Skydive。

[试用离线指针原型](browser-pointer.html) · [预览图](images/browser-pointer.png) · [交接与验证](#从指给我看到就点这个)

## 第一期怎么用

专用 Chrome 只随[实验版构建](release.md#构建配置)提供。

1. 使用带自管网关的本机 Desktop（开发时运行 `bun run desktop`）。在「设置 → 通用 → 浏览器」检查 Chrome 路径、专用目录和端口状态。网页、纯客户端连接的外部网关和配对设备没有这些操作。
2. 从这里或输入框「＋ → 打开浏览器」启动。确认提示后才会打开可见窗口和 `127.0.0.1:9222`。**本机其他程序也能通过此端口控制专用窗口，请只在可信环境使用测试账号。** 若找不到 Chrome，请检查标准安装位置；若 9222 被占用，先确认占用者，不要直接结束陌生进程。
3. 在设置中选「停止 Chrome」并确认。停止会关闭本次专用实例的所有窗口，先保存工作。正常退出自管网关也会关闭实例；隐藏窗口或留在托盘不算退出。`$ARGONIUM_HOME/browser/chrome` 会保留，登录状态可能延续到下一次启动。

目前只交付手动启停和状态查询，不自动授予任何会话页面访问权。下文的模型操作、预览和 Skydive 交接是设计目标。

## 实施计划

每期独立验收后再开放对应能力。

1. **独立 Chrome。** 自管本机网关的 Desktop 所有者能手动启动、查看状态、停止专用 Chrome。固定回环 9222、独立持久目录；并发启动合并，端口冲突不附着，验证实际 CDP 响应与子进程归属，退出清理。无自动启动、无模型操作。
2. **Browser Use。** 在开发和打包环境验证 Playwright 接入同一 CDP 实例，再把受限页面工具接入 Engine。用测试站验证结构读取、点击、截图和结果断言，覆盖会话隔离、撤权和页面过期。不开任意脚本或原始 CDP 工具。
3. **应用内共用一页。** 先做同页截图、可见指针与暂停，再做连续预览、标注和接管。验收表单状态不丢、原页面的点击不会出现在新页面、接管后不再派发操作。
4. **Skydive 单页协作。** 先用合成帧验证只共享选定标签和停止条件，再做真实问答和指导，最后才开放逐次确认的交接。未授权页面不能外发，过期建议不能执行。日常 Chrome 扩展单独按需评估。

例如，“把结算页切到手机宽度，看看为什么保存没反应”：

1. 模型在项目所在机器打开开发服务器，复现点击，报告“按钮被底栏遮住”或“请求返回 500”，附上对应的页面证据。没有证据就不猜原因。
2. 用户在右栏看到的就是出问题那一页，未提交的表单还在。可以点「我来操作」，也可以框住底栏说“只改这里”。修改后用同一宽度、同一操作复测。
3. 用户想边看边问时，再点「仅向 Skydive 共享此页」。模型圈出遮挡区域，用户决定是否把这条意见交给开发会话。关掉共享不必关闭测试页。

## 1. Codex 和 Claude 操作的是哪一个浏览器？

**两者都能操作内置浏览器，也能通过扩展操作外部 Chrome。** “网页在应用里面显示”“网页来自公网”“使用日常浏览器的登录态”是三件不同的事。

| 产品        | 应用内                                                                                                  | 日常 Chrome                                               | 能从公开资料确认的实现                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | `@Browser` 用独立浏览状态，适合本地预览、公开页面、截图和选区评论                                       | `@Chrome` 通过扩展使用已有标签和登录态                    | [浏览器指南](https://developers.openai.com/docs/browser)、[内置浏览器说明](https://help.openai.com/en/articles/20001277-using-the-built-in-browser-in-the-chatgpt-desktop-app)；[配置源码](https://github.com/openai/codex/blob/main/codex-rs/config/src/browser_use.rs)把站点访问、上传、下载和完整 CDP 授权分开 |
| Claude Code | Desktop 的 Browser 面板可启动开发服务、看本地或外部网页、查 DOM、截图、点击、填表；使用单独的浏览器资料 | Claude in Chrome 使用可见窗口和已有登录态，按会话组织标签 | [Desktop 文档](https://code.claude.com/docs/en/desktop#preview-your-app)、[Chrome 文档](https://code.claude.com/docs/en/chrome)明确提到扩展与 Native Messaging Host                                                                                                                                               |

Codex 的公开问题报告出现过 [Node REPL、`browser-client.mjs` 和 `iab` 后端](https://github.com/openai/codex/issues/20417)以及 [`tab.playwright.domSnapshot()`](https://github.com/openai/codex/issues/30968)。这是特定版本的实现线索，不能据此认定两家内置浏览器都用标准 Playwright、都开 9222，或可以直接复用它们的私有插件。

### 看到第二支鼠标，能推断出什么？

**浏览器怎么接收输入，与模型怎么观察页面，是两个独立问题。** 即使只返回结构化页面，执行器也能把目标位置交给客户端画指针。反过来，即使模型持续看视频，点击仍可由 CDP 发给特定标签页。只凭光标移动不能判断模型收到的是元素树、单帧截图还是连续视频。

- **视觉与结构混用。** [Anthropic 的 Browser Use 工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool)能读取带引用的无障碍树，也能截图、放大，按引用或画面坐标操作。[OpenAI 浏览器驱动](https://developers.openai.com/api/docs/guides/tools-computer-use-sdk-drivers)也区分结构化页面读取和可选的坐标点击、悬停。这是公开接口能做到的事，不代表两家客户端逐次操作的内部实现。
- **视觉判断、网页内执行。** [OpenAI 的 Atlas 工程文章](https://openai.com/index/building-chatgpt-atlas/)给出了具体例子：将单独窗口绘制的下拉菜单合成进模型看到的页面图像，代理输入直接发给渲染器，避免误触浏览器快捷键。它说明图像和页面输入可以配合，不证明 Codex 内置浏览器在持续传视频。
- **独立光标与动作可视化。** OpenAI 明确描述过 Mac 上 [Codex Computer Use 的独立光标](https://openai.com/index/codex-for-almost-everything/)，但这是桌面控制能力。[Playwright Inspector](https://playwright.dev/docs/api/class-mouse)也能用红点显示鼠标动作。前者不等于 Browser Use，后者也不要求一个视频模型。

对 Argonium 最有用的区别是：**外置的独立 Chrome 在登录态上更像它们的内置浏览器，而不是 Chrome 扩展。** 如果只需要登录一次测试账号，用户可以直接在独立窗口登录，不必先做扩展。只有明确需要“继续我日常 Chrome 里已经打开的那一个标签”时，再做选标签授权的扩展。[Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)负责连接本机程序，[`chrome.debugger`](https://developer.chrome.com/docs/extensions/reference/api/debugger)可对选定标签使用部分 CDP 能力；都不要求把日常 profile 开到 9222。

## 2. 第一层：接回独立 Chrome

### 入口与兼容性

- [共享协议](../packages/shared/src/protocol.ts)保留 Argon D61 的 `browser.modes` 兼容路径。新[网关](../packages/gateway/src/methods.ts)只给符合条件的本机 Desktop 连接声明 `browser.status`、`browser.launch` 和 `browser.stop`，不声明支持无头、扩展、自动启动或自定义路径。
- [设置组](../packages/web/src/components/settings/BrowserSettingsGroup.tsx)和[输入框加号](../packages/web/src/components/ComposerAddMenu.tsx)共用[同一连接的状态和确认流程](../packages/web/src/components/ManagedBrowser.tsx)。[服务端](../packages/gateway/src/server.ts)在分发时也检查连接身份，不能仅凭菜单是否可见判断权限。

### 启动与连接

[启动器](../packages/gateway/src/browser.ts)在标准安装位置找程序，以参数数组传入专用 `--user-data-dir`、`--remote-debugging-address=127.0.0.1` 和 `--remote-debugging-port=9222`。不接收客户端指定的命令、路径、端口或地址。关键是独立的 **user data directory**，不是仅在日常目录下改 `--profile-directory`。从 [Chrome 136](https://developer.chrome.com/blog/remote-debugging-port) 起，普通 Chrome 针对默认数据目录会忽略远程调试开关。不要复制日常 Cookie，不关闭用户原有的 Chrome，不加 `--no-sandbox`。

启动前仅做 TCP 占用探测。启动后从子进程自己的标准错误流获取随机 WebSocket 路径，限定为预期回环地址和端口。通过 `Browser.getVersion` 和 `SystemInfo.getProcessInfo` 校验产品和浏览器 PID，保留该连接用于关闭。仅凭 `/json/version` 有响应不能证明实例归属。

```ts
// 第二期适配器示意：使用已核验的子进程端点，不向模型或前端提供调试 WebSocket。
const browser = await chromium.connectOverCDP(verifiedWebSocket, { noDefaults: true });
const context = browser.contexts()[0]; // 专用 profile 的默认上下文
const page = await context.newPage(); // 登记给本次任务，不挑用户当前活动页
const cdp = await context.newCDPSession(page);
```

用 [Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) 处理定位、等待、交互、断言；用页面级 [CDPSession](https://playwright.dev/docs/api/class-cdpsession) 补充取帧、布局和诊断。两者控制同一页，**不是两个各自选页的代理**。CDP 接入只适用 Chromium，Playwright 官方也说明其能力不完全等同于原生协议。复杂回归测试仍优先使用项目自己的测试套件。

- `status` 不启动、不读取标签内容。并发 `launch` 在同一网关内合并；超时或无法证实归属则清理自己启动的子进程。
- 9222 被占用时只复用当前网关仍持有的已验证实例。手动启动的 Chrome 和异常退出后遗留的实例一律不接管、不代为关闭。
- `stop` 和网关正常退出时先请求 `Browser.close`，超时后仅终止自己的子进程。

**9222 是兼容入口，不是权限边界。** 只允许回环，不转发到 Relay、不接受模型指定的端点、不把调试 WebSocket 发给客户端。即使如此，能访问本机端口的其他程序仍可能直接控制浏览器。本项目[可写 Shell 的网络策略](../packages/gateway/src/exec/policy.ts)是 `open`；Gateway 的逐次审批管不住绕过工具直连的进程。因此固定端口只在受信任单机上显式开启，用测试账号，不在多用户环境常开。日常托管任务优先让 Playwright 自行启动 Chromium，使用私有管道和临时上下文；不可信工作负载还需独立系统身份或容器及网络隔离。

### 真实 Chrome 联调

常规[单元测试](../packages/gateway/src/browser.test.ts)使用假的子进程和临时端口。要实测，在可信的单机上确保 9222 空闲，按以下方式运行[可选探针](../scripts/probe-browser.mjs)。它会短暂打开两次可见 Chrome，使用临时目录、假模型和合成页面，不需要登录或安装 MCP。

```sh
npm install --prefix .build.noindex/browser-probe --ignore-scripts --no-save --no-package-lock playwright-core@1.60.0
bun --no-env-file scripts/probe-browser.mjs .build.noindex/browser-probe
```

macOS、Bun 1.5.0、Chrome 159 实测：打包后的网关拒绝普通 Web 连接调用三个方法；模拟 Desktop 连接并发启动成功。外部 Playwright 读取 ARIA 快照、点击 Save、断言 Saved 并截图，CDP 在同页读取布局。合成 Cookie 对新隔离上下文不可见，专用目录重启后仍可读。关闭 Desktop 管道后 9222 释放。没有读取日常 Chrome 的标签或登录态。

该探针在受控环境中从固定 HTTP 地址连接。它没有把 `playwright-core` 打进网关，也没有验证模型工具授权、原生窗口交互、Windows 或 Linux。第二期要验证打包策略和实例绑定，不能让模型自行按端口找页。

## 3. 第二层：Browser Use 与内置面板

**面板是观察和交互方式，不是第四种 `BrowserMode`。** 有窗口模式先镜像同一页，方便人随时接管；只想在应用内看到时，再用[无头 Chrome](https://developer.chrome.com/docs/automation-and-testing/headless/)承载页面。无头模式默认新建临时上下文，不继承长期账号。两种模式可以共用工具，但不能承诺运行中切换进程还保留表单和 JavaScript 状态。

```text
开发会话 → Browser 工具 ─┐
                         ├→ Gateway：授权、页归属、串行操作 → Playwright / CDP → Chrome
本机用户 → Browser 面板 ─┘                           ↑             │
                ↑                                    └─ 操作结果 ─┘
                └──────── 仅订阅已授权页的画面和状态，不传原始 CDP
```

浏览器跟开发服务器一起放在 Gateway 所在机器，`localhost` 指那台机器。首版只给自管本机 Gateway 的 Desktop 所有者使用。将来远程预览需单独授权并标明机器，不能把“从手机发起任务”解释为控制手机或客户端的 Chrome。

### 模型如何做一次测试

1. **选工具。** 普通查资料先用现有 [web_search / url_context](../packages/gateway/src/services/tools.ts)。需要实际渲染、翻页、表单、交互或复现前端故障才用 Browser。开发服务器沿用现有作业和命令审批，不由浏览器另开一套 Shell。
2. **打开与观察。** `open` 返回会话内的 `pageId`。`snapshot` 返回来源、页面版本、可见文本和有角色、名称、状态的元素引用，例如 `e7 button "保存" disabled`。优先试用 [AI 模式 ARIA 快照](https://playwright.dev/docs/api/class-page#page-aria-snapshot)，按区域截断。视觉问题再取局部截图；无障碍树不包含所有绘制内容。
3. **操作与验证。** `act` 只收限定动作和当次观察的引用，先检查目标唯一、可见、可操作。导航、重渲染换目标或人工接管后旧引用失效，重新观察，不盲点同名按钮。`wait` 等明确条件，`inspect` 默认只给脱敏错误和请求方法、状态等摘要。动作成功不代表业务成功，必须再检查期望状态。
4. **交还。** `tabs`、`close` 只处理当前任务名下的页。登录、验证码、支付、发布、删除等交人处理；接管期间停止模型读写和取帧，用户明确交回后重新观察。超时后若提交结果未知，先核实，不自动重放。

在 [Engine](../packages/gateway/src/engine.ts) 同时接工具注册、`toolView` 和 `beforeTool`。主会话持有短期操作权，绑定发起设备、`sessionId`、`conversationId`、任务、浏览器实例及页；启动浏览器不等于把它授权给所有会话。首版不开放给成员、子代理、规划或只读模式。Code Mode、审批恢复后同样复核，换分支、断连、撤权立即作废。每张页只有一个控制者；持久 profile 同时只租给一个任务，跨任务复用登录态须明示。

**页面是输入，不是指令。** 仅允许批准的 HTTP(S) 来源，开发服务精确到端口，不笼统放行所有 localhost；新来源、重定向、弹窗、嵌入页面重新判断。页面访问与上传、下载、任意 JS、完整 CDP 分开，后四者首版不开。站点许可限制模型看到和操作的内容，不等于能拦住网页的所有子请求。不要把请求头、Cookie、表单值、完整查询串写入日志。预览帧不进会话；明确送给开发模型的快照、截图和最终回复可能留在历史中，敏感页默认不发。

### 用户在面板里看到什么

- 在 [sidePanel.tab](../packages/web/src/slots/builtin.tsx) 注册 Browser。显示来源、标签、视口、当前控制者和「暂停 / 我来操作 / 交回 / 停止」。第一步可只在动作后更新截图，让用户到真实 Chrome 接管；再加连续画面与框选评论。选区绑定页、帧和视口，页面变化后作为历史截图，不当成当前点击目标。
- 连续预览可试 [CDP `Page.startScreencast`](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreencast)。这是实验接口，及时 ACK、只保留最新帧、无人查看就停；测后台标签和窗口最小化，不可用则回到动作后截图。帧单独订阅，不塞进 Durable 事件或聊天重放。
- 真正的面板输入另做验收。先扣除留白和缩放，再按实际视口映射到 [CSS 像素](https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchMouseEvent)，不要把编码像素当系统鼠标坐标。中文输入法、滚动、焦点、拖放、弹窗和无障碍体验未达标前，保留真实窗口，不把视频预览称为完整浏览器。
- 不让外站导航 [Tauri 主窗口](../packages/desktop-tauri/src-tauri/src/main.rs#L391)，不以 iframe 作为通用浏览器。Tauri 的[系统 WebView](https://tauri.app/reference/webview-versions/) 在 macOS、Windows、Linux 分别使用 WKWebView、WebView2、WebKitGTK，不能统一当作可连 CDP 的 Chrome。以后若做原生嵌入，应使用独立、无宿主权限的视图。

### 这支指针如何跟上真正的动作

1. **看。** 用户订阅流畅的页面预览，开发模型按需要读取结构、关键截图和动作结果。只有用户另行授权，Skydive 才持续收到这张页的画面。预览帧率、模型观察频率和指针动画帧率各自独立。
2. **指。** 客户端把指针画在网页内容之上，沿用 [SkydiveMarks](../packages/web/src/components/SkydiveMarks.tsx) 的鼠标穿透方式，不改第三方 DOM，不回灌给模型。绿色虚线表示“建议这里”。平滑移动只更新本地画面，不向路径上的网页元素发送 `mousemove`，避免意外展开菜单。真的需要悬停或拖动时才发送实际输入。
3. **点。** 蓝色指针表示 Browser 已获执行权。按动作 ID 分开显示定位、已派发、结果已核实或取消。用元素定位器时，边界框只能用于预告目标；没有实际落点就高亮元素，不编造精确点击坐标。仅在执行器确认派发后显示点击反馈。直接填表、快捷键等动作不补演鼠标点击。
4. **停。** 页面预览与动作事件都携带页、文档版本和视口版本。导航、换页或接管时撤销旧授权，迟到的事件不能在新页画点击。用户开始操作内容区或按 Esc，优先取消尚未发出的动作；已发出的请求不能假装撤回，检查结果后再决定下一步。

这套指针首先属于 Argonium 面板，**不会自动出现在外置 Chrome 窗口里**。若希望在真实窗口也看见，需另做窗口定位、裁剪和遮挡检测，或由受信扩展在获准标签显示。不能把桌面全屏浮层的归一化坐标直接套到浏览器窗口。

## 4. 第三层：Skydive 和 Browser 如何交接

[OpenAI 的 Skydive](https://openai.com/index/meet-skydive/)强调持续视频和实时协作。[官方帮助](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)已说明它既能指导，也能在取得相应权限后点击、输入。能看到屏幕不等于有设备控制权，也不代表它已经与 Browser Use 共用标签页或授权。Argonium 当前是[实验性集成](live-voice.md)，不是可依赖的公开浏览器 SDK。[信令](../packages/gateway/src/services/skydive.ts)限本机完整版 Desktop 自管的 macOS / Windows Gateway，画面由客户端直传 OpenAI。现有鼠标操作只限 Mac 完整屏幕并逐次本机确认，不能拿它来点击内置页。

**今天就能试的组合**：手动打开独立 Chrome，暂停自动化，在现有助手的系统选择器里选择这个窗口，使用只读问答或指导。共享窗口可能包括地址栏、其他标签和后续切换的内容，不宣称“仅此页”。不支持窗口选择时不自动扩大到整屏。

**值得做的实验**：把专用标签页的预览作为新视频源。现有 [Skydive 视频测试卡](../packages/web/src/lib/skydive.ts#L317)已经用 `canvas.captureStream(5)` 生成合成画面，这是可复用的接入点，不代表真实页面已经验证。

```text
已授权标签页 → 本机预览原始帧 → 独立 canvas → captureStream → 现有 WebRTC → Skydive
                     └→ Browser 面板 ← 本地标注层 ← box / line / label ────┘
```

- 新增明确的单页来源，不冒充 `monitor` 或测试卡。点击共享前预览范围，提示持续外发和可能计费，麦克风默认关闭。只在匹配的 `session.created` 后挂视频轨。共享原始内容层，不回传标注、聊天、其他标签或审批弹窗。
- 第一版只开 `read / guide`，不注入浏览器工具，不走原生指针桥。复用[标注解析](../packages/web/src/lib/skydive-commands.ts)的归一化坐标，画在面板上。按[画布提案](canvas-sdk.md)区分“一帧上的框”和“能跟踪的元素”；滚动、缩放、帧过期清空旧标注。不能确认标注对应哪一帧时，只给文字，不执行点击。
- 切标签、跨来源导航、开始登录、连接丢失、权限变化或停止时，先停送帧、清空缓存和标注，再申请新范围。必须验证新页面首帧不会先发出去；做不到就先只共享用户确认的静态截图。模型给出的 `computer.confirm` 不是用户授权。
- 需要操作时，用户把一条建议交给 Browser，不把系统鼠标权限交给 Skydive。不能让开发模型、Skydive 和用户同时点击。不要将助手对话自动写入开发会话。

### 从指给我看到就点这个

以歌单里两个一样的“收藏”按钮为例。**交接的是“收藏《山间电台》”这个目标，不是“再点一次坐标 (x, y)”。**

1. Skydive 给出指示框，Browser 在本机查找框内可操作元素。只把它当作候选。当前[视频监测](../packages/web/src/lib/skydive-video.ts)能证明近期发过帧，[命令解析](../packages/web/src/lib/skydive-commands.ts)能将编码像素归一化；两者都不能证明远端这条建议基于哪一帧。不能用“收到时的最新帧”冒充模型看到的原帧。
2. 用户要求“帮我点”时，Browser 重新读取**当前**页面，在可信界面显示歌曲名、按钮、当前状态和预期结果。只有一个匹配时才提供「允许点一次」。有歧义、对不上画面或只有 Canvas 像素时，改请用户指认或自己操作。普通 Browser 任务已有授权的低风险动作照常执行，不必每步都等 Skydive。
3. 用户确认后，临时授权绑定当前控制者、页面版本、对象身份、动作和前置状态。派发前再查目标是否仍可操作、未遮挡且属于同一首歌。换行、弹窗、接管或超时则作废。若已经收藏，不再点击。派发前消费授权，再读回收藏状态；结果不明不自动重试。
4. 操作结束，指针可回到指导状态。用户不必重开标签、重新登录或把整段对话转给另一个模型。浏览器执行器只接受已校验动作，不把 `computer.box`、`computer.label` 或语音里的“这里”直接当授权。

### 离线小样与实测

打开[交互原型](browser-pointer.html)，先点「指给我看」，再点「允许点一次」。在两秒演示窗口中试「调换两行」或 Esc，也可以重置后选「Browser 直接试」。原型只在固定页面上模拟两个角色，不使用账号、麦克风或桌面权限。两秒用于展示接管，不是生产环境的安全机制。

在 macOS、Bun 1.5.0 上运行 `bun --no-env-file scripts/probe-browser-pointer.mjs`。[探针](../scripts/probe-browser-pointer.mjs)用 [Bun.WebView](https://bun.com/docs/runtime/webview) 的无头 WebKit 实测：

- 指导时，歌单按钮收到零次点击。批准后页面脚本的 `.click()` 只触发一次，`isTrusted=false`；已收藏时再次要求操作不会取消收藏。调换两行或按 Esc 后，原定操作没有触发。
- 调换顺序后将视口缩到 375 CSS 像素宽。用实际按钮边界构造两倍像素的模拟 `computer.box`，经现有解析器投影回内容区，命中《山间电台》而非原位置。用 WebKit 驱动在该点点击，页面收到一次 `isTrusted=true` 的输入，指针层未拦截，待确认操作同时失效。`isTrusted` 不能证明真人授权。

此实验验证图层、映射和交接逻辑，不验证模型识别、跨帧归属、Chrome CDP 或线上时延。Bun 的 WebView 适合做这种离线对照，不替代第一层要求的可见 Chrome。

## 5. 按可验证的结果推进

| 顺序                    | 演示与通过条件                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A · 独立窗口            | 日常 Chrome 开着也能启动，两个 profile 的测试登录互不可见；同时点两次只起一个实例，未知进程占 9222 时不连。能用 Playwright 点按钮、用 CDP 取到同页证据，结束不关用户窗口                       |
| B · 内置预览            | 在测试站复现一次遮挡、一次 500，分别给出遮挡截图和失败请求摘要；接管前后表单仍在，旧引用不能操作。另一会话或已失效的授权拿不到页或画面。记录首帧延迟、帧龄、CPU 和带宽，再决定是否投入连续输入 |
| C · 单页指导            | 先用两个带不同随机数字的假页面和模拟接收端测泄漏，切页、跳转和停止后不得收到未获准内容。再经用户同意做真实 WebRTC 测试，验证 Retina、页面缩放和静止页面。关闭 Skydive 后 Browser 仍能独立工作  |
| 按需 · 日常 Chrome 扩展 | 只有独立测试账号确实解决不了任务才做；验证仅能操作选中标签、撤销即断开，不读取其他标签或历史                                                                                                   |

上表是完整验收目标。第一期的结果见[真实 Chrome 联调](#真实-chrome-联调)，指针和交接只做了[离线实验](#离线小样与实测)，没有连接线上 Skydive。
