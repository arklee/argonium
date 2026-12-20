# Argonium 手机原型

手机打开后，首先要能看出哪件事等我处理、电脑在做什么、结果如何。看完可以追问，也可以收起手机让电脑继续跑。项目管理、环境配置和逐行审阅留在电脑上。

代码在 [packages/mobile](../packages/mobile)。它与现有的手机浏览器界面可以并存。桌面和浏览器继续使用 [packages/web](../packages/web)。

## 用真实模型修改项目

在仓库根目录运行。开发环境需要 Bun 1.5 或更高版本，以及 React Native 支持的 Node.js 版本。本原型用 Node.js 26 验证。

```sh
bun install --frozen-lockfile
bun run --cwd packages/mobile web
```

浏览器和原生 App 首次启动都进入「连接电脑」。本机浏览器使用开发网关默认允许的 `5173` 端口，宽屏下限制在手机宽度。让桌面开发版保持运行，或另开终端运行 `bun run dev:gateway`。不要同时启动占用 `5173` 的桌面 Web 开发页。

1. 在电脑的「设置 → 供应商」确认已配置真实模型，打开想要修改的项目。在「设置 → 设备」生成 8 位直连配对码。开发网关也可以用 `bun run dev:cli pair` 生成。
2. 在本机浏览器确认预填地址 `http://127.0.0.1:7980`，输入配对码。原生客户端的地址见[连接自己的电脑](#连接自己的电脑)。
3. 新建会话并选择项目，不要选「无文件夹对话」。输入框上方显示当前编程模型和权限。点模型名可以搜索并切换，只影响当前会话。网关只有脚本模型时，请先在电脑端配置供应商。
4. 发送任务会消耗模型额度，助手可按现有权限修改电脑上的文件。需要写入时请在电脑端确认会话允许项目内写入且不在计划模式。网关返回成功的文件编辑差异时，点「查看更改」可阅读该次编辑；不包含任意终端命令造成的改动。

### 仅体验本地演示

在「连接电脑」页点「体验本地演示」。演示无需账号，不调用模型，也不会操作项目。

1. 点「再跑一次测试」。输入框上方先显示正在读哪个文件，随后出现本次命令和工作目录。选择拒绝或允许一次，观察进度和最终回复。
2. 点「看看代码」。流式回复里的代码默认收起，生成后可以点开查看、选择和复制。关闭后继续原会话。
3. 开始另一轮，点停止。也可以在等待确认时打开左上角的会话列表，切到另一条会话，再从「等你确认」回来。各会话的草稿分开保存。
4. 要在 iOS 或 Android 上试原生界面，用 `bun run --cwd packages/mobile start` 启动开发服务器，使用与 Expo SDK 58 兼容的客户端或开发构建。

### 在 Android 真机上安装测试 APK

不需要 Android Studio、模拟器或 Expo 账号。使用 JDK 21 和 Android SDK 命令行工具。在 Mac 上，打包脚本默认从 `~/Library/Android/sdk` 找 SDK；其他位置请设置 `ANDROID_HOME`。首次准备环境时，用 SDK 管理器安装以下组件：

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
sdkmanager --sdk_root="$ANDROID_HOME" platform-tools 'platforms;android-37.0' \
  'build-tools;37.0.0' 'build-tools;36.0.0' 'ndk;27.1.12297006' 'cmake;3.22.1'
export PATH="$ANDROID_HOME/platform-tools:$PATH"
```

在仓库根目录运行 `bun run --cwd packages/mobile apk`。这会生成 `packages/mobile/android` 工程，使用 Gradle Wrapper 打包，输出 `dist/argonium-mobile-preview.apk`。APK 支持 ARM64 和 32 位 ARM，内置 JavaScript，不需要 Metro。测试签名保存在 `.build.noindex/mobile-android/preview.p12`，不可用于正式发布。`bun run clean` 会清除测试签名，重新生成后不能覆盖安装旧签名的版本。

先让 ADB 连上手机，以下两种方式任选其一：

- USB：在手机开发者选项中开启 USB 调试，连接电脑并确认授权。
- 同一 Wi-Fi（Android 11 及以上）：在开发者选项中打开「无线调试 → 使用配对码配对设备」。在电脑上运行 `adb pair 手机IP:配对端口`，按提示输入手机显示的配对码。返回无线调试主页，如果还没自动连上，运行 `adb connect 手机IP:连接端口`。两处显示的端口通常不同。这一步只授权 ADB 调试，不是给 Argonium 配对。

确认 `adb devices` 显示 `device` 后，运行：

```sh
adb install -r dist/argonium-mobile-preview.apk
adb reverse tcp:7980 tcp:7980
```

这里假设电脑运行的是 `7980` 端口的开发网关。在「连接电脑」页点「填入 ADB 转发地址 · 7980」，或手动输入 `http://127.0.0.1:7980`，再输入电脑「设置 → 设备」生成的 8 位配对码。端口转发仅在 ADB 连接期间有效，断开后需重新设置。独立 APK 只允许回环地址使用 HTTP，脱离 ADB 直连电脑仍需可信的 HTTPS 地址。

需要调试界面时，`bun run --cwd packages/mobile android --device` 可启动调试构建和 Metro。Expo 调试构建和上面的 APK 使用不同签名，不能互相覆盖安装。

### 在 Mac 上运行 iOS 模拟器

安装 Xcode、iOS 模拟器运行时和 CocoaPods 后，在仓库根目录运行以下命令。第一次构建会在 `packages/mobile/ios` 生成 Xcode 工程。该目录不入库，原生配置放在 [app.json](../packages/mobile/app.json)。

```sh
bun run --cwd packages/mobile ios --configuration Release --no-bundler
```

Release 构建内置 JavaScript 包，关闭开发服务器后仍可从模拟器主屏幕打开 Argonium。改界面时用 `bun run --cwd packages/mobile ios` 启动调试构建和 Metro。需要指定模拟器时可加 `--device "iPhone 17"`。模拟器可以通过 `127.0.0.1` 访问 Mac 上的本地测试网关。

在 Xcode 27.3 上，模拟器窗口由 [Device Hub](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub) 管理。可从 Xcode 菜单的 Open Developer Tool → Device Hub 打开，选择 iPhone 17。用直连码配对时，检查提交后是否直接进入会话列表。iOS 可能将带遮挡的输入框当成密码，客户端会在收起键盘前清空一次性码，失败时恢复输入。

## 界面怎么分

| 场景     | 手机上直接给用户的内容                   | 电脑上保留的内容                             |
| -------- | ---------------------------------------- | -------------------------------------------- |
| 选择会话 | 按标题或项目搜索、分组、选项目新建对话   | 项目目录、成员和权限管理                     |
| 对话     | 切换模型、权限提示、回复、当前动作、停止 | 思考过程、工具输入输出、执行记录、上下文详情 |
| 阅读代码 | 代码片段和成功编辑的差异、只读全文和复制 | 文件树、CodeMirror、编辑保存、逐行评论、终端 |
| 请求确认 | 可完整展示的短命令，拒绝或允许一次       | 提权、文件改动预览、复杂交互、长期授权规则   |
| 语音     | 系统键盘听写，编辑草稿后手动发送         | 应用内听写服务配置和实时通话                 |

只读约束针对代码预览。用户给真实会话发消息后，电脑上的助手仍能按已有权限执行工具和修改文件。手机端收起执行细节不会改变网关授权。

## 为什么用 React Native 和 Expo

[Expo](https://docs.expo.dev/workflow/overview/) 是基于 React Native 的开发框架。它管理开发服务器、原生模块和构建配置。这里用它提供应用入口、剪贴板和消息 ID。iOS、Android 共享一套手机组件，网页预览用 [React Native Web](https://docs.expo.dev/workflow/web/) 渲染相同的界面。原型可在本机开发和导出，无需云构建服务。

手机需要自己的导航、消息列表、键盘和权限确认。原型用 React Native 的 `FlatList`、`Text`、`TextInput` 和 `Modal` 实现这些交互。当前功能无需 WebView。把桌面 Markdown 嵌入每条消息会引入异步通信、高度测量、内外滚动和文字选择问题。以后如果确实需要复杂预览，先考虑独立的只读全屏页，再评估 [Expo DOM components](https://docs.expo.dev/guides/dom-components/)，让输入和消息列表继续由原生组件管理。

## 数据与渲染

- [remote.ts](../packages/mobile/src/remote.ts) 通过 `@argonium/shared` 的 WebSocket 客户端和 [SessionMirror](../packages/shared/src/session-store.ts) 打开现有会话、接收快照与后续事件、处理重连。切换后只保留一个活动会话的订阅。重连同步或只读时禁用写操作。
- [demo.ts](../packages/mobile/src/demo.ts) 生成本地事件，交给与网关相同的 [applySessionEvent](../packages/shared/src/reducer.ts) 归并。真实连接与本地演示共用聊天组件，切换来源会丢弃前一来源的内存状态。
- [thread.ts](../packages/mobile/src/thread.ts) 将完整会话投影成短消息列表和一行状态。当前工具显示为「正在阅读 history.ts」或「正在运行测试」。同一轮里若后续出现工具调用，先前的过程性文字会从界面撤下，保留最后一次调用后的回答。协议没有提前标注最终回答，流式过程中仍可能短暂出现过渡语。
- [Message.tsx](../packages/mobile/src/Message.tsx) 用原生文本呈现标题、段落、项目符号、加粗、行内代码和三反引号代码块。未闭合的代码块在生成中占一行，结束后可读。表格、数学公式等保留原文，不执行 HTML。未变化的气泡复用上次渲染，更新中的回答按当前全文重新解析。
- [Chat.tsx](../packages/mobile/src/Chat.tsx) 把进度与正文分开。用户向上翻时暂停跟随，点向下箭头跳回末尾。只对命令原文与参数相符、单行且至多 120 个可打印 ASCII 字符的普通 Bash 请求开放一次性决定。额外执行模式、后台执行、子代理等交回电脑。短命令同样可能有副作用，仍需用户核实内容。提交前再次检查当前请求和有效期。

当前精简主要发生在显示层。网关仍然发送完整的历史和工具事件，长会话会占用内存和带宽。后续应先用真实长会话测量，再决定是否在网关增加精简快照、历史分页以及在客户端增量解析 Markdown。

## 连接自己的电脑

1. 保持网关运行。准备手机能访问的 HTTPS 网关根地址，需支持 `POST /pair` 和 WebSocket 升级。没有 HTTPS 时可用上面的 ADB 端口转发。只连上同一个 Wi-Fi 不会自动建立连接。
2. 在电脑的「设置 → 设备」生成 [8 位直连配对码](sessions.md#连接和身份)。在手机「连接电脑」页填写地址和一次性配对码。浏览器预览跨源调试时，网关的 `ARGONIUM_ALLOWED_ORIGINS` 需要包含预览页的实际来源，保留仍在使用的其他来源。
3. 打开已有会话，或点右上角「新建会话」选择电脑上的项目。支持无文件夹的网关还可以创建独立工作目录。无需事先在电脑新建对话。项目列表遵循电脑上的隐藏和置顶设置。会话按「等你确认」「进行中」「最近」分组，可按标题或项目名搜索。发送的消息会交给真实网关执行，可能使用模型额度。

勾选「记住连接」时，原生 App 将一台电脑的地址和设备令牌保存到[系统安全存储](../packages/mobile/src/storage.ts)，不保存配对码或聊天内容。重新打开时，HTTPS 自动重连；回环地址需确认转发目标后再点「连接已配对的电脑」。临时断网会自动重试，不需要重新配对。浏览器预览和关闭「记住连接」时只使用内存。

草稿只留在内存中。即使还没发出第一条消息，切换会话后也能在列表里找到标有「草稿」的对话。关闭应用进程、忘记电脑或失去项目管理员权限后不会保留草稿。

「断开并忘记此电脑」会清除本机连接和草稿，不会中断网关任务，也不会删除网关上的设备登记。丢失手机或不再使用时，请在电脑端吊销设备；收到网关的拒绝授权通知后手机会清除凭据。普通成员请用网页版访问共享内容。Relay、扫码、推送、附件和后台常连尚未接入。

## 语音分两步

现有 Web 端已有两条路径。[听写](../packages/web/src/lib/dictation.ts) 在浏览器采集声音，转换成 24 kHz 单声道 PCM16，经 `audio.start`、`audio.append`、`audio.finish` 交给网关转文字，可用 `audio.cancel` 取消。[实时通话](live-voice.md) 还要处理持续收音、播放和打断。

原型先利用系统输入法提供的听写能力。支持程度由手机和输入法决定，应用不主动请求麦克风权限，不自动发送听写结果。若要统一识别服务，下一步用原生录音模块替换浏览器采集，复用网关听写协议，优先在真机验证采样率转换、取消、来电和切后台释放录音。实时通话单独验证蓝牙路由、回声和打断。

## 验证

```sh
bun run --cwd packages/mobile test
bun run --cwd packages/mobile verify
bun run --cwd packages/mobile export --platform all
bun run check
```

[单元测试](../packages/mobile/test) 覆盖消息筛选、流式代码、会话分组、项目排序、确认、停止、地址限制和凭据校验。[联调脚本](../packages/mobile/scripts/verify.mjs) 在临时目录启动仅监听回环地址的真实网关，用脚本模型验证短码配对、历史、发送、流式回复、停止、新建项目会话和无文件夹对话、切换草稿、权限变更后重连、凭据恢复与吊销，不读取个人网关配置。导出生成 Web 静态资源及 iOS、Android 的 Hermes 字节码。真机软键盘与听写、蜂窝网络切换及长时间后台恢复仍需单独验证。

### iPhone 17 模拟器验证记录

用 Xcode 27.3 在 iOS 27.3 上安装 Release 构建，检查了浅色和深色外观。以下四组操作已在本机通过临时 XCUITest 工程验证，未包含在上面的单元测试命令中。

- 在审批页切到会话列表，确认「等你确认」分组，返回后分别试允许一次和拒绝。
- 新建演示会话，唤起系统键盘输入文字，切到列表后返回，确认草稿仍在，发送后中途停止。
- 向临时网关提交一次性配对码，搜索并打开会话，发送文字、接收脚本模型的回复并停止下一轮。选项目新建对话并发送，关闭重开后无需配对码即可恢复列表，再新建无文件夹对话。忘记电脑后重启，确认回到配对页。
- 点「看看代码」，观察流式回复，待代码块生成后打开只读全文，关闭后返回原对话。
